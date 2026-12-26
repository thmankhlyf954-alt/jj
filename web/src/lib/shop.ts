// Data layer for the simple shop interface. The shop owner never sees accounts or journal entries:
// every action below calls an existing, tested database function that writes the accounting itself.
import { normalizeRate } from "./fx.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeInvoice, roundDiv } from "./invoice.ts";
import type { Receipt } from "./share.ts";
import { operationKey, settleOperation, isNetworkError, isRetry, isSignInLapse, pendingOperations, staleKey } from "./op-key.ts";
import { allRows } from "./all-rows.ts";
import { resolveBranchSelection } from "./branch-selection.ts";
import { localizeErrorText } from "./rpc-errors.ts";
import { parseCashShift, type CashShift } from "./till.ts";
import { parseCashBook, type CashBook } from "./cash-book.ts";
import { cartonLines } from "./pack.ts";
import { readEpoch, sharedRead, staleReads, wrote } from "./read-memo.ts";
import { readShopHome, readShopStart, type HomeRow } from "./shop-home.ts";
import { finishesWithin, savedInTime, within } from "./save-wait.ts";
import { readCopyKey, withCopy } from "./offline-read.ts";
import {
  flushOutbox, loadCache, cacheKey, makeOfflineContact, makeOfflineExpense, makeOfflinePayment, makeOfflineTrade, outboxKey, pendingDebtChange,
  readOutbox, saveCache, writeOutbox, outboxSummary, type QueuedTotals, idMapKey, readIdMap, writeIdMap, withRealIds, isLocalId, cashEffect, queuedContacts, queuedItems, newItemOf,
  type OutboxContact, type OutboxItem, type OutboxTrade, type SendResult,
} from "./outbox.ts";
import { readSavedToday } from "./fast-start.ts";
import { debtsToday, parseLinkedDebt, parseLinkedDebts, type LinkedDebt } from "./linked-debt.ts";
import {
  parseAccountStatement, parseCashFlow, parseLedger, parseUsd,
  type AccountStatement, type CashFlow, type LedgerAccount, type UsdByCode, dayBefore, rateFor,
} from "./financial-reports.ts";
import { hasReturnable, parseReturnContext, previewReturn, selectAll, splitRefund, type RefundMode, type ReturnContext, type ReturnSelection } from "./returns.ts";

export type ShopContext = {
  userId: string;
  email: string;
  orgId: string;
  orgName: string;
  role: string;
  currency: string;
  decimals: number;
  branchId: string;
  cashboxId: string | null;
  planCode: string;
  /** null = no end date. */
  periodEnd: string | null;
  isPlatformOwner: boolean;
  /** Every organization the user belongs to, for the organization switcher. */
  orgs?: Array<{ id: string; name: string; currency: string }>;
  /** Branches of the organization; branchId stays "" until one is chosen when there are several. */
  branches?: Array<{ id: string; name: string }>;
  /** True when the user belongs to several organizations and has not chosen one on this device. */
  needsOrgChoice?: boolean;
};

export type ShopProduct = {
  id: string; sku: string; name: string; price_minor: string; cost_minor: string; track_stock: boolean; currency: string;
  category: string | null; unit: string; min_qty_milli: string | null;
  /** Set when the price follows the exchange rate (0057, 0086): the server moves price_minor with each new rate. */
  list_currency?: string | null; list_price_minor?: string | null;
  /** The shop turned «السعر يتبع سعر الصرف» off for this item (0102); otherwise every priced item follows by itself. */
  follow_off?: boolean;
  /** Pieces in one carton (0060); stock, cost and prices stay per piece. */
  pack_size?: number | null;
};
export type ShopContact = { id: string; name: string; kind: "customer" | "supplier" | "both"; phone: string | null; currency: string };
export type CartLine = {
  productId: string | null; name: string; qtyMilli: bigint; unitMinor: bigint; barcode?: string | null;
  /** Bought by the carton: qtyMilli counts cartons and unitMinor is the carton price (purchases only). */
  pack?: number | null;
  /** Sales: what one piece cost, typed by the owner for goods that are not in the stock yet (0100). */
  costMinor?: bigint | null;
};
export type Balance = { contactId: string; name: string; phone: string | null; side: "receivable" | "payable"; amount: bigint };

export function todayISO(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function cartTotal(lines: CartLine[]): bigint {
  const valid = lines.filter((l) => l.qtyMilli > 0n);
  if (!valid.length) return 0n;
  return computeInvoice(valid.map((l) => ({ qtyMilli: l.qtyMilli, unitMinor: l.unitMinor }))).total;
}

function fail(prefix: string, message?: string): never {
  throw new Error(message ? `${prefix}: ${message}` : prefix);
}

const NEEDS_NET = "لا يوجد اتصال بالإنترنت. هذه العملية تحتاج الإنترنت: أعد المحاولة عند عودته.";

export const ALREADY_RECORDED = "هذه العملية سُجّلت فعلاً في محاولتك السابقة التي انقطع ردّها. إن أردت عملية ثانية مثلها فأعد المحاولة";

/**
 * Runs a money operation with a key that stays the same across retries of the same request
 * (see op-key.ts); the server stores the key with a fingerprint and replays the first result.
 */
async function keyed<T>(
  sb: SupabaseClient, ctx: ShopContext, scope: string, payload: unknown, prefix: string,
  run: (key: string, date: string) => PromiseLike<{ data: T; error: { message: string } | null }>,
  failPrefix: string,
): Promise<{ data: T; reused: boolean }> {
  // Known to be offline: nothing is sent and no key is reserved. Screens that can keep the
  // operation on the device do so before calling; the others say plainly that it needs internet.
  if (typeof navigator !== "undefined" && navigator.onLine === false) fail(failPrefix, NEEDS_NET);
  const slot = `${ctx.userId}:${scope}`;
  const lost = "انقطع الاتصال قبل وصول الرد. أعد المحاولة: لن تتكرر العملية.";
  // The same request sent long ago and never answered: a new key would record it twice if it did
  // arrive, and the old one would swallow a genuine second one. So the server is asked.
  const old = staleKey(slot, payload);
  if (old) {
    const { data, error } = await sb.rpc("get_operation_result", { p_org: ctx.orgId, p_key: old });
    if (error) fail(failPrefix, isNetworkError(error.message) ? lost : error.message);
    settleOperation(slot);
    if (data) fail(ALREADY_RECORDED);
  }
  const { key, date, reused } = operationKey(slot, payload, prefix, todayISO());
  let res: { data: T; error: { message: string } | null };
  try { res = await run(key, date); }
  catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (!notNow(m)) settleOperation(slot);
    fail(failPrefix, isNetworkError(m) ? lost : m);
  }
  if (res.error) {
    // Only a transport failure may have committed on the server; a refusal never did, so the
    // next attempt is a new operation with a fresh key and today's date. A lapsed sign-in says
    // nothing about an earlier attempt whose answer was lost: the key stays.
    if (!notNow(res.error.message)) settleOperation(slot);
    fail(failPrefix, isNetworkError(res.error.message) ? lost : res.error.message);
  }
  settleOperation(slot);
  wrote();
  return { data: res.data, reused };
}

/**
 * After a restart or reconnect: trades sent but never confirmed are looked up on the server.
 * Returns the numbers of trades that did commit (their keys are cleared); unknown ones stay
 * pending for a prompt retry.
 */
export async function reconcilePendingTrades(sb: SupabaseClient, ctx: ShopContext): Promise<string[]> {
  const committed: string[] = [];
  for (const p of pendingOperations(`${ctx.userId}:trade:${ctx.orgId}:`)) {
    const { data, error } = await sb.rpc("get_operation_result", { p_org: ctx.orgId, p_key: p.key });
    if (error) continue;
    const r = data as { number?: string } | null;
    if (r?.number) { committed.push(r.number); settleOperation(p.scope); }
  }
  return committed;
}

/** The invoice number the server recorded for a key; null when it recorded nothing. Throws when it cannot be asked. */
export async function recordedNumber(sb: SupabaseClient, ctx: ShopContext, key: string): Promise<string | null> {
  const { data, error } = await sb.rpc("get_operation_result", { p_org: ctx.orgId, p_key: key });
  if (error) throw new Error(error.message);
  return (data as { number?: string } | null)?.number ?? null;
}

/** A shop context for screens that pick the branch themselves (advanced, voice, barcode). */
export async function contextForBranch(
  sb: SupabaseClient, base: { orgId: string; userId: string }, branchId: string, currency: string,
): Promise<ShopContext> {
  const { data, error } = await sb.from("cashboxes").select("id, branch_id").eq("org_id", base.orgId).eq("currency", currency);
  if (error) fail("تعذر تحميل الصناديق", error.message);
  const box = (data ?? []).find((b) => b.branch_id === branchId) ?? (data ?? []).find((b) => b.branch_id === null) ?? null;
  const cashboxId = (box?.id as string | undefined) ?? await ensureCashbox(sb, base.orgId, branchId, currency);
  return {
    userId: base.userId, email: "", orgId: base.orgId, orgName: "", role: "", currency, decimals: 2,
    branchId, cashboxId, planCode: "", periodEnd: null, isPlatformOwner: false,
  };
}

/** The cash box for a branch and currency, created by the server when missing; null if refused. */
async function ensureCashbox(sb: SupabaseClient, orgId: string, branchId: string, currency: string): Promise<string | null> {
  try {
    const { data, error } = await sb.rpc("ensure_shop_cashbox", { p_org: orgId, p_branch: branchId, p_currency: currency });
    if (error && isNetworkError(error.message)) fail("تعذر تحميل الصندوق", error.message);
    return !error && typeof data === "string" && data ? data : null;
  } catch (e) { if (e instanceof Error && isNetworkError(e.message)) throw e; return null; }
}

/** True when the server refused the sign-in itself (missing, expired beyond refresh, or revoked). */
export function sessionRefused(e: { name?: string; status?: number }): boolean {
  if (e.name === "AuthSessionMissingError") return true;
  if (e.name === "AuthRetryableFetchError") return false;
  const st = e.status ?? 0;
  return st === 401 || st === 403 || (e.name === "AuthApiError" && st >= 400 && st < 500 && st !== 408 && st !== 429);
}

/** Loads the signed-in user's first organization with its branch, cashbox and currency. */
export async function loadContext(
  sb: SupabaseClient, preferredOrgId?: string | null, preferredBranch?: (orgId: string) => string | null,
): Promise<ShopContext | null> {
  const { data: u, error: authError } = await sb.auth.getUser();
  // Only a sign-in the server really refused means "signed out". A failed connection, a time-out
  // or a server error is not a refusal: it is thrown, so an app already open keeps working.
  if (authError && !sessionRefused(authError)) fail("تعذر الاتصال بالخادم", authError.message);
  const user = u.user;
  if (!user) return null;
  // One request with everything below; without it (null) the parts are asked for one by one.
  const start = await readShopStart(sb).catch((e: unknown) => fail("تعذر تحميل بيانات المحل", e instanceof Error ? e.message : String(e)));
  const { data: all, error } = start
    ? { data: start.shops.map((s) => ({ org_id: s.org_id, role: s.role, organizations: s.name === null ? null : { name: s.name, base_currency: s.base_currency ?? "", default_currency: s.default_currency } })), error: null }
    : await sb.from("memberships").select("org_id, role, organizations(name, base_currency, default_currency)").eq("user_id", user.id).limit(100);
  if (error) fail("تعذر تحميل بيانات المحل", error.message);
  const rows = (all ?? []) as Array<{ org_id: string; role: string; organizations: unknown }>;
  // Several organizations: never guess. The user picks one (remembered on this device).
  const preferred = rows.find((r) => preferredOrgId && r.org_id === preferredOrgId) ?? null;
  const m = preferred ?? (rows.length === 1 ? rows[0] : null);
  const orgs = rows.map((r) => {
    const o = (Array.isArray(r.organizations) ? r.organizations[0] : r.organizations) as { name: string; base_currency: string; default_currency: string | null } | null;
    return { id: r.org_id as string, name: o?.name ?? "", currency: o?.default_currency || o?.base_currency || "" };
  });
  const owner0 = rows.length > 1 ? (start ? start.is_owner === true : (await sb.rpc("is_platform_owner")).data === true) : false;
  if (!m) return { userId: user.id, email: user.email ?? "", orgId: "", orgName: "", role: "", currency: "", decimals: 2, branchId: "", cashboxId: null, planCode: "", periodEnd: null, isPlatformOwner: owner0, orgs, needsOrgChoice: rows.length > 1 };
  const org = (Array.isArray(m.organizations) ? m.organizations[0] : m.organizations) as { name: string; base_currency: string; default_currency: string | null } | null;
  const currency = org?.default_currency || org?.base_currency || SHOP_CURRENCY;
  const got = start?.shops.find((s) => s.org_id === m.org_id);
  const [curRes, branchRes, boxRes, subRes, { data: owner }] = got && start ? [
    { data: currency in got.currencies ? { decimals: got.currencies[currency] } : null, error: null }, { data: got.branches, error: null },
    { data: got.cashboxes.filter((b) => b.currency === currency), error: null }, { data: got.subscription, error: null }, { data: start.is_owner },
  ] as const : await Promise.all([
    sb.from("currencies").select("decimals").eq("code", currency).maybeSingle(),
    sb.from("branches").select("id, name").eq("org_id", m.org_id).order("name"),
    sb.from("cashboxes").select("id, branch_id, currency").eq("org_id", m.org_id).eq("currency", currency),
    sb.from("subscriptions").select("plan_code, period_end").eq("org_id", m.org_id).maybeSingle(),
    sb.rpc("is_platform_owner"),
  ]);
  // A read that failed is not «none»: a shop opened (and saved) without its branch or box cannot sell.
  // (PGRST116: the answer came, only not as one row.)
  const lost = (e: { message: string; code?: string } | null) => (e && e.code !== "PGRST116" ? e : null);
  const failed = branchRes.error ?? boxRes.error ?? lost(curRes.error) ?? lost(subRes.error);
  if (failed) fail("تعذر تحميل بيانات المحل", failed.message);
  const cur = curRes.data, branches = branchRes.data, boxes = boxRes.data, sub = subRes.data;
  // One branch: use it. Several: only a branch the user chose (and that still exists).
  const branchList = (branches ?? []).map((b) => ({ id: b.id as string, name: b.name as string }));
  const branchId = resolveBranchSelection(preferredBranch?.(m.org_id) ?? "", branchList);
  // The cashbox must belong to the chosen branch (or be organization-wide) and use the shop currency.
  const box = branchId ? (boxes?.find((b) => b.branch_id === branchId) ?? boxes?.find((b) => b.branch_id === null) ?? null) : null;
  // No box for this branch and currency (a branch added later, or a shop that changed currency):
  // the server opens one (0074), so sales, expenses and payments do not all fail.
  const cashboxId = box?.id ?? (branchId ? await ensureCashbox(sb, m.org_id, branchId, currency) : null);
  return {
    userId: user.id, email: user.email ?? "", orgId: m.org_id, orgName: org?.name ?? "", role: String(m.role),
    currency, decimals: cur?.decimals ?? 2, branchId, cashboxId,
    planCode: (sub?.plan_code as string | undefined) ?? "free", periodEnd: (sub?.period_end as string | null | undefined) ?? null,
    isPlatformOwner: owner === true,
    orgs,
    branches: branchList,
  };
}

/** The currency every shop works in. The dollar is only the value of an amount, shown under it. */
const SHOP_CURRENCY = "SYP";

export async function createShop(sb: SupabaseClient, name: string): Promise<void> {
  const { data, error } = await sb.rpc("create_organization", { p_name: name.trim(), p_base_currency: SHOP_CURRENCY });
  if (error) fail("تعذر إنشاء المحل", error.message);
  if (typeof data === "string") { rememberNewShop(data); void announceNewShop(sb); }
}

const NEW_SHOP_KEY = "sama-new-shop";
const NEW_SHOP_DAYS = 3;
let announceTried = false; // one try each time the app opens
function rememberNewShop(orgId: string) {
  try { localStorage.setItem(NEW_SHOP_KEY, JSON.stringify({ org: orgId, at: Date.now() })); } catch { /* announced now or not at all */ }
}
/**
 * Tells the platform owner's phone about the shop just made (0098). Kept on the device until it got
 * through, and asked again when the app opens, for three days. The database announces a shop once.
 */
export async function announceNewShop(sb: SupabaseClient): Promise<void> {
  try {
    const kept = JSON.parse(localStorage.getItem(NEW_SHOP_KEY) ?? "null") as { org?: unknown; at?: unknown } | null;
    if (!kept || announceTried) return;
    announceTried = true;
    if (typeof kept.org !== "string" || typeof kept.at !== "number" || Date.now() - kept.at > NEW_SHOP_DAYS * 86_400_000) { localStorage.removeItem(NEW_SHOP_KEY); return; }
    const { data, error } = await sb.functions.invoke("support-notify", { body: { action: "new_shop", org_id: kept.org } });
    if (!error && (data as { ok?: unknown } | null)?.ok === true) localStorage.removeItem(NEW_SHOP_KEY);
  } catch { /* asked again next time */ }
}

/** Moves a dollar shop to the lira (0086): prices, cash and goods at this rate; old invoices stay as they are. */
export async function switchToLira(sb: SupabaseClient, orgId: string, rate: string): Promise<void> {
  const { error } = await sb.rpc("switch_shop_to_lira", { p_org: orgId, p_rate: normalizeRate(rate) });
  if (error) fail("لم يتحوّل المحل", error.message);
}

const PRODUCT_COLS = "id, sku, name, price_minor, cost_minor, track_stock, currency, category, unit, min_qty_milli";

const LOCAL_PENDING = "أُضيف دون إنترنت ولم يُرسل بعد";

/** True for a failure that means "no connection", never for a refusal from the server. */
function offlineFailure(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e ?? "");
  return isNetworkError(m) || (typeof navigator !== "undefined" && navigator.onLine === false);
}

/**
 * True when an operation failed only for want of a connection, before anything was recorded (or,
 * for LOST_CONNECTION, when a queued copy takes over the same key): it can be kept on the device.
 * So can one that arrived with a token still being renewed.
 */
export function canKeepOffline(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e ?? "");
  return m.includes(LOST_CONNECTION) || /jwt expired/i.test(m) || m.includes(LOCAL_PENDING) || offlineFailure(e);
}

/** The lines and contact a failed recordTrade had already resolved (same fingerprint when queued). */
export function resolvedTrade(e: unknown, lines: CartLine[], contactId: string | null): { lines: CartLine[]; contactId: string | null } {
  const x = e as { resolvedLines?: CartLine[]; resolvedContact?: string | null } | null;
  return x?.resolvedLines ? { lines: x.resolvedLines, contactId: x.resolvedContact ?? contactId } : { lines, contactId };
}

/** Items saved on the device plus new items waiting in the queue (so they can be sold again offline). */
export function offlineProducts(ctx: Pick<ShopContext, "orgId" | "userId" | "currency">, saved?: ShopProduct[]): ShopProduct[] {
  const list = saved ?? loadCache<ShopProduct>(cacheKey("products", ctx.orgId, ctx.currency));
  const known = new Set(list.map((p) => p.name.trim().toLowerCase()));
  const skus = new Set(list.map((p) => p.sku).filter(Boolean));
  const extra = queuedItems(readOutbox(outboxKey(ctx.orgId, ctx.userId)), ctx.currency)
    .filter((n) => (n.sku ? !skus.has(n.sku) : !known.has(n.name.toLowerCase())))
    .map((n): ShopProduct => ({ id: n.id, sku: n.sku, name: n.name, price_minor: n.price_minor, cost_minor: n.cost_minor, track_stock: false, currency: ctx.currency, category: null, unit: "piece", min_qty_milli: null }));
  return [...list, ...extra];
}

/** Names saved on the device plus names added offline and not sent yet. */
export function offlineContacts(ctx: Pick<ShopContext, "orgId" | "userId" | "currency">, kind: "customer" | "supplier", saved?: ShopContact[]): ShopContact[] {
  const list = saved ?? loadCache<ShopContact>(cacheKey(kind === "customer" ? "customers" : "suppliers", ctx.orgId, ctx.currency));
  const ids = new Set(list.map((c) => c.id));
  return [...list, ...queuedContacts(readOutbox(outboxKey(ctx.orgId, ctx.userId)), kind, ctx.currency).filter((c) => !ids.has(c.id))];
}

/* ---------- stock known on the device (for sales made offline) ---------- */
const stockKey = (orgId: string, branchId: string) => `sama-cache:stock:${orgId}:${branchId}`;
/** Saved stock of one branch: the business day it was read and quantity (milli) per item. */
type StockCopy = { day: string; qty: Record<string, string> };

function readStockCopy(orgId: string, branchId: string): StockCopy | null {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(stockKey(orgId, branchId));
    if (raw === null) return null;
    const v = JSON.parse(raw) as Partial<StockCopy> | null;
    return v && typeof v.day === "string" && v.qty && typeof v.qty === "object" ? { day: v.day, qty: v.qty as Record<string, string> } : null;
  } catch { return null; }
}
function writeStockCopy(orgId: string, branchId: string, copy: StockCopy): void {
  try { localStorage.setItem(stockKey(orgId, branchId), JSON.stringify(copy)); } catch { /* optional */ }
}

/**
 * Saves the branch's stock of every item, read page by page (the server returns at most 1,000
 * rows a request). An incomplete read keeps the previous copy: a missing item would read as zero.
 */
async function saveStockCopy(sb: SupabaseClient, ctx: Pick<ShopContext, "orgId" | "userId" | "branchId">): Promise<void> {
  if (!ctx.branchId) return;
  // An incomplete read ends here, before any queued sale is confirmed because of it.
  const incomplete = new Error("incomplete stock read");
  const readAll = async () => {
    const qty: Record<string, string> = {};
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await sb.from("v_stock_on_hand").select("product_id, qty_milli")
        .eq("org_id", ctx.orgId).eq("branch_id", ctx.branchId).order("product_id").range(from, from + PAGE - 1);
      if (error || !Array.isArray(data)) throw incomplete;
      for (const r of data as Array<{ product_id: string; qty_milli: unknown }>) {
        qty[r.product_id] = (BigInt(qty[r.product_id] ?? "0") + BigInt(String(r.qty_milli ?? "0"))).toString();
      }
      if (data.length < PAGE) break;
      if (from > 200_000) throw incomplete; // never loop without end
    }
    return qty;
  };
  try {
    const qty = await readConfirmed(sb, ctx, readAll, { stock: ctx.branchId });
    writeStockCopy(ctx.orgId, ctx.branchId, { day: todayISO(), qty });
  } catch { /* keep the previous copy */ }
}

/** Moves the saved stock by recorded trades (so the copy stays right until the next refresh). */
function moveStockCopy(orgId: string, branchId: string, trades: Array<{ kind: "sales" | "purchase"; lines: Array<{ product_id: string; qty_milli: string; cost_minor?: string }> }>): void {
  const copy = readStockCopy(orgId, branchId);
  if (!copy || !trades.length) return;
  for (const t of trades) for (const l of t.lines) {
    if (!l.product_id) continue;
    const q = BigInt(l.qty_milli);
    const had = BigInt(copy.qty[l.product_id] ?? "0"), left = had + (t.kind === "sales" ? -q : q);
    copy.qty[l.product_id] = (l.cost_minor && left < 0n ? (had < 0n ? had : 0n) : left).toString();
  }
  writeStockCopy(orgId, branchId, copy);
}

/** Marks a check the seller may pass by pressing again (the device may not know everything). */
export const CONFIRM_AGAIN = "اضغط الزر مرة ثانية للحفظ رغم ذلك";
export const isSoftCheck = (e: unknown): boolean => e instanceof Error && e.message.includes(CONFIRM_AGAIN);

/**
 * A milli quantity as text, exactly (BigInt only): 2500n -> "2.5", 3000n -> "3", -1250n -> "-1.25".
 * Never through Number, which loses digits above 2^53.
 */
export function milliText(milli: bigint): string {
  const neg = milli < 0n;
  const v = neg ? -milli : milli;
  const frac = (v % 1000n).toString().padStart(3, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${v / 1000n}${frac ? `.${frac}` : ""}`;
}

/**
 * The same stock rule as the server, before a sale is kept offline: the last saved stock of the
 * branch plus queued purchases minus queued sales must cover it, or the sale is refused (no
 * override, as online). Only a device that never saved the stock checks nothing.
 */
function checkOfflineStock(ctx: Pick<ShopContext, "orgId" | "userId" | "branchId" | "currency">, lines: Array<{ product_id: string; qty_milli: string; name: string; cost_minor?: string }>): void {
  const copy = readStockCopy(ctx.orgId, ctx.branchId);
  if (!copy) return;
  const tracked = new Set(loadCache<ShopProduct>(cacheKey("products", ctx.orgId, ctx.currency)).filter((p) => p.track_stock).map((p) => p.id));
  const need = new Map<string, { qty: bigint; name: string }>();
  for (const l of lines) {
    if (!l.product_id || !tracked.has(l.product_id)) continue;
    const n = need.get(l.product_id);
    need.set(l.product_id, { qty: (n?.qty ?? 0n) + BigInt(l.qty_milli), name: l.name });
  }
  // With its cost typed, what is missing enters the stock with the sale.
  for (const l of lines) if (l.cost_minor) need.delete(l.product_id);
  if (!need.size) return;
  const queued = readOutbox(outboxKey(ctx.orgId, ctx.userId));
  for (const [pid, n] of need) {
    let have = BigInt(copy.qty[pid] ?? "0");
    for (const q of queued) {
      if (q.op !== "trade" || q.status === "failed" || q.branchId !== ctx.branchId) continue;
      for (const l of q.lines) {
        if (l.product_id !== pid) continue;
        const left = have + (q.kind === "purchase" ? BigInt(l.qty_milli) : -BigInt(l.qty_milli));
        have = l.cost_minor && left < 0n ? (have < 0n ? have : 0n) : left; // sold with its cost: what was missing came in with it
      }
    }
    if (n.qty > have) {
      const left = have > 0n ? have : 0n;
      const txt = milliText(left);
      fail(`نفد المخزون: المتوفر من «${n.name}» ${txt} فقط`, "سجّل شراء البضاعة أولاً، ثم أعد البيع");
    }
  }
}

/**
 * Cash paid out offline (expense, cash purchase, payment to a supplier) must be covered by the
 * last cash figure saved today plus the cash of what is queued, or the server refuses it later.
 */
function checkOfflineCash(ctx: Pick<ShopContext, "orgId" | "userId" | "branchId" | "currency" | "decimals">, outMinor: bigint): void {
  if (outMinor <= 0n) return;
  const fig = readSavedToday<{ cash?: unknown }>(ctx.orgId, ctx.userId, ctx.branchId, ctx.currency, todayISO());
  if (!fig || fig.cash === undefined || fig.cash === null) return;
  let have: bigint;
  try { have = BigInt(String(fig.cash)) + outboxSummary(readOutbox(outboxKey(ctx.orgId, ctx.userId))).pendingCash; } catch { return; }
  if (outMinor > have) {
    const shown = have > 0n ? have : 0n;
    const d = 10n ** BigInt(ctx.decimals);
    fail(`حسب آخر رصيد محفوظ، في الصندوق ${(shown / d).toString()} ${ctx.currency} تقريباً، وقد يرفض الخادم هذا المبلغ عند عودة الإنترنت`, CONFIRM_AGAIN);
  }
}

export async function listProducts(sb: SupabaseClient, ctx: ShopContext): Promise<ShopProduct[]> {
  try {
    const [list] = await Promise.all([listProductsOnline(sb, ctx), saveStockCopy(sb, ctx)]);
    saveCache(cacheKey("products", ctx.orgId, ctx.currency), list);
    return list;
  } catch (e) {
    // No connection: the last saved list (and new items still queued), if this device has one.
    if (offlineFailure(e) && hasCache(cacheKey("products", ctx.orgId, ctx.currency))) return offlineProducts(ctx);
    throw e;
  }
}

function hasCache(key: string): boolean {
  try { return typeof localStorage !== "undefined" && localStorage.getItem(key) !== null; } catch { return false; }
}

async function listProductsOnline(sb: SupabaseClient, ctx: ShopContext): Promise<ShopProduct[]> {
  const query = (cols: string) => allRows((from, to) => sb.from("v_products_safe").select(cols)
    .eq("org_id", ctx.orgId).eq("currency", ctx.currency).eq("is_active", true).order("name").order("id").range(from, to));
  const missing = (e: { message: string; code?: string } | null, re: RegExp) => !!e && re.test(`${e.message} ${e.code ?? ""}`);
  let { data, error } = await query(`${PRODUCT_COLS}, list_currency, list_price_minor, pack_size, follow_off`);
  if (missing(error, /follow_off|42703/)) ({ data, error } = await query(`${PRODUCT_COLS}, list_currency, list_price_minor, pack_size`));
  // A database without 0060 has no carton size, and one without 0057 no list prices: items still load.
  if (missing(error, /pack_size|42703/)) ({ data, error } = await query(`${PRODUCT_COLS}, list_currency, list_price_minor`));
  if (missing(error, /list_currency|list_price_minor|42703/)) ({ data, error } = await query(PRODUCT_COLS));
  if (error) fail("تعذر تحميل الأصناف", error.message);
  return (data ?? []) as unknown as ShopProduct[];
}

/** The customers' names as the server has them now. Throws when it cannot be asked: never a saved copy. */
export async function customersNow(sb: SupabaseClient, ctx: ShopContext): Promise<ShopContact[]> {
  const { data, error } = await allRows<ShopContact>((from, to) => sb.from("v_contacts_safe").select("id, name, kind, phone, currency")
    .eq("org_id", ctx.orgId).eq("currency", ctx.currency).eq("is_active", true).in("kind", ["customer", "both"]).order("name").order("id").range(from, to));
  if (error) fail("تعذر تحميل الأسماء", error.message);
  return data ?? [];
}

export async function listContacts(sb: SupabaseClient, ctx: ShopContext, kind: "customer" | "supplier"): Promise<ShopContact[]> {
  const key = cacheKey(kind === "customer" ? "customers" : "suppliers", ctx.orgId, ctx.currency);
  try {
    const { data, error } = await allRows<ShopContact>((from, to) => sb.from("v_contacts_safe").select("id, name, kind, phone, currency")
      .eq("org_id", ctx.orgId).eq("currency", ctx.currency).eq("is_active", true).in("kind", [kind, "both"]).order("name").order("id").range(from, to));
    if (error) fail("تعذر تحميل الأسماء", error.message);
    const list = data ?? [];
    saveCache(key, list);
    // Names added offline and not sent yet stay visible until the server has them.
    return offlineContacts(ctx, kind, list);
  } catch (e) {
    if (offlineFailure(e)) return offlineContacts(ctx, kind);
    throw e;
  }
}

function contactPayload(ctx: ShopContext, name: string, kind: "customer" | "supplier", phone: string) {
  return { org: ctx.orgId, name: name.trim(), kind, phone: phone.trim(), currency: ctx.currency, branch: ctx.branchId };
}

/**
 * A new customer or supplier kept on the device; returns its local id, usable at once in a queued
 * sale, purchase or payment. A lost online attempt for the same name is taken over (same key), so
 * the server never gets the name twice.
 */
export function queueOfflineContact(ctx: ShopContext, name: string, kind: "customer" | "supplier", phone: string): string {
  if (!name.trim()) fail("اكتب الاسم");
  const box = outboxKey(ctx.orgId, ctx.userId);
  // The same new name typed again offline is the same person, not a second one.
  const same = readOutbox(box).find((s): s is OutboxContact => s.op === "contact" && s.kind === kind && s.status !== "failed" && s.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (same) {
    const pending = operationKey(`${ctx.userId}:contact:${ctx.orgId}`, contactPayload(ctx, name, kind, phone), "shop-contact", same.date);
    settleOperation(`${ctx.userId}:contact:${ctx.orgId}`);
    // A lost online attempt for this name may have reached the server: the queued copy (never
    // sent yet) takes over its key, so the server replays it instead of adding the name twice.
    if (pending.reused && same.attempts === 0 && same.key !== pending.key) {
      writeOutbox(box, readOutbox(box).map((s) => (s.key === same.key ? { ...s, key: pending.key, date: pending.date, attempts: 1 } : s)));
    }
    return same.localId;
  }
  const item = makeOfflineContact({ orgId: ctx.orgId, branchId: ctx.branchId, currency: ctx.currency, name, kind, phone, date: todayISO() });
  return enqueue(ctx, `contact:${ctx.orgId}`, adoptPending(ctx, `contact:${ctx.orgId}`, contactPayload(ctx, name, kind, phone), "shop-contact", item)).localId;
}

/**
 * Adds a name online, or on the device when there is no connection (then a local id comes back).
 * Use queueOfflineContact directly when the screen already knows it is offline.
 */
export async function addContactAnyway(sb: SupabaseClient, ctx: ShopContext, name: string, kind: "customer" | "supplier", phone: string, wait?: AbortSignal): Promise<{ id: string; offline: boolean }> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { id: queueOfflineContact(ctx, name, kind, phone), offline: true };
  try { return { id: await addContact(sb, ctx, name, kind, phone, wait), offline: false }; }
  catch (e) {
    // A lost reply is safe to keep too: the queued name takes over the same key (adoptPending).
    if (canKeepOffline(e)) return { id: queueOfflineContact(ctx, name, kind, phone), offline: true };
    throw e;
  }
}

/**
 * The server id for a name added offline: sends what is queued first when needed. Throws when the
 * name is still only on this device (no connection), so an online call never gets a local id.
 */
async function resolveContactId(sb: SupabaseClient, ctx: Pick<ShopContext, "orgId" | "userId">, id: string | null, wait?: AbortSignal): Promise<string | null> {
  if (!id || !isLocalId(id)) return id;
  const known = readIdMap(idMapKey(ctx.orgId, ctx.userId)).get(id);
  if (known) return known;
  const refused = readOutbox(outboxKey(ctx.orgId, ctx.userId)).find((s) => s.op === "contact" && s.localId === id && s.status === "failed");
  if (refused) fail("رفض الخادم هذا الاسم", `${refused.error ?? ""} — صحّحه من قائمة العمليات المعلّقة أو اختر اسماً آخر`);
  // The queue goes on sending by itself when the wait is over; it is never cut short.
  if (!(await finishesWithin(syncOutbox(sb, ctx), wait))) savedInTime(false);
  const now = readIdMap(idMapKey(ctx.orgId, ctx.userId)).get(id);
  if (now) return now;
  fail(`هذا الاسم ${LOCAL_PENDING}`, "انتظر حتى يُرسل ثم أعد المحاولة");
}

async function addContact(sb: SupabaseClient, ctx: ShopContext, name: string, kind: "customer" | "supplier", phone: string, wait?: AbortSignal): Promise<string> {
  const payload = contactPayload(ctx, name, kind, phone);
  const { data } = await keyed(sb, ctx, `contact:${ctx.orgId}`, payload, "shop-contact", (key) => within(sb.rpc("create_contact", {
    p_org: ctx.orgId, p_name: name.trim(), p_kind: kind, p_currency: ctx.currency,
    p_phone: phone.trim() || null, p_email: null, p_credit_limit_minor: "0", p_notes: null,
    p_opening_balance_minor: "0", p_opening_side: kind === "customer" ? "receivable" : "payable",
    p_opening_due_date: null, p_branch: ctx.branchId || null, p_key: key,
  }), wait), "تعذر حفظ الاسم");
  if (typeof data !== "string") fail("تعذر حفظ الاسم");
  return data;
}

/**
 * One line of an old debt book: a new customer with what was left on them. The key belongs to the
 * line, so sending it again after a lost reply is answered with the same customer, never a second one.
 * "unknown" means the reply was lost: only the very same line may be sent again.
 */
export async function addOpeningDebt(sb: SupabaseClient, ctx: ShopContext, line: { key: string; name: string; amountMinor: bigint }): Promise<"saved" | "unknown"> {
  if (!line.name.trim()) fail("اكتب الاسم");
  if (line.amountMinor <= 0n) fail("اكتب المبلغ");
  let res: { data: unknown; error: { message: string; code?: string } | null; status?: number };
  try {
    res = await sb.rpc("create_contact", {
      p_org: ctx.orgId, p_name: line.name.trim(), p_kind: "customer", p_currency: ctx.currency,
      p_phone: null, p_email: null, p_credit_limit_minor: "0", p_notes: "من دفتر الديون القديم",
      p_opening_balance_minor: line.amountMinor.toString(), p_opening_side: "receivable",
      p_opening_due_date: null, p_branch: ctx.branchId || null, p_key: line.key,
    });
  } catch (e) { if (isNetworkError(e instanceof Error ? e.message : String(e))) return "unknown"; throw e; }
  if (res.error) {
    // A gateway's own error (no database code) says nothing about whether the row was saved.
    if (isNetworkError(res.error.message) || ((res.status ?? 0) >= 500 && !res.error.code)) return "unknown";
    fail("لم يُحفظ الدين", res.error.message);
  }
  if (typeof res.data === "string") wrote();
  return typeof res.data === "string" ? "saved" : "unknown";
}

/**
 * Records a sale or a purchase: unknown item names become products, then the invoice is
 * inserted and posted in one go. paidMinor = total means cash; less than total puts the rest
 * on the customer/supplier.
 */
export async function recordTrade(
  sb: SupabaseClient, ctx: ShopContext, kind: "sales" | "purchase",
  lines: CartLine[], paidMinor: bigint, contactId: string | null,
  /** "owner": goods bought with the owner's own money (paid in full, the cash box is not touched). Online only. */
  funding: "box" | "owner" = "box",
  /** Ends the wait for the server; only for a caller that then keeps the trade on the device. */
  wait?: AbortSignal,
  /** Told the operation's key just before the request leaves the device. */
  leaving?: (key: string) => void,
): Promise<{ invoiceId: string; number: string; replayed: boolean }> {
  const owner = funding === "owner";
  if (owner && kind !== "purchase") fail("الدفع من مال المالك للشراء فقط");
  // An item that exists only in this device's queue is a new item here too (saved by name or code).
  lines = lines.map((l) => { const n = newItemOf(l.productId); return n ? { ...l, productId: null, barcode: l.barcode ?? n.barcode } : l; });
  contactId = await resolveContactId(sb, ctx, contactId, wait);
  // A line with a quantity but no name is refused below, never dropped: the total on screen
  // includes it, so leaving it out would record less than the shopkeeper saw.
  let active = lines.filter((l) => l.qtyMilli > 0n);
  if (!active.length) fail("أضف صنفاً واحداً على الأقل");
  if (active.some((l) => l.unitMinor <= 0n)) fail(kind === "sales" ? "اكتب سعر البيع لكل صنف" : "اكتب سعر الشراء لكل صنف");
  active = withCosts(ctx, kind, active);
  const total = cartTotal(active);
  if (total <= 0n) fail("الإجمالي صفر");
  if (paidMinor < 0n || paidMinor > total) fail("المبلغ المدفوع يجب أن يكون بين صفر والإجمالي");
  if (owner && paidMinor !== total) fail("الشراء من مالك الخاص يُدفع كاملاً");
  if (paidMinor < total && !contactId) fail(kind === "sales" ? "اختر الزبون الذي عليه الباقي" : "اختر المورد الذي له الباقي");
  if (paidMinor > 0n && !ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل");
  if (!ctx.branchId) fail("لا يوجد فرع للمحل");
  if (active.some((l) => l.pack && (kind !== "purchase" || !l.productId))) fail("الشراء بالكرتونة لصنف محفوظ فقط");
  for (const l of active) if (l.pack) cartonLines(l.qtyMilli, l.pack, l.unitMinor); // validate before any write

  const resolved: Array<{ productId: string; line: CartLine }> = [];
  if (active.some((l) => !l.productId && !l.name.trim())) fail("اكتب اسم كل صنف جديد");
  for (const l of active) {
    if (l.productId) { resolved.push({ productId: l.productId, line: l }); continue; }
    if (l.barcode) {
      // A new item scanned by barcode keeps the barcode as its code, so the next scan finds it.
      const { data, error } = await within(sb.rpc("upsert_barcode_product", {
        p_org: ctx.orgId, p_sku: l.barcode, p_name: l.name.trim(), p_currency: ctx.currency,
        p_price_minor: kind === "sales" ? l.unitMinor.toString() : "0",
        p_cost_minor: kind === "purchase" ? l.unitMinor.toString() : "0",
        p_track_stock: kind === "purchase",
      }), wait);
      const id = (data as { id?: string } | null)?.id;
      if (error || !id) fail(`تعذر حفظ الصنف «${l.name.trim()}»`, error?.message);
      resolved.push({ productId: id, line: l });
      continue;
    }
    const { data, error } = await within(sb.rpc("upsert_quick_product", {
      p_org: ctx.orgId, p_name: l.name.trim(), p_currency: ctx.currency,
      p_price_minor: kind === "sales" ? l.unitMinor.toString() : "0",
      p_cost_minor: kind === "purchase" ? l.unitMinor.toString() : "0",
      p_track_stock: kind === "purchase",
    }), wait);
    const id = (data as { id?: string } | null)?.id;
    if (error || !id) fail(`تعذر حفظ الصنف «${l.name.trim()}»`, error?.message);
    resolved.push({ productId: id, line: l });
  }

  // One atomic server call: numbered on the server, posted in the same transaction, and
  // replayed (not duplicated) when retried with the same key after a lost response.
  const wire = tradeWire(resolved).map(({ name: _n, barcode: _b, ...w }) => w);
  const { payload, cashbox } = tradePayload(ctx, kind, contactId, wire, paidMinor);
  let data: unknown;
  try {
    ({ data } = owner
      // One server operation: the owner's money enters the box and pays the supplier (never twice).
      ? await keyed(sb, ctx, `trade:${ctx.orgId}:purchase-owner`, { ...payload, funding: "owner" }, "shop-buy-own", (key, date) => { leaving?.(key); return sb.rpc("record_owner_funded_purchase", {
        p_org: ctx.orgId, p_branch: ctx.branchId, p_contact: contactId, p_currency: ctx.currency,
        p_lines: wire, p_cashbox: ctx.cashboxId, p_key: key, p_issue_date: date,
      }); }, "لم تُسجَّل العملية")
      : await keyed(sb, ctx, `trade:${ctx.orgId}:${kind}`, payload, kind === "sales" ? "shop-sale" : "shop-buy", (key, date) => { leaving?.(key); return within(sb.rpc(...tradeCall(kind, wire, {
        p_org: ctx.orgId, p_branch: ctx.branchId, p_kind: kind, p_contact: contactId, p_currency: ctx.currency,
        p_lines: wire, p_paid_minor: paidMinor.toString(), p_cashbox: cashbox, p_key: key, p_issue_date: date,
      })), wait); }, "لم تُسجَّل العملية"));
  } catch (e) {
    // The lines now carry the saved items' ids and the real contact, so a queued copy of this
    // trade has the same fingerprint and takes over the lost attempt's key (never a duplicate).
    if (e instanceof Error) Object.assign(e, { resolvedLines: resolved.map(({ productId, line }) => ({ ...line, productId })), resolvedContact: contactId });
    throw e;
  }
  const r = data as { invoice_id?: string; number?: string; replayed?: boolean } | null;
  if (!r?.invoice_id || !r.number) fail("لم تُسجَّل العملية");
  if (!r.replayed) moveStockCopy(ctx.orgId, ctx.branchId, [{ kind, lines: wire }]);
  return { invoiceId: r.invoice_id, number: r.number, replayed: r.replayed === true };
}

/* ---------------- العمل دون إنترنت ---------------- */
export const LOST_CONNECTION = "انقطع الاتصال قبل وصول الرد";

// The online call and the offline queue build the request from the same helpers, so a queued
// operation whose online attempt was lost in transit carries the same fingerprint, key and date:
// if that attempt did reach the server, sending the queued copy replays it instead of doubling it.

type WireLine = { product_id: string; qty_milli: string; unit_minor: string; name: string; barcode?: string | null; cost_minor?: string };
/** A sale with typed costs goes through the function that also enters the goods; the key and the replay are the same. */
const tradeCall = (kind: "sales" | "purchase", lines: Array<{ cost_minor?: string }>, args: Record<string, unknown>): [string, Record<string, unknown>] => {
  if (kind !== "sales" || !lines.some((l) => l.cost_minor)) return ["record_shop_trade", args];
  const { p_kind: _k, ...rest } = args;
  return ["record_shop_sale_with_costs", rest];
};

/**
 * One cost for one item: once a sale brings an item into the stock at its cost, another line or a later
 * queued sale of it without the cost would find an empty shelf and be refused.
 */
function withCosts(ctx: ShopContext, kind: "sales" | "purchase", lines: CartLine[]): CartLine[] {
  if (kind !== "sales" || !["owner", "admin", "accountant"].includes(ctx.role)) return lines.map((l) => (l.costMinor ? { ...l, costMinor: null } : l));
  const id = (l: { productId?: string | null; barcode?: string | null; name: string }) => l.productId || (l.barcode ? `b:${l.barcode}` : `n:${l.name.trim().toLowerCase()}`);
  const known = new Map<string, bigint>();
  for (const s of readOutbox(outboxKey(ctx.orgId, ctx.userId))) {
    if (s.op !== "trade" || s.kind !== "sales" || s.status === "failed") continue;
    for (const l of s.lines) if (l.cost_minor) known.set(id({ productId: l.product_id, barcode: l.barcode, name: l.name }), BigInt(l.cost_minor));
  }
  // The queue only speaks for items that wait in it; a saved item's stock is known.
  for (const k of known.keys()) if (!/^[bn]:/.test(k)) known.delete(k);
  for (const l of lines) if (l.costMinor && l.costMinor > 0n) known.set(id(l), l.costMinor);
  return lines.map((l) => (l.costMinor && l.costMinor > 0n ? l : { ...l, costMinor: known.get(id(l)) ?? null }));
}

/** Cartons become pieces at an exact piece price, so stock and cost stay per piece. */
function tradeWire(resolved: Array<{ productId: string; line: CartLine }>): WireLine[] {
  return resolved.flatMap(({ productId, line }) => (line.pack
    ? cartonLines(line.qtyMilli, line.pack, line.unitMinor)
    : [{ qtyMilli: line.qtyMilli, unitMinor: line.unitMinor }]
  ).map((p) => ({
    product_id: productId, qty_milli: p.qtyMilli.toString(), unit_minor: p.unitMinor.toString(), name: line.name,
    ...(productId ? {} : { barcode: line.barcode ?? null }),
    ...(line.costMinor && line.costMinor > 0n && !line.pack ? { cost_minor: line.costMinor.toString() } : {}),
  })));
}

function tradePayload(ctx: ShopContext, kind: "sales" | "purchase", contactId: string | null, wire: Array<Omit<WireLine, "name">>, paidMinor: bigint) {
  const cashbox = paidMinor > 0n ? ctx.cashboxId : null;
  return { cashbox, payload: { org: ctx.orgId, branch: ctx.branchId, kind, contact: contactId, currency: ctx.currency, lines: wire, paid: paidMinor, cashbox } };
}

function expenseMemo(what: string, note: string): string {
  return note.trim() ? `${what} — ${note.trim()}` : what;
}
function expensePayload(ctx: ShopContext, amountMinor: bigint, memo: string) {
  return { org: ctx.orgId, branch: ctx.branchId, currency: ctx.currency, amount: amountMinor, memo };
}
function paymentPayload(ctx: ShopContext, b: Pick<Balance, "contactId" | "side">, amountMinor: bigint) {
  return { contact: b.contactId, side: b.side, branch: ctx.branchId, cashbox: ctx.cashboxId, currency: ctx.currency, amount: amountMinor };
}

/** The server id of a name added offline once it is known on this device; other ids unchanged. */
function realIdOf(ctx: Pick<ShopContext, "orgId" | "userId">, id: string | null): string | null {
  return id && isLocalId(id) ? readIdMap(idMapKey(ctx.orgId, ctx.userId)).get(id) ?? id : id;
}

/** Takes over a lost online attempt's key and date (if any). enqueue() frees the slot. */
function adoptPending<T extends OutboxItem>(ctx: ShopContext, scope: string, payload: unknown, prefix: string, item: T): T {
  const slot = `${ctx.userId}:${scope}`;
  const pending = operationKey(slot, payload, prefix, item.date);
  // Its online attempt may have reached the server: in doubt from the start (attempts > 0).
  return pending.reused ? { ...item, key: pending.key, date: pending.date, attempts: Math.max(1, item.attempts), copiesUnsure: true } : item;
}

/** This very operation was sent a moment ago and never answered. */
const inDoubtNow = (ctx: ShopContext, scope: string, payload: unknown): boolean => isRetry(`${ctx.userId}:${scope}`, payload);

/** Keeps the operation on the device, then frees its slot: if it cannot be kept, a retry still has the key. */
function enqueue<T extends OutboxItem>(ctx: ShopContext, scope: string | null, item: T): T {
  const box = outboxKey(ctx.orgId, ctx.userId);
  writeOutbox(box, [...readOutbox(box), item]);
  if (scope) settleOperation(`${ctx.userId}:${scope}`);
  return item;
}

/** Puts a sale or purchase of saved items in the device queue. */
export function queueOfflineTrade(ctx: ShopContext, kind: "sales" | "purchase", lines: CartLine[], paidMinor: bigint, contactId: string | null, opts: { force?: boolean } = {}): OutboxTrade {
  contactId = realIdOf(ctx, contactId);
  const active = withCosts(ctx, kind, lines.filter((l) => l.qtyMilli > 0n)
    .map((l) => { const n = newItemOf(l.productId); return n ? { ...l, productId: null, barcode: l.barcode ?? n.barcode } : l; }));
  if (active.some((l) => !l.productId && !l.name.trim())) fail("اكتب اسم كل صنف جديد");
  if (active.some((l) => l.pack && (kind !== "purchase" || !l.productId))) fail("الشراء بالكرتونة لصنف محفوظ فقط");
  const wire = tradeWire(active.map((l) => ({ productId: l.productId ?? "", line: l })));
  // A sale the server would refuse for stock is refused now, not later when nobody is watching.
  // Stock is refused outright, like online; only the cash estimate can be passed by a second press.
  // Not when this very trade was just sent and its answer lost: it may be recorded, and this phone's
  // figures cannot tell. Refusing it here would hide a recorded sale; the server decides.
  const slot = `trade:${ctx.orgId}:${kind}`;
  const same = tradePayload(ctx, kind, contactId, wire.map(({ name: _n, barcode: _b, ...w }) => w), paidMinor).payload;
  if (!inDoubtNow(ctx, slot, same)) {
    if (kind === "sales") checkOfflineStock(ctx, wire);
    else if (!opts.force) checkOfflineCash(ctx, paidMinor);
  }
  const trade = makeOfflineTrade({
    kind, orgId: ctx.orgId, branchId: ctx.branchId, currency: ctx.currency, cashboxId: ctx.cashboxId, contactId,
    lines: wire.map((w) => ({ productId: w.product_id || null, name: w.name, qtyMilli: BigInt(w.qty_milli), unitMinor: BigInt(w.unit_minor), barcode: w.barcode, costMinor: w.cost_minor ? BigInt(w.cost_minor) : null })),
    paidMinor, totalMinor: cartTotal(active), date: todayISO(),
  });
  // Only a trade of saved items and a known person can be the copy of a lost online attempt.
  if (wire.some((w) => !w.product_id) || isLocalId(contactId)) return enqueue(ctx, null, trade);
  const { payload } = tradePayload(ctx, kind, contactId, wire.map(({ name: _n, barcode: _b, ...w }) => w), paidMinor);
  return enqueue(ctx, `trade:${ctx.orgId}:${kind}`, adoptPending(ctx, `trade:${ctx.orgId}:${kind}`, payload, kind === "sales" ? "shop-sale" : "shop-buy", trade));
}

/** Kept for existing callers: a sale of saved items. */
export function queueOfflineSale(ctx: ShopContext, lines: CartLine[], paidMinor: bigint, contactId: string | null, opts: { force?: boolean } = {}): OutboxTrade {
  return queueOfflineTrade(ctx, "sales", lines, paidMinor, contactId, opts);
}

export function queueOfflineExpense(ctx: ShopContext, amountMinor: bigint, what: string, note: string, opts: { force?: boolean } = {}) {
  const memo = expenseMemo(what, note);
  if (!opts.force && !inDoubtNow(ctx, `expense:${ctx.orgId}`, expensePayload(ctx, amountMinor, memo))) checkOfflineCash(ctx, amountMinor);
  const item = makeOfflineExpense({ orgId: ctx.orgId, branchId: ctx.branchId, currency: ctx.currency, amountMinor, memo, date: todayISO() });
  return enqueue(ctx, `expense:${ctx.orgId}`, adoptPending(ctx, `expense:${ctx.orgId}`, expensePayload(ctx, amountMinor, memo), "shop-exp", item));
}

/**
 * A debt payment kept on the device. `b.amount` must already count what is queued (see
 * applyQueued). Dollar-linked customers are not queued by the screens: their amount depends on
 * the day's rate on the server, so they need a connection.
 */
export function queueOfflinePayment(ctx: ShopContext, b: Balance, amountMinor: bigint, opts: { force?: boolean } = {}) {
  // A name already sent is paid under its real id, so a lost online attempt's key is taken over.
  b = { ...b, contactId: realIdOf(ctx, b.contactId) ?? b.contactId };
  if (!opts.force && b.side === "payable" && !inDoubtNow(ctx, `pay:${ctx.orgId}:${b.contactId}`, paymentPayload(ctx, b, amountMinor))) checkOfflineCash(ctx, amountMinor);
  const item = makeOfflinePayment({
    orgId: ctx.orgId, branchId: ctx.branchId, currency: ctx.currency, cashboxId: ctx.cashboxId,
    contactId: b.contactId, contactName: b.name, side: b.side, amountMinor,
    // b.amount already includes what is queued when it comes from offlineBalances().
    availableMinor: b.amount, date: todayISO(),
  });
  if (isLocalId(b.contactId)) return enqueue(ctx, null, item);
  return enqueue(ctx, `pay:${ctx.orgId}:${b.contactId}`, adoptPending(ctx, `pay:${ctx.orgId}:${b.contactId}`, paymentPayload(ctx, b, amountMinor), "shop-pay", item));
}

/** Id of an active item with this barcode (or name); null if none; the error when it cannot be read now. */
async function findItem(sb: SupabaseClient, orgId: string, currency: string, name: string, barcode: string | null): Promise<string | null | { error: string }> {
  try {
    let q = sb.from("v_products_safe").select("id, name, sku").eq("org_id", orgId).eq("currency", currency).eq("is_active", true);
    q = barcode ? q.eq("sku", barcode) : q.ilike("name", name.trim().replace(/[\\%_]/g, (c) => `\\${c}`));
    const { data, error } = await q.limit(5);
    if (error) return { error: error.message }; // unknown is not «new»: saving it again could replace its price
    const rows = (data ?? []) as Array<{ id: string; name: string; sku: string | null }>;
    const hit = barcode ? rows[0] : rows.find((r) => r.name.trim().toLowerCase() === name.trim().toLowerCase());
    return hit?.id ?? null;
  } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
}

/** No answer about the operation itself: it stays in the queue and is sent again. */
const notNow = (message: string) => isNetworkError(message) || isSignInLapse(message);

/** A failed send. «answered»: the server was reached (a status or an error of its own came back). */
function unsent(message: string): SendResult {
  const network = notNow(message);
  const status = /\(HTTP \d+\)/.exec(message)?.[0];
  if (!network) return { ok: false, network, message: localizeErrorText(message) };
  if (status) return { ok: false, network, answered: true, message: `الخادم لم يُكمل العملية بعد ${status}` };
  return isSignInLapse(message) ? { ok: false, network, answered: true, message: "الخادم لم يقبل دخول هذا الجهاز: اخرج ثم ادخل من جديد" } : { ok: false, network, message };
}

/**
 * Sends one queued operation with its own key and date; tells a network failure from a refusal.
 * `ids` maps names added offline to their server ids; a sent name is added to it.
 */
export async function sendOffline(sb: SupabaseClient, s: OutboxItem, ids: Map<string, string> = new Map()): Promise<SendResult> {
  try {
    let res: { data: unknown; error: { message: string } | null };
    const contact = (id: string | null): string | null | undefined => (id && isLocalId(id) ? ids.get(id) : id);
    if ((s.op === "trade" || s.op === "payment") && contact(s.contactId) === undefined) {
      return { ok: false, network: false, message: "الاسم الجديد لم يُحفظ بعد على الخادم: أعد إرسال إضافة الاسم أولاً" };
    }
    if (s.op === "contact") {
      res = await sb.rpc("create_contact", {
        p_org: s.orgId, p_name: s.name.trim(), p_kind: s.kind, p_currency: s.currency,
        p_phone: s.phone.trim() || null, p_email: null, p_credit_limit_minor: "0", p_notes: null,
        p_opening_balance_minor: "0", p_opening_side: s.kind === "customer" ? "receivable" : "payable",
        p_opening_due_date: null, p_branch: s.branchId || null, p_key: s.key,
      });
      if (!res.error && typeof res.data === "string" && res.data) { ids.set(s.localId, res.data); return { ok: true }; }
    } else if (s.op === "trade") {
      // New items are saved first by barcode or name: the same answer every time, so a resend is safe.
      const lines: Array<{ product_id: string; qty_milli: string; unit_minor: string; cost_minor?: string }> = [];
      for (const l of s.lines) {
        let pid = l.product_id;
        if (!pid) {
          // An item that exists by now (made on another device, or by an earlier send) is used as
          // it is: an old queued price must never replace its current price or cost.
          const found = await findItem(sb, s.orgId, s.currency, l.name, l.barcode ?? null);
          if (found && typeof found === "object") {
            const why = unsent(found.error);
            return why.ok || why.network ? why : { ok: false, network: true, answered: true, message: why.message };
          }
          const own = l.cost_minor ? { cost_minor: l.cost_minor } : {};
          if (found) { lines.push({ product_id: found, qty_milli: l.qty_milli, unit_minor: l.unit_minor, ...own }); continue; }
          const price = s.kind === "sales" ? l.unit_minor : "0", cost = s.kind === "purchase" ? l.unit_minor : "0";
          const r = l.barcode
            ? await sb.rpc("upsert_barcode_product", { p_org: s.orgId, p_sku: l.barcode, p_name: l.name.trim(), p_currency: s.currency, p_price_minor: price, p_cost_minor: cost, p_track_stock: s.kind === "purchase" })
            : await sb.rpc("upsert_quick_product", { p_org: s.orgId, p_name: l.name.trim(), p_currency: s.currency, p_price_minor: price, p_cost_minor: cost, p_track_stock: s.kind === "purchase" });
          if (r.error) return unsent(r.error.message);
          pid = (r.data as { id?: string } | null)?.id ?? "";
          if (!pid) return { ok: false, network: false, message: `تعذر حفظ الصنف «${l.name.trim()}»` };
        }
        lines.push({ product_id: pid, qty_milli: l.qty_milli, unit_minor: l.unit_minor, ...(l.cost_minor ? { cost_minor: l.cost_minor } : {}) });
      }
      res = await sb.rpc(...tradeCall(s.kind, lines, {
        p_org: s.orgId, p_branch: s.branchId, p_kind: s.kind, p_contact: contact(s.contactId) ?? null, p_currency: s.currency,
        p_lines: lines, p_paid_minor: s.paidMinor, p_cashbox: s.cashboxId, p_key: s.key, p_issue_date: s.date,
      }));
    } else if (s.op === "expense") {
      res = await sb.rpc("post_smart_expense", {
        p_org: s.orgId, p_branch: s.branchId, p_date: s.date, p_currency: s.currency,
        p_amount_minor: s.amountMinor, p_memo: s.memo, p_key: s.key,
      });
    } else {
      res = await sb.rpc("post_contact_payment", {
        p_contact: contact(s.contactId), p_side: s.side, p_branch: s.branchId, p_cashbox: s.cashboxId,
        p_currency: s.currency, p_amount_minor: s.amountMinor, p_date: s.date, p_key: s.key,
      });
    }
    if (res.error) return unsent(res.error.message);
    const ok = s.op === "trade" ? !!(res.data as { invoice_id?: string } | null)?.invoice_id : typeof res.data === "string" && res.data.length > 0;
    if (!ok) return { ok: false, network: false, message: "لم تُسجَّل العملية" };
    return s.op === "trade" && (res.data as { replayed?: boolean }).replayed === true ? { ok: true, replayed: true } : { ok: true };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return { ok: false, network: true, message: m };
  }
}

/* ---------- operations in doubt: sent, but the reply was lost ---------- */
// The ledger is safe either way (a resend with the same key is replayed), but until the resend is
// answered the operation is both in the server's figures and in this device's queue. So every read
// whose figures the queue is added to asks the server which of those keys it has, and takes them
// out of the queue. An operation is therefore never in the queue and in a saved copy together.

/** Fired on window when a read confirmed queued operations: figures read earlier lack them. */
export const CONFIRMED_EVENT = "sama-outbox-confirmed";

type Device = Pick<ShopContext, "orgId" | "userId">;
/** The one saved copy a read is about to write: one branch's stock, or the debts in one currency. */
type CopyOf = { stock: string } | { debts: string };

function inDoubt(ctx: Device): OutboxItem[] {
  return readOutbox(outboxKey(ctx.orgId, ctx.userId)).filter((s) => s.status === "pending" && s.attempts > 0);
}

/** The keys of these operations that the server has recorded, with the record's id. Throws without a connection. */
async function recordedKeys(sb: SupabaseClient, orgId: string, items: OutboxItem[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const ask = async (table: string, id: string, col: string, op: OutboxItem["op"]) => {
    // A payment of a dollar-linked customer is kept under key:pay (0058).
    const own = new Map(items.filter((s) => s.op === op).flatMap((s) => (op === "payment" ? [[s.key, s.key], [`${s.key}:pay`, s.key]] : [[s.key, s.key]]) as Array<[string, string]>));
    const keys = [...own.keys()];
    for (let i = 0; i < keys.length; i += 50) {
      const { data, error } = await sb.from(table).select(id === col ? col : `${id}, ${col}`).eq("org_id", orgId).in(col, keys.slice(i, i + 50));
      if (error) {
        // Not readable for this role: it stays queued until its resend is answered. Anything else
        // means the figures cannot be trusted now.
        if (error.code === "42501") return;
        throw new Error(error.message);
      }
      for (const r of (data ?? []) as unknown as Array<Record<string, unknown>>) {
        const key = own.get(String(r[col]));
        if (key) found.set(key, String(r[id]));
      }
    }
  };
  await Promise.all([
    ask("operation_requests", "idempotency_key", "idempotency_key", "trade"),
    ask("contact_transactions", "id", "idempotency_key", "payment"),
    ask("journal_entries", "id", "idempotency_key", "expense"),
    ask("contacts", "id", "creation_key", "contact"),
  ]);
  return found;
}

/** Operations that left the queue enter the copies saved on this device (`has`: a copy that already includes them). */
function moveCopies(ctx: Device, items: OutboxItem[], ids: Map<string, string>, has?: CopyOf): void {
  if (!items.length) return;
  // A name that reached the server joins the saved list under its real id, so it is found offline.
  for (const c of items) {
    if (c.op !== "contact") continue;
    const key = cacheKey(c.kind === "customer" ? "customers" : "suppliers", c.orgId, c.currency);
    const list = loadCache<ShopContact>(key);
    const id = ids.get(c.localId);
    if (id && !list.some((x) => x.id === id)) saveCache(key, [...list, { id, name: c.name, kind: c.kind, phone: c.phone || null, currency: c.currency }]);
  }
  // One that took over a lost online attempt may be in the copies already: they are read again
  // instead of being moved (stock by its caller, debts with the figures that reload after this).
  const sure = items.filter((s) => !s.copiesUnsure);
  const trades = sure.filter((s): s is OutboxTrade => s.op === "trade");
  for (const b of new Set(trades.map((t) => t.branchId))) {
    if (!(has && "stock" in has && has.stock === b)) moveStockCopy(ctx.orgId, b, trades.filter((t) => t.branchId === b));
  }
  for (const currency of new Set(sure.map((s) => s.currency))) {
    if (has && "debts" in has && has.debts === currency) continue;
    const at = { orgId: ctx.orgId, currency };
    const copy = loadBalancesCopy(at);
    if (copy) saveBalancesCopy(at, applyToDebts(at, copy, withRealIds(sure.filter((s) => s.currency === currency && s.op !== "contact"), ids)));
  }
}

/** Branches whose saved stock must be read again: a taken-over trade left the queue. */
function unsureBranches(items: OutboxItem[]): string[] {
  return [...new Set(items.filter((s) => s.op === "trade" && s.copiesUnsure).map((s) => s.branchId))];
}

function confirmQueued(sb: SupabaseClient, ctx: Device, found: Map<string, string>, has?: CopyOf): void {
  const box = outboxKey(ctx.orgId, ctx.userId);
  const now = readOutbox(box);
  const done = now.filter((s) => found.has(s.key));
  if (!done.length) return;
  const ids = readIdMap(idMapKey(ctx.orgId, ctx.userId));
  for (const s of done) if (s.op === "contact") ids.set(s.localId, found.get(s.key)!);
  if (done.some((s) => s.op === "contact")) writeIdMap(idMapKey(ctx.orgId, ctx.userId), ids);
  writeOutbox(box, now.filter((s) => !found.has(s.key)));
  staleReads();
  moveCopies(ctx, done, ids, has);
  for (const b of unsureBranches(done)) if (!(has && "stock" in has && has.stock === b)) void saveStockCopy(sb, { ...ctx, branchId: b });
  try { if (typeof window !== "undefined" && typeof Event === "function") window.dispatchEvent(new Event(CONFIRMED_EVENT)); } catch { /* optional */ }
}

/**
 * Runs a read whose figures the queue is added to, and takes out of the queue what those figures
 * already include. An operation recorded between the read and the question is not in the figures,
 * so they are read again. Throws without a connection: such figures must not be shown or saved.
 */
async function readConfirmed<T>(sb: SupabaseClient, ctx: Device, read: () => PromiseLike<T>, has?: CopyOf): Promise<T> {
  let doubt = inDoubt(ctx);
  let known = doubt.length ? await recordedKeys(sb, ctx.orgId, doubt) : new Map<string, string>();
  for (let i = 0; ; i++) {
    const epoch = readEpoch();
    const value = await read();
    // A read that answered with an error has no figures: nothing leaves the queue because of it.
    if (value && typeof value === "object" && (value as { error?: unknown }).error) return value;
    doubt = inDoubt(ctx);
    const now = doubt.length ? await recordedKeys(sb, ctx.orgId, doubt) : new Map<string, string>();
    // Something left the queue meanwhile (sent, or confirmed by another read): these figures may
    // lack it, and the queue no longer has it.
    const left = readEpoch() !== epoch;
    if (!left && [...now.keys()].every((k) => known.has(k))) { confirmQueued(sb, ctx, now, has); return value; }
    if (i >= 4) fail("network request failed", "operations are still being recorded");
    // A long queue is being sent: wait for it instead of giving up.
    if (i >= 2 && syncing) await syncing.catch(() => undefined);
    // The next try must not join a shared read that started before now.
    if (!left) staleReads();
    known = now;
  }
}

let syncing: Promise<{ sent: number; failed: number; pending: number }> | null = null;

/** Sends everything queued on this device for this user; safe to call often (one run at a time). */
async function signedInAs(sb: SupabaseClient, userId: string): Promise<boolean> {
  const auth = (sb as Partial<SupabaseClient>).auth;
  if (!auth?.getSession) return true;
  try {
    const { data } = await auth.getSession();
    return data.session?.user?.id === userId;
  } catch { return false; }
}

export function syncOutbox(sb: SupabaseClient, ctx: Pick<ShopContext, "orgId" | "userId">): Promise<{ sent: number; failed: number; pending: number }> {
  if (syncing) return syncing;
  syncing = (async () => {
    const box = outboxKey(ctx.orgId, ctx.userId);
    const idsKey = idMapKey(ctx.orgId, ctx.userId);
    const items = readOutbox(box);
    if (!items.some((s) => s.status === "pending")) return { sent: 0, failed: 0, pending: 0 };
    // Without a valid sign-in of this user the server refuses everything, and right operations would
    // be marked as refused: they wait for the sign-in instead.
    if (!(await signedInAs(sb, ctx.userId))) return { sent: 0, failed: 0, pending: items.filter((s) => s.status === "pending").length };
    const ids = readIdMap(idsKey);
    const sent: OutboxItem[] = [];
    const before = new Map(items.map((s) => [s.key, JSON.stringify(s)]));
    const r = await flushOutbox(items, async (s) => {
      // Marked before it is sent: if the reply is lost or the app is closed now, it is in doubt.
      if (s.attempts === 0) {
        writeOutbox(box, readOutbox(box).map((x) => {
          if (x.key !== s.key || JSON.stringify(x) !== before.get(s.key)) return x;
          const marked = { ...x, attempts: 1 };
          before.set(s.key, JSON.stringify(marked));
          return marked;
        }));
      }
      // A read may have confirmed names meanwhile: their ids are taken in, never overwritten.
      const merge = () => { for (const [k, v] of readIdMap(idsKey)) if (!ids.has(k)) ids.set(k, v); };
      merge();
      const res = await sendOffline(sb, s, ids);
      // Saved at once: a later operation (even after a crash) needs the real id of this name.
      if (res.ok && s.op === "contact") { merge(); writeIdMap(idsKey, ids); }
      // Recorded only now: no copy saved earlier can include it, so it is moved like any other.
      if (res.ok) sent.push(s.op === "trade" && !res.replayed ? { ...s, copiesUnsure: undefined } : s);
      return res;
    });
    // Re-read before writing: an operation queued meanwhile must not be lost, one deleted
    // meanwhile by the user must not come back, and one the user retried meanwhile keeps the retry.
    const now = readOutbox(box);
    const current = new Map(now.map((s) => [s.key, s]));
    const kept = r.left.flatMap((s) => {
      const cur = current.get(s.key);
      if (!cur) return [];
      return [JSON.stringify(cur) !== before.get(s.key) ? cur : s];
    });
    writeOutbox(box, [...kept, ...now.filter((s) => !before.has(s.key))]);
    // Together with leaving the queue, never before: a check meanwhile must not count them twice.
    // One that a read has already confirmed and taken out of the queue is in the copies by then.
    const gone = sent.filter((s) => current.has(s.key));
    if (gone.length) staleReads();
    moveCopies(ctx, gone, ids);
    // Not awaited: the queue is already empty, and the figures must not wait for this.
    for (const b of unsureBranches(gone)) void saveStockCopy(sb, { ...ctx, branchId: b });
    return { sent: r.sent, failed: r.failed, pending: r.left.filter((s) => s.status === "pending").length };
  })().finally(() => { syncing = null; });
  return syncing;
}

/** Debts from the last saved copy, corrected by what is still queued on this device. */
export function offlineBalances(ctx: Pick<ShopContext, "orgId" | "userId" | "currency">, saved: Balance[]): Balance[] {
  return applyToDebts(ctx, saved, queuedNow(ctx));
}

/** applyQueued, with a row for saved names that owed nothing until now (they are not in the debts). */
function applyToDebts(ctx: Pick<ShopContext, "orgId" | "currency">, saved: Balance[], items: OutboxItem[]): Balance[] {
  const rows = [...saved];
  for (const s of items) {
    if (s.op !== "trade" || s.status === "failed" || s.currency !== ctx.currency || !s.contactId || rows.some((b) => b.contactId === s.contactId)) continue;
    const c = loadCache<ShopContact>(cacheKey(s.kind === "sales" ? "customers" : "suppliers", ctx.orgId, ctx.currency)).find((x) => x.id === s.contactId);
    if (c) rows.push({ contactId: c.id, name: c.name, phone: c.phone ?? null, side: s.kind === "sales" ? "receivable" : "payable", amount: 0n });
  }
  return applyQueued(rows, items);
}

/**
 * Pure: applies queued credit trades and payments to balances. A name added offline (still in the
 * queue) gets its own row; other names unknown to the copy are skipped.
 */
export function applyQueued(saved: Balance[], queued: OutboxItem[]): Balance[] {
  const rows = [...saved];
  for (const s of queued) {
    if (s.op !== "contact" || s.status === "failed") continue;
    const side = s.kind === "customer" ? "receivable" : "payable";
    if (!rows.some((b) => b.contactId === s.localId && b.side === side)) rows.push({ contactId: s.localId, name: s.name, phone: s.phone || null, side, amount: 0n });
  }
  // A person can owe on both sides (customer and supplier): each side is its own row.
  for (const s of queued) {
    if (s.status === "failed" || !(s.op === "trade" || s.op === "payment") || !s.contactId) continue;
    const side = s.op === "trade" ? (s.kind === "sales" ? "receivable" : "payable") : s.side;
    if (!rows.some((b) => b.contactId === s.contactId && b.side === side)) {
      const known = rows.find((b) => b.contactId === s.contactId);
      if (known) rows.push({ ...known, side, amount: 0n });
    }
  }
  return rows
    .map((b) => ({ ...b, amount: b.amount + pendingDebtChange(queued, b.contactId, b.side) }))
    .filter((b) => b.amount > 0n);
}

export function saveBalancesCopy(ctx: Pick<ShopContext, "orgId" | "currency">, rows: Balance[]): void {
  saveCache(cacheKey("balances", ctx.orgId, ctx.currency), rows);
}

/** The saved debts, or null when this device never saved them (an empty list is a real answer). */
export function loadBalancesCopy(ctx: Pick<ShopContext, "orgId" | "currency">): Balance[] | null {
  try {
    if (typeof localStorage !== "undefined" && localStorage.getItem(cacheKey("balances", ctx.orgId, ctx.currency)) === null) return null;
  } catch { return null; }
  const out: Balance[] = [];
  for (const r of loadCache<Record<string, unknown>>(cacheKey("balances", ctx.orgId, ctx.currency))) {
    try {
      if (typeof r.contactId !== "string" || typeof r.name !== "string" || (r.side !== "receivable" && r.side !== "payable")) continue;
      out.push({ contactId: r.contactId, name: r.name, phone: typeof r.phone === "string" ? r.phone : null, side: r.side, amount: BigInt(String(r.amount)) });
    } catch { /* skip a damaged row */ }
  }
  return out;
}

export async function recordExpense(sb: SupabaseClient, ctx: ShopContext, amountMinor: bigint, what: string, note: string, wait?: AbortSignal): Promise<{ replayed: boolean }> {
  if (amountMinor <= 0n) fail("اكتب المبلغ");
  if (!ctx.branchId) fail("لا يوجد فرع للمحل");
  const memo = expenseMemo(what, note);
  const payload = expensePayload(ctx, amountMinor, memo);
  const { reused } = await keyed(sb, ctx, `expense:${ctx.orgId}`, payload, "shop-exp", (key, date) => within(sb.rpc("post_smart_expense", {
    p_org: ctx.orgId, p_branch: ctx.branchId, p_date: date, p_currency: ctx.currency,
    p_amount_minor: amountMinor.toString(), p_memo: memo, p_key: key,
  }), wait), "لم يُسجَّل المصروف");
  return { replayed: reused };
}

/** The debts as the server has them now, saved on the device; throws without a connection. */
function freshBalances(sb: SupabaseClient, ctx: ShopContext): Promise<Balance[]> {
  return sharedRead(`balances:${ctx.orgId}:${ctx.currency}`, async () => {
    const { rows } = await loadDebtsOnline(sb, ctx);
    saveBalancesCopy(ctx, rows);
    return rows;
  });
}

export async function listBalances(sb: SupabaseClient, ctx: ShopContext): Promise<Balance[]> {
  try {
    return await freshBalances(sb, ctx);
  } catch (e) {
    // No connection: the saved debts corrected by what is queued on this device.
    const saved = offlineFailure(e) ? loadBalancesCopy(ctx) : null;
    if (saved) return offlineBalances(ctx, saved).sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0));
    throw e;
  }
}

/** What is still queued on this device, with names already sent shown under their real ids. */
export function queuedNow(ctx: Pick<ShopContext, "orgId" | "userId">): OutboxItem[] {
  return withRealIds(readOutbox(outboxKey(ctx.orgId, ctx.userId)), readIdMap(idMapKey(ctx.orgId, ctx.userId)));
}

/**
 * The debts as the server has them now (throws without a connection; nothing queued is added).
 * Dollar-linked customers are at today's rate. If their list cannot be read this fails: the booked
 * value must never pass for what is owed today.
 */
export function loadDebtsOnline(sb: SupabaseClient, ctx: ShopContext): Promise<{ rows: Balance[]; linked: Map<string, LinkedDebt> }> {
  return readConfirmed(sb, ctx, () => readDebts(sb, ctx), { debts: ctx.currency });
}

async function readDebts(sb: SupabaseClient, ctx: ShopContext): Promise<{ rows: Balance[]; linked: Map<string, LinkedDebt> }> {
  const [{ data, error }, linked] = await Promise.all([
    allRows((from, to) => sb.from("v_contact_balances").select("contact_id, name, phone, account_side, currency, balance_minor")
      .eq("org_id", ctx.orgId).eq("currency", ctx.currency).not("account_side", "is", null).order("contact_id").order("account_side").range(from, to)),
    listLinkedDebts(sb, ctx),
  ]);
  if (error) fail("تعذر تحميل الديون", error.message);
  return { rows: debtRows((data ?? []) as HomeRow[], linked, ctx.currency), linked };
}

/** The debts of today, the biggest first: linked ones at today's rate. */
function debtRows(data: HomeRow[], linked: Map<string, LinkedDebt>, currency: string): Balance[] {
  const booked = data.map((r) => ({ contactId: r.contact_id, name: r.name, phone: r.phone ?? null,
    side: r.account_side as "receivable" | "payable", amount: BigInt(String(r.balance_minor ?? "0")) }));
  return debtsToday(booked, linked, currency).sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0));
}

export async function settleBalance(sb: SupabaseClient, ctx: ShopContext, b: Balance, amountMinor: bigint, wait?: AbortSignal): Promise<{ replayed: boolean }> {
  if (amountMinor <= 0n) fail("اكتب المبلغ");
  const real = await resolveContactId(sb, ctx, b.contactId, wait);
  if (real !== b.contactId) b = { ...b, contactId: real! };
  if (amountMinor > b.amount) fail("المبلغ أكبر من الدين");
  if (!ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل");
  const payload = paymentPayload(ctx, b, amountMinor);
  const { reused } = await keyed(sb, ctx, `pay:${ctx.orgId}:${b.contactId}`, payload, "shop-pay", (key, date) => within(sb.rpc("post_contact_payment", {
    p_contact: b.contactId, p_side: b.side, p_branch: ctx.branchId, p_cashbox: ctx.cashboxId,
    p_currency: ctx.currency, p_amount_minor: amountMinor.toString(), p_date: date, p_key: key,
  }), wait), "لم تُسجَّل الدفعة");
  return { replayed: reused };
}

/* ---------------- الدَّين المربوط بالدولار ---------------- */
/** Linked customers of the organization. */
export async function listLinkedDebts(sb: SupabaseClient, ctx: ShopContext): Promise<Map<string, LinkedDebt>> {
  const { data, error } = await sharedRead(`linked:${ctx.orgId}`, () => sb.rpc("list_linked_debts", { p_org: ctx.orgId }));
  if (error) fail("تعذر تحميل الديون المربوطة بالدولار", error.message);
  return parseLinkedDebts(data);
}

export async function getLinkedDebt(sb: SupabaseClient, ctx: ShopContext, contactId: string, wait?: AbortSignal): Promise<LinkedDebt | null> {
  const { data, error } = await within(sb.rpc("get_linked_debt", { p_org: ctx.orgId, p_contact: contactId }), wait);
  if (error) fail("تعذر تحميل الدَّين المربوط", error.message);
  return parseLinkedDebt(data);
}

/** Payment from a dollar-linked customer: revalued at today's rate, then received, in one call. */
export async function receiveLinkedPayment(
  sb: SupabaseClient, ctx: ShopContext, contactId: string, amountMinor: bigint, dueMinor: bigint,
): Promise<{ replayed: boolean; revaluation: bigint; dueLeft: bigint }> {
  if (amountMinor <= 0n) fail("اكتب المبلغ");
  if (amountMinor > dueMinor) fail("المبلغ أكبر من الدين بسعر اليوم");
  if (!ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل");
  // The same payload and key as a plain payment: if the customer was linked (or unlinked) after a
  // payment whose reply was lost, the retry carries the first key and the server (0088) finds it.
  const payload = paymentPayload(ctx, { contactId, side: "receivable" }, amountMinor);
  const { data, reused } = await keyed(sb, ctx, `pay:${ctx.orgId}:${contactId}`, payload, "shop-pay", (key, date) => sb.rpc("receive_linked_payment", {
    p_org: ctx.orgId, p_contact: contactId, p_branch: ctx.branchId, p_cashbox: ctx.cashboxId,
    p_amount_minor: amountMinor.toString(), p_date: date, p_key: key,
  }), "لم تُسجَّل الدفعة");
  const r = (data ?? {}) as { revaluation_minor?: string; due_left_minor?: string; replayed?: boolean };
  return { replayed: reused || r.replayed === true, revaluation: BigInt(r.revaluation_minor ?? "0"), dueLeft: BigInt(r.due_left_minor ?? "0") };
}

/** Ends a dollar link made by an earlier version; the debt stays at today's value in lira. */
export async function endDebtLink(sb: SupabaseClient, ctx: ShopContext, contactId: string): Promise<void> {
  await keyed(sb, ctx, `unlink:${ctx.orgId}:${contactId}`, { contact: contactId }, "shop-unlink", (key) => sb.rpc("set_contact_debt_link", {
    p_org: ctx.orgId, p_contact: contactId, p_currency: null, p_key: key,
  }), "لم يُلغَ ربط الدَّين");
}

export type TodayFigures = {
  salesToday: bigint; salesCount: number; cash: bigint; owedToMe: bigint; iOwe: bigint;
  lowStock: Array<{ name: string; qtyMilli: bigint }>;
  /** Operations waiting on this device that are already added to these figures (display only). */
  queued?: number;
  /** null when the role may not see profit (cashier). */
  profit: null | { revenue: bigint; cogs: bigint; expenses: bigint; net: bigint; estimated: boolean };
};

/**
 * Today's figures with the operations still waiting on this device added in (sales, cash and debts),
 * so the home screen never looks as if an offline sale was lost. For display only: never saved.
 */
export function withQueuedToday(today: TodayFigures | null, q: QueuedTotals): TodayFigures | null {
  if (!today || !q.count) return today;
  return {
    ...today,
    salesToday: today.salesToday + q.sales, salesCount: today.salesCount + q.salesCount,
    cash: today.cash + q.cash, owedToMe: today.owedToMe + q.owedToMe, iOwe: today.iOwe + q.iOwe,
    queued: q.count,
  };
}

type SummaryAccount = { code: string; type: string; currency: string; debit: string; credit: string };

export async function loadToday(sb: SupabaseClient, ctx: ShopContext): Promise<TodayFigures> {
  let debts: Balance[] | null = null;
  const figures = await readConfirmed(sb, ctx, async () => {
    debts = null;
    // While operations are in doubt the figures must be read after the question, so never a shared read.
    const home = await readShopHome(sb, ctx, todayISO(), inDoubt(ctx).length > 0)
      .catch((e: unknown) => fail("تعذر تحميل الأرقام", e instanceof Error ? e.message : String(e)));
    if (!home) return readToday(sb, ctx);
    debts = debtRows(home.balances, parseLinkedDebts(home.linked), ctx.currency);
    return todayFrom({
      sales: BigInt(home.sales_minor), count: home.sales_count, financials: home.store_financials, balances: debts,
      low: home.low_stock.map((l) => ({ name: l.name, qtyMilli: BigInt(l.qty_milli) })), accounts: home.accounts, estimated: async () => home.estimated === true,
    }, ctx.currency);
  });
  if (debts) saveBalancesCopy(ctx, debts);
  return figures;
}

/** Today's figures from what was read, whether in one request or in several. */
async function todayFrom(r: {
  sales: bigint; count: number; financials: Array<{ currency: string; cash: string }>; balances: Balance[];
  low: TodayFigures["lowStock"]; accounts: SummaryAccount[] | null; estimated: () => Promise<boolean>;
}, currency: string): Promise<TodayFigures> {
  let profit: TodayFigures["profit"] = null;
  if (r.accounts) {
    let revenue = 0n, cogs = 0n, expenses = 0n;
    for (const a of r.accounts.filter((x) => x.currency === currency)) {
      const dr = BigInt(a.debit || "0"), cr = BigInt(a.credit || "0");
      if (a.type === "revenue") revenue += cr - dr;
      else if (a.type === "expense" && a.code === "5000") cogs += dr - cr;
      else if (a.type === "expense") expenses += dr - cr;
    }
    profit = { revenue, cogs, expenses, net: revenue - cogs - expenses, estimated: await r.estimated() };
  }
  return {
    salesToday: r.sales, salesCount: r.count,
    cash: BigInt(r.financials.find((x) => x.currency === currency)?.cash ?? "0"),
    owedToMe: r.balances.filter((b) => b.side === "receivable").reduce((t, b) => t + b.amount, 0n),
    iOwe: r.balances.filter((b) => b.side === "payable").reduce((t, b) => t + b.amount, 0n),
    lowStock: r.low, profit,
  };
}

async function readToday(sb: SupabaseClient, ctx: ShopContext): Promise<TodayFigures> {
  const day = todayISO();
  const [sales, dash, balances, stock, products, summary, back] = await Promise.all([
    allRows((from, to) => sb.from("v_invoices_safe").select("id, total_minor").eq("org_id", ctx.orgId).eq("kind", "sales").eq("status", "posted")
      .eq("currency", ctx.currency).eq("issue_date", day).order("id").range(from, to)),
    sharedRead(`exec:${ctx.orgId}`, () => sb.rpc("get_executive_dashboard", { p_org: ctx.orgId, p_stagnant_days: 30 })),
    // Never the saved copy here: it has the queue added already, and the screen adds it again.
    freshBalances(sb, ctx),
    allRows((from, to) => sb.from("v_stock_on_hand").select("product_id, branch_id, qty_milli").eq("org_id", ctx.orgId).order("product_id").order("branch_id").range(from, to)),
    allRows((from, to) => sb.from("v_products_safe").select("id, name, track_stock").eq("org_id", ctx.orgId).eq("is_active", true).order("id").range(from, to)),
    sharedRead(`fin:${ctx.orgId}:${day}:${day}`, () => sb.rpc("get_financial_summary", { p_org: ctx.orgId, p_from: day, p_to: day })),
    allRows((from, to) => sb.from("sales_returns").select("total_minor::text").eq("org_id", ctx.orgId).eq("currency", ctx.currency).eq("return_date", day).order("id").range(from, to)),
  ]);
  if (sales.error) fail("تعذر تحميل مبيعات اليوم", sales.error.message);
  if (dash.error) fail("تعذر تحميل الأرقام", dash.error.message);
  const rows = (dash.data as { store_financials?: Array<{ currency: string; cash: string }> } | null)?.store_financials ?? [];
  const qty = new Map<string, bigint>();
  for (const s of stock.data ?? []) qty.set(s.product_id as string, (qty.get(s.product_id as string) ?? 0n) + BigInt(String(s.qty_milli ?? "0")));
  const tracked = (products.data ?? []).filter((p) => p.track_stock);
  const untracked = new Set((products.data ?? []).filter((p) => !p.track_stock).map((p) => p.id as string));
  const lowStock = tracked
    .map((p) => ({ name: p.name as string, qtyMilli: qty.get(p.id as string) ?? 0n }))
    .filter((p) => p.qtyMilli <= 2000n)
    .slice(0, 8);

  // Items sold without a recorded purchase cost make the profit an estimate.
  const estimated = async () => {
    const ids = (sales.data ?? []).map((r) => r.id as string);
    if (!ids.length || !untracked.size) return false;
    const { data: soldLines } = await sb.from("invoice_lines").select("product_id").in("invoice_id", ids.slice(0, 200));
    return (soldLines ?? []).some((l) => untracked.has(l.product_id as string));
  };
  return todayFrom({
    sales: (sales.data ?? []).reduce((t, r) => t + BigInt(String(r.total_minor ?? "0")), 0n)
      - (back.data ?? []).reduce((t, r) => t + BigInt(String(r.total_minor ?? "0")), 0n), count: (sales.data ?? []).length,
    financials: rows, balances, low: lowStock, estimated,
    accounts: !summary.error && summary.data ? (summary.data as { accounts?: SummaryAccount[] }).accounts ?? [] : null,
  }, ctx.currency);
}

/* ---------------- مرتجع المبيعات ---------------- */
export async function loadReturnContext(sb: SupabaseClient, invoiceId: string): Promise<ReturnContext> {
  const { data, error } = await sb.rpc("sales_return_context", { p_invoice: invoiceId });
  if (error) fail("تعذر تحميل أصناف الفاتورة للمرتجع", error.message);
  return parseReturnContext(data);
}

/**
 * Records a return of the selected quantities. The value is split between a cash refund and a
 * credit to the customer (splitRefund); the server checks the split, posts the entry, puts the
 * goods back in stock and replays the first result when retried with the same key.
 */
export async function recordSalesReturn(
  sb: SupabaseClient, ctx: ShopContext, rc: ReturnContext, selection: ReturnSelection, mode: RefundMode, reason: string,
): Promise<{ returnId: string; number: string; total: bigint; refund: bigint; credit: bigint; replayed: boolean }> {
  const preview = previewReturn(rc, selection);
  if (!preview.lines.length || preview.total <= 0n) fail("اختر الكمية المرتجعة");
  const { refund, credit } = splitRefund(preview.total, rc, mode);
  if (refund > 0n && !ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل لرد المبلغ");
  const wire = preview.lines.map((l) => ({ invoice_line_id: l.line.invoiceLineId, qty_milli: l.qtyMilli.toString() }));
  const cashbox = refund > 0n ? ctx.cashboxId : null;
  const why = reason.trim().slice(0, 300);
  const payload = { org: ctx.orgId, invoice: rc.invoiceId, lines: wire, refund, cashbox, why };
  const { data } = await keyed(sb, ctx, `return:${ctx.orgId}:${rc.invoiceId}`, payload, "shop-return", (key, date) => sb.rpc("record_sales_return", {
    p_org: ctx.orgId, p_invoice: rc.invoiceId, p_lines: wire, p_refund_minor: refund.toString(), p_cashbox: cashbox,
    p_key: key, p_date: date, p_reason: why || null,
  }), "لم يُسجَّل المرتجع");
  const r = data as { return_id?: string; number?: string; total_minor?: string; refund_minor?: string; credit_minor?: string; replayed?: boolean } | null;
  if (!r?.return_id || !r.number) fail("لم يُسجَّل المرتجع");
  return {
    returnId: r.return_id, number: r.number, total: BigInt(r.total_minor ?? preview.total.toString()),
    refund: BigInt(r.refund_minor ?? refund.toString()), credit: BigInt(r.credit_minor ?? credit.toString()), replayed: r.replayed === true,
  };
}

/* ---------------- القوائم المالية وإقفال الفترة ---------------- */
export type FinancialReportsData = {
  period: LedgerAccount[]; toDate: LedgerAccount[]; closedThrough: string | null;
  /** The period before, to compare with; null when it could not be read. */
  previous: LedgerAccount[] | null;
  /** Dollars at each day's rate; null in a dollar shop, without rates, or before 0090. */
  usd: UsdByCode | null;
  /** null when it could not be read (or before 0090): the screen says so instead of showing zeros. */
  cash: CashFlow | null;
  /** Pounds to the dollar on the last day, and on the day before the first; null when none was saved by then. */
  rates: { end: string | null; start: string | null };
};

/** Ledger totals for the period (profit and loss) and from the start up to its end (balance sheet, trial balance). */
export async function loadFinancialReports(
  sb: SupabaseClient, ctx: ShopContext, from: string, to: string, previous: { from: string; to: string },
): Promise<FinancialReportsData> {
  const summary = (f: string | null, t: string) => sb.rpc("get_financial_summary", { p_org: ctx.orgId, p_from: f, p_to: t });
  const rateOn = (day: string) => sb.rpc("get_exchange_rates", { p_org: ctx.orgId, p_base: "USD", p_date: day });
  const [p, t, o, prev, usd, cash, end, start] = await Promise.all([
    summary(from, to),
    summary(null, to),
    sb.from("organizations").select("books_closed_through").eq("id", ctx.orgId).maybeSingle(),
    summary(previous.from, previous.to),
    sb.rpc("get_profit_loss_usd", { p_org: ctx.orgId, p_currency: ctx.currency, p_from: from, p_to: to }),
    sb.rpc("get_cash_flow", { p_org: ctx.orgId, p_currency: ctx.currency, p_from: from, p_to: to }),
    rateOn(to), rateOn(dayBefore(from)),
  ]);
  if (p.error || t.error || o.error) fail("تعذر تحميل القوائم المالية", (p.error ?? t.error ?? o.error)?.message);
  return {
    period: parseLedger(p.data), toDate: parseLedger(t.data),
    closedThrough: (o.data as { books_closed_through?: string | null } | null)?.books_closed_through ?? null,
    previous: prev.error || !prev.data ? null : parseLedger(prev.data),
    usd: usd.error ? null : parseUsd(usd.data),
    cash: cash.error || !cash.data ? null : parseCashFlow(cash.data),
    rates: { end: end.error ? null : rateFor(end.data, ctx.currency), start: start.error ? null : rateFor(start.data, ctx.currency) },
  };
}

const STATEMENT_PAGE = 50;

/** One ledger account between two dates, newest first; `offset` reads the next page. */
export async function loadAccountStatement(
  sb: SupabaseClient, ctx: ShopContext, accountId: string, from: string | null, to: string, offset = 0,
): Promise<AccountStatement> {
  const { data, error } = await sb.rpc("get_account_statement", {
    p_org: ctx.orgId, p_account: accountId, p_currency: ctx.currency, p_from: from, p_to: to, p_limit: STATEMENT_PAGE, p_offset: offset,
  });
  if (error) fail("تعذر تحميل كشف الحساب", error.message);
  return parseAccountStatement(data);
}

/** Locks every entry dated on or before `through`. There is no reopening. */
export async function closeBooks(sb: SupabaseClient, ctx: ShopContext, through: string): Promise<string> {
  const { data, error } = await sb.rpc("close_books", { p_org: ctx.orgId, p_through: through });
  if (error) fail("لم تُقفَل الفترة", error.message);
  return String(data ?? through);
}

/* ---------------- مرتجع المشتريات (0081) ---------------- */
export async function loadPurchaseReturnContext(sb: SupabaseClient, invoiceId: string): Promise<ReturnContext> {
  const { data, error } = await sb.rpc("purchase_return_context", { p_invoice: invoiceId });
  if (error) fail("تعذر تحميل أصناف فاتورة الشراء للمرتجع", error.message);
  return parseReturnContext(data);
}

/**
 * Returns goods to the supplier. The value first comes off what the shop still owes on this
 * purchase (a debit note), the rest comes back in cash (splitRefund with the same rule as sales).
 */
export async function recordPurchaseReturn(
  sb: SupabaseClient, ctx: ShopContext, rc: ReturnContext, selection: ReturnSelection, mode: RefundMode, reason: string,
): Promise<{ returnId: string; number: string; total: bigint; refund: bigint; credit: bigint; replayed: boolean }> {
  const preview = previewReturn(rc, selection);
  if (!preview.lines.length || preview.total <= 0n) fail("اختر الكمية المرتجعة");
  const { refund, credit } = splitRefund(preview.total, rc, mode);
  if (refund > 0n && !ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل لاستلام المبلغ");
  const wire = preview.lines.map((l) => ({ invoice_line_id: l.line.invoiceLineId, qty_milli: l.qtyMilli.toString() }));
  const cashbox = refund > 0n ? ctx.cashboxId : null;
  const why = reason.trim().slice(0, 300);
  const payload = { org: ctx.orgId, invoice: rc.invoiceId, lines: wire, refund, cashbox, why, purchase: true };
  const { data } = await keyed(sb, ctx, `preturn:${ctx.orgId}:${rc.invoiceId}`, payload, "shop-preturn", (key, date) => sb.rpc("record_purchase_return", {
    p_org: ctx.orgId, p_invoice: rc.invoiceId, p_lines: wire, p_refund_minor: refund.toString(), p_cashbox: cashbox,
    p_key: key, p_date: date, p_reason: why || null,
  }), "لم يُسجَّل مرتجع الشراء");
  const r = data as { return_id?: string; number?: string; total_minor?: string; refund_minor?: string; debit_minor?: string; replayed?: boolean } | null;
  if (!r?.return_id || !r.number) fail("لم يُسجَّل مرتجع الشراء");
  return {
    returnId: r.return_id, number: r.number, total: BigInt(r.total_minor ?? preview.total.toString()),
    refund: BigInt(r.refund_minor ?? refund.toString()), credit: BigInt(r.debit_minor ?? credit.toString()), replayed: r.replayed === true,
  };
}

/* ---------------- إلغاء عملية من سجل العمليات ---------------- */
/**
 * Cancels an operation through the existing server workflows, never by deleting anything:
 * a sale → a full return of what is left on it (the customer's debt on the invoice is credited
 * first, the rest refunded from the cash box, goods back in stock); an expense → its journal
 * entry reversed. Retrying with the same operation reuses the same key, so nothing is doubled.
 */
export type CancelKind = "sale" | "expense" | "purchase" | "received" | "paid";

export async function cancelOperation(sb: SupabaseClient, ctx: ShopContext, kind: CancelKind, id: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) fail("لم تُلغَ العملية", "رقم العملية غير صالح");
  if (kind === "purchase") {
    // Part of it already went back to the supplier: cancelling returns what is left. If the
    // context cannot be read, cancel_purchase is tried and the server refuses it when returns exist.
    const prc = await loadPurchaseReturnContext(sb, id).catch(() => null);
    if (prc && prc.returned > 0n) {
      if (!hasReturnable(prc)) fail("لم تُلغَ العملية", "هذه الفاتورة أُرجعت كاملة من قبل");
      await recordPurchaseReturn(sb, ctx, prc, selectAll(prc), "credit_first", "إلغاء الشراء");
      return;
    }
    await keyed(sb, ctx, `cancel:${ctx.orgId}:${id}`, { id, kind }, "shop-cancel-buy", (key, date) => sb.rpc("cancel_purchase", {
      p_org: ctx.orgId, p_invoice: id, p_key: key, p_date: date,
    }), "لم تُلغَ العملية");
    return;
  }
  if (kind === "received" || kind === "paid") {
    await keyed(sb, ctx, `cancel:${ctx.orgId}:${id}`, { id, kind }, "shop-cancel-pay", (key, date) => sb.rpc("cancel_contact_payment", {
      p_org: ctx.orgId, p_transaction: id, p_key: key, p_date: date,
    }), "لم تُلغَ العملية");
    return;
  }
  if (kind === "sale") {
    const rc = await loadReturnContext(sb, id);
    if (!hasReturnable(rc)) fail("لم تُلغَ العملية", "هذه الفاتورة أُرجعت كاملة من قبل");
    await recordSalesReturn(sb, ctx, rc, selectAll(rc), "credit_first", "إلغاء الفاتورة");
    return;
  }
  await keyed(sb, ctx, `cancel:${ctx.orgId}:${id}`, { id }, "shop-cancel", (key) => sb.rpc("reverse_journal_entry", {
    p_entry: id, p_key: key, p_memo: "إلغاء مصروف", p_date: null,
  }), "لم تُلغَ العملية");
}

/* ---------------- الصندوق: صندوق اليوم والصندوق العام ---------------- */
/** The cash book; its latest page is kept on the device and shown offline (offline: true). */
export async function loadCashBook(sb: SupabaseClient, ctx: ShopContext, before: string | null = null): Promise<CashBook & { offline?: boolean }> {
  const call = () => sb.rpc("get_cash_book", { p_org: ctx.orgId, p_currency: ctx.currency, p_before: before, p_days: 30, p_today: todayISO() });
  const { data, error, saved } = before ? { ...(await call()), saved: false } : await withCopy(readCopyKey("cash-book", ctx.orgId, ctx.currency), () => readConfirmed(sb, ctx, call));
  if (error) fail("تعذر تحميل الصندوق", error.message);
  return { ...parseCashBook(data), offline: saved };
}

/** Date of the newest dollar rate saved for the shop currency: null if none, undefined if unknown (offline). */
export async function loadRateDate(sb: SupabaseClient, ctx: ShopContext): Promise<string | null | undefined> {
  let res: { data: unknown; error: unknown };
  try { res = await sb.rpc("get_exchange_rates", { p_org: ctx.orgId, p_base: "USD", p_date: todayISO() }); } catch { return undefined; }
  const { data, error } = res;
  if (error || !Array.isArray(data)) return undefined;
  const row = (data as Array<{ quote?: unknown; rate_date?: unknown }>).find((r) => r.quote === ctx.currency);
  return typeof row?.rate_date === "string" ? row.rate_date.slice(0, 10) : null;
}

/* ---------------- إغلاق الصندوق ---------------- */
export async function loadCashShift(sb: SupabaseClient, ctx: ShopContext): Promise<CashShift> {
  if (!ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل");
  const { data, error } = await sb.rpc("get_cash_shift", { p_org: ctx.orgId, p_cashbox: ctx.cashboxId });
  if (error) fail("تعذر تحميل ملخص الوردية", error.message);
  return parseCashShift(data);
}

/**
 * Records what is physically in the drawer. The server compares it with the ledger, posts any
 * shortage or overage, and replays the first result when retried with the same key.
 */
export async function recordCashCount(
  sb: SupabaseClient, ctx: ShopContext, countedMinor: bigint, note: string,
  /** The difference is the owner's own money (put in or taken out), not a sales over/short. */
  owner = false,
  /** What the screen said should be in the drawer when he counted. */
  seen?: bigint,
): Promise<{ expected: bigint; counted: bigint; difference: bigint; replayed: boolean }> {
  if (!ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل");
  if (countedMinor < 0n) fail("المبلغ المعدود لا يكون سالباً");
  const why = note.trim().slice(0, 300);
  const payload = { org: ctx.orgId, cashbox: ctx.cashboxId, counted: countedMinor, why, owner };
  // Cash of operations still on this phone is in the drawer but not in the books: it would be booked now as an
  // overage, and once more when they are sent. Refused ones too, until they are corrected or deleted.
  if (readOutbox(outboxKey(ctx.orgId, ctx.userId)).some((o) => o.currency === ctx.currency && cashEffect(o) !== 0n))
    fail("لم يُسجَّل إغلاق الصندوق", "على هذا الهاتف عمليات نقدية لم تُرسل بعد. انتظر إرسالها أو صحّح المرفوضة منها، ثم أغلق الصندوق");
  // Money that moved since the drawer was counted (a sale on another phone) is not a shortage.
  if (seen !== undefined && !isRetry(`${ctx.userId}:till:${ctx.orgId}:${ctx.cashboxId}`, payload) && (await loadCashShift(sb, ctx)).expected !== seen)
    fail("لم يُسجَّل إغلاق الصندوق", "تغيّر رصيد الصندوق منذ فتحت هذه الشاشة. أغلقها وافتحها من جديد ثم أعد العد");
  const { data } = await keyed(sb, ctx, `till:${ctx.orgId}:${ctx.cashboxId}`, payload, "shop-till", (key) => sb.rpc("record_cash_count", {
    p_org: ctx.orgId, p_cashbox: ctx.cashboxId, p_counted_minor: countedMinor.toString(), p_key: key, p_note: why || null,
    ...(owner ? { p_owner: true } : {}),
  }), "لم يُسجَّل إغلاق الصندوق");
  const r = data as { expected_minor?: string; counted_minor?: string; difference_minor?: string; replayed?: boolean } | null;
  if (!r?.expected_minor || r.counted_minor === undefined || r.difference_minor === undefined) fail("لم يُسجَّل إغلاق الصندوق");
  return { expected: BigInt(r.expected_minor), counted: BigInt(r.counted_minor), difference: BigInt(r.difference_minor), replayed: r.replayed === true };
}

export type RecentItem = { id: string; number: string; kind: "sales" | "purchase"; createdAt: string; total: bigint; paid: bigint; party: string | null };

export async function loadRecent(sb: SupabaseClient, ctx: ShopContext, limit = 8): Promise<RecentItem[]> {
  const { data, error } = await sb.from("v_invoices_safe").select("id, number, kind, created_at, total_minor, paid_minor, contact_id, party_name")
    .eq("org_id", ctx.orgId).eq("status", "posted").eq("currency", ctx.currency).order("created_at", { ascending: false }).limit(limit);
  if (error) fail("تعذر تحميل آخر العمليات", error.message);
  const ids = [...new Set((data ?? []).map((r) => r.contact_id as string | null).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: cs } = await sb.from("v_contacts_safe").select("id, name").in("id", ids);
    for (const c of cs ?? []) names.set(c.id as string, c.name as string);
  }
  return (data ?? []).map((r) => ({
    id: r.id as string, number: r.number as string, kind: r.kind as "sales" | "purchase", createdAt: r.created_at as string,
    total: BigInt(String(r.total_minor ?? "0")), paid: BigInt(String(r.paid_minor ?? "0")),
    party: (r.contact_id ? names.get(r.contact_id as string) : null) ?? (r.party_name as string | null) ?? null,
  }));
}

export async function loadReceipt(sb: SupabaseClient, ctx: ShopContext, invoiceId: string): Promise<Receipt> {
  const [{ data: inv, error: e1 }, { data: lines, error: e2 }] = await Promise.all([
    sb.from("v_invoices_safe").select("id, number, kind, created_at, contact_id, party_name, currency, total_minor, paid_minor")
      .eq("id", invoiceId).eq("org_id", ctx.orgId).maybeSingle(),
    sb.from("invoice_lines").select("id, qty_milli::text, unit_minor::text, discount_bp, tax_bp, products(name)")
      .eq("invoice_id", invoiceId).eq("org_id", ctx.orgId).order("id"),
  ]);
  if (e1 || !inv) fail("تعذر تحميل الفاتورة", e1?.message);
  if (e2) fail("تعذر تحميل أصناف الفاتورة", e2.message);
  let partyName = (inv.party_name as string | null) ?? null;
  let partyPhone: string | null = null;
  if (inv.contact_id) {
    const { data: c } = await sb.from("v_contacts_safe").select("name, phone").eq("id", inv.contact_id).maybeSingle();
    if (c) { partyName = c.name as string; partyPhone = (c.phone as string | null) ?? null; }
  }
  return {
    id: inv.id as string, number: inv.number as string, kind: inv.kind as "sales" | "purchase", createdAt: inv.created_at as string,
    partyName, partyPhone, currency: inv.currency as string,
    lines: (lines ?? []).map((l) => {
      const prod = (Array.isArray(l.products) ? l.products[0] : l.products) as { name?: string } | null;
      return { name: prod?.name ?? "صنف", qtyMilli: BigInt(String(l.qty_milli)), unitMinor: BigInt(String(l.unit_minor)), discountBp: Number(l.discount_bp ?? 0), taxBp: Number(l.tax_bp ?? 0) };
    }),
    total: BigInt(String(inv.total_minor ?? "0")), paid: BigInt(String(inv.paid_minor ?? "0")),
  };
}

/* ---------------- الاشتراك والموظفون وأكواد التفعيل ---------------- */
export type SubscriptionState = { kind: "unlimited" | "trial" | "active" | "expired"; daysLeft: number | null; until: Date | null };

/** «For ever» is stored as a far date (0097: a package of 1200 months), so any end from 2099 on means it. */
export const isLifetime = (end: Date | string) => new Date(end).getUTCFullYear() >= 2099;

export function subscriptionState(planCode: string, periodEnd: string | null, now = new Date()): SubscriptionState {
  if (!periodEnd) return { kind: "unlimited", daysLeft: null, until: null };
  const until = new Date(periodEnd);
  if (isLifetime(until)) return { kind: "unlimited", daysLeft: null, until: null };
  const ms = until.getTime() - now.getTime();
  if (ms <= 0) return { kind: "expired", daysLeft: 0, until };
  return { kind: planCode === "free" ? "trial" : "active", daysLeft: Math.ceil(ms / 86_400_000), until };
}

export const PLAN_NAMES: Record<string, string> = { free: "التجربة المجانية", shop: "باقة المحل", mall: "باقة الشركة" };
export const ROLE_NAMES: Record<string, string> = { owner: "صاحب المحل", admin: "مدير", accountant: "محاسب", cashier: "كاشير", viewer: "مشاهد" };

export async function redeemCode(sb: SupabaseClient, ctx: ShopContext, code: string): Promise<string> {
  const clean = code.replace(/[\s-]/g, "").toUpperCase();
  if (clean.length < 6) fail("اكتب كود التفعيل كاملاً");
  const { data, error } = await sb.rpc("redeem_activation_code", { p_org: ctx.orgId, p_code: clean });
  if (error) fail("لم يُفعَّل الكود", error.message);
  if (!data) fail("الكود غير صحيح أو مستخدم من قبل");
  return data as string;
}

export type StaffMember = { userId: string; email: string; role: string; isMe: boolean; /** Set for an account this shop created (0087). */ name?: string };
export type StaffRole = "cashier" | "accountant" | "admin";

export async function listStaff(sb: SupabaseClient, ctx: ShopContext): Promise<StaffMember[]> {
  const { data, error } = await sb.rpc("list_members", { p_org: ctx.orgId });
  if (error) fail("تعذر تحميل الموظفين", error.message);
  // Names of the accounts the shop made; an older database has no such table and the list still shows.
  const made = await sb.from("staff_accounts").select("user_id, display_name").eq("org_id", ctx.orgId);
  const names = new Map(((made.error ? [] : made.data ?? []) as Array<{ user_id: string; display_name: string }>).map((r) => [r.user_id, r.display_name]));
  return ((data ?? []) as Array<{ user_id: string; email: string; role: string; is_me: boolean }>)
    .map((r) => ({ userId: r.user_id, email: r.email, role: r.role, isMe: r.is_me, name: names.get(r.user_id) }));
}

/** Calls the staff-accounts server function; its refusal comes back as a readable error. */
async function staffCall(sb: SupabaseClient, body: Record<string, unknown>, lead: string): Promise<void> {
  const { error } = await sb.functions.invoke("staff-accounts", { body });
  if (!error) return;
  const res = (error as { context?: unknown }).context;
  let message = error.message;
  if (res instanceof Response) {
    const said = await res.json().catch(() => null) as { error?: unknown } | null;
    if (typeof said?.error === "string") message = said.error;
    else if (res.status === 404) message = "staff accounts are not available yet";
  }
  fail(lead, message);
}

export async function createStaffAccount(sb: SupabaseClient, ctx: ShopContext, p: { login: string; name: string; password: string; role: StaffRole }): Promise<void> {
  await staffCall(sb, { action: "create", org_id: ctx.orgId, login: p.login.trim().toLowerCase(), name: p.name.trim(), password: p.password, role: p.role }, "لم يُنشأ حساب الموظف");
}

/** A new password for an account the shop made; the phone signed in with the old one is signed out. */
export async function resetStaffPassword(sb: SupabaseClient, ctx: ShopContext, userId: string, password: string): Promise<void> {
  await staffCall(sb, { action: "reset", org_id: ctx.orgId, user_id: userId, password }, "لم تتغيّر كلمة المرور");
}

export async function addStaff(sb: SupabaseClient, ctx: ShopContext, email: string, role: StaffRole): Promise<void> {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) fail("اكتب بريد الموظف كاملاً");
  const { error } = await sb.rpc("add_member_by_email", { p_org: ctx.orgId, p_email: email.trim(), p_role: role });
  if (error) fail("لم يُضَف الموظف", error.message);
}

export async function removeStaff(sb: SupabaseClient, ctx: ShopContext, userId: string): Promise<void> {
  const { error } = await sb.rpc("remove_member", { p_org: ctx.orgId, p_user: userId });
  if (error) fail("لم يُحذف الموظف", error.message);
}

/** «A1B2-C3D4-E5F6-A7B8»: easier to read aloud and type. */
export function formatCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, "$1-");
}


/* ---------------- المخزون ---------------- */
export const UNITS: Array<{ id: string; name: string }> = [
  { id: "unit", name: "قطعة" }, { id: "kg", name: "كغ" }, { id: "l", name: "لتر" },
  { id: "m", name: "متر" }, { id: "box", name: "علبة" }, { id: "carton", name: "كرتونة" },
];
export function unitName(id: string | null | undefined): string {
  return UNITS.find((u) => u.id === id)?.name ?? (id && id !== "unit" ? id : "قطعة");
}

/**
 * valueMinor: the stock's carrying value from the purchases actually recorded (what the
 * FIFO layers left on the shelf cost, 0089; the dashboard's formula), null on a database without 0061, where the card cost is the estimate.
 */
export type StockItem = ShopProduct & {
  qtyMilli: bigint; valueMinor: bigint | null;
  /** The branch's own rows only (legacy rows without a branch are a separate bucket on the
   *  server, see 0011): the base of the average cost used for a count surplus. */
  ownQtyMilli: bigint; ownValueMinor: bigint | null;
};

type StockRow = { product_id: string; branch_id: string | null; qty_milli: string | null; value_minor?: string | null };

type StockSum = { qty: bigint; value: bigint | null; ownQty: bigint; ownValue: bigint | null };

/**
 * Sums per product: qty/value = the shop's branch plus unassigned legacy rows (what the screen
 * shows, as before); ownQty/ownValue = the branch's rows only.
 */
export function stockByProduct(rows: StockRow[], branchId: string): Map<string, StockSum> {
  const out = new Map<string, StockSum>();
  const add = (a: bigint | null, b: bigint | null) => (a === null || b === null ? null : a + b);
  for (const r of rows) {
    if (branchId && r.branch_id && r.branch_id !== branchId) continue;
    const cur = out.get(r.product_id) ?? { qty: 0n, value: 0n, ownQty: 0n, ownValue: 0n };
    const q = BigInt(String(r.qty_milli ?? "0"));
    const v = r.value_minor === undefined || r.value_minor === null ? null : BigInt(r.value_minor);
    const own = !branchId || r.branch_id === branchId;
    out.set(r.product_id, {
      qty: cur.qty + q, value: add(cur.value, v),
      ownQty: own ? cur.ownQty + q : cur.ownQty, ownValue: own ? add(cur.ownValue, v) : cur.ownValue,
    });
  }
  return out;
}

/** Average cost of one unit in the branch itself (half away from zero); null when unknown or not positive. */
export function averageCost(item: Pick<StockItem, "ownQtyMilli" | "ownValueMinor">): bigint | null {
  if (item.ownValueMinor === null || item.ownQtyMilli <= 0n || item.ownValueMinor <= 0n) return null;
  return roundDiv(item.ownValueMinor * 1000n, item.ownQtyMilli);
}

/** Products of the shop currency with the quantity on hand (and its value) in the shop's branch. */
export async function listInventory(sb: SupabaseClient, ctx: ShopContext): Promise<StockItem[]> {
  const [products, valued] = await Promise.all([
    listProducts(sb, ctx),
    allRows<StockRow>((from, to) => sb.from("v_stock_value_by_branch").select("product_id, qty_milli, branch_id, value_minor").eq("org_id", ctx.orgId)
      .order("product_id").order("branch_id").range(from, to)),
  ]);
  let rows = valued.data;
  if (valued.error) {
    if (isNetworkError(valued.error.message)) fail("تعذر تحميل الكميات", valued.error.message);
    // A database without 0061: quantities only, valued at the card cost as before.
    const stock = await allRows<StockRow>((from, to) => sb.from("v_stock_on_hand").select("product_id, qty_milli, branch_id").eq("org_id", ctx.orgId)
      .order("product_id").order("branch_id").range(from, to));
    if (stock.error) fail("تعذر تحميل الكميات", stock.error.message);
    rows = (stock.data ?? []).map((r) => ({ ...r, value_minor: null }));
  }
  const by = stockByProduct(rows ?? [], ctx.branchId);
  return products.map((p) => {
    const s = by.get(p.id);
    const none = valued.error ? null : 0n;
    return { ...p, qtyMilli: s?.qty ?? 0n, valueMinor: s ? s.value : none, ownQtyMilli: s?.ownQty ?? 0n, ownValueMinor: s ? s.ownValue : none };
  });
}

/** When each item last sold and was last restocked (0085), for the «راكد» alert. Null when the server
 *  cannot tell (older database or offline): then no item is called stagnant. */
export async function listSalesActivity(sb: SupabaseClient, ctx: ShopContext): Promise<Map<string, { lastSoldAt: number | null; lastInAt: number | null }> | null> {
  try {
    const { data, error } = await allRows((from, to) => sb.rpc("get_product_sales_activity", { p_org: ctx.orgId }).order("product_id").range(from, to));
    if (error || !Array.isArray(data)) return null;
    const at = (v: unknown) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
    const m = new Map<string, { lastSoldAt: number | null; lastInAt: number | null }>();
    for (const r of data as Array<{ product_id: string; last_sold_at: unknown; last_in_at: unknown }>) {
      m.set(r.product_id, { lastSoldAt: at(r.last_sold_at), lastInAt: at(r.last_in_at) });
    }
    return m;
  } catch { return null; }
}

export function categoriesOf(items: Array<{ category: string | null }>): string[] {
  return [...new Set(items.map((i) => i.category?.trim()).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b, "ar"));
}

export type ProductInput = {
  id: string | null; name: string; sku: string; category: string; unit: string;
  priceMinor: bigint; costMinor: bigint; trackStock: boolean; minQtyMilli: bigint | null;
  /** The price was not touched: the server keeps the one it has (0103). */
  keepPrice?: boolean;
  /** Whether the price moves with the exchange rate; undefined leaves it to the server, where it does by itself (0102). */
  followsRate?: boolean;
  /** Pieces per carton: a number sets it, null clears it, undefined leaves it. */
  packSize?: number | null;
};

export async function saveProduct(sb: SupabaseClient, ctx: ShopContext, p: ProductInput, onSaved?: (id: string) => void): Promise<string> {
  if (!p.name.trim()) fail("اكتب اسم الصنف");
  const args = {
    p_org: ctx.orgId, p_id: p.id, p_name: p.name.trim(), p_sku: p.sku.trim() || null, p_category: p.category.trim() || null,
    p_unit: p.unit, p_currency: ctx.currency, p_price_minor: p.id && p.keepPrice ? null : p.priceMinor.toString(), p_cost_minor: p.costMinor.toString(),
    p_track_stock: p.trackStock, p_min_qty_milli: p.minQtyMilli === null ? null : p.minQtyMilli.toString(),
  };
  // A new item carries a key: saved again after a lost reply it is the same item, not a second one.
  const { data } = p.id
    ? await sb.rpc("save_product", args).then((r) => (r.error ? fail("لم يُحفظ الصنف", r.error.message) : r))
    : await keyed(sb, ctx, `item:${ctx.orgId}`, args, "shop-item", (key) => sb.rpc("save_product", { ...args, p_key: key }), "لم يُحفظ الصنف");
  if (typeof data !== "string") fail("لم يُحفظ الصنف");
  onSaved?.(data);
  if (p.followsRate !== undefined) {
    const r = await sb.rpc("set_price_follows_rate", { p_org: ctx.orgId, p_product: data, p_on: p.followsRate });
    if (r.error) fail("حُفظ الصنف لكن لم يُحفظ ربط سعره بسعر الصرف", r.error.message);
  }
  if (p.packSize !== undefined) {
    const r = await sb.rpc("set_product_pack", { p_org: ctx.orgId, p_product: data, p_pack: p.packSize === null ? null : String(p.packSize) });
    if (r.error) fail("حُفظ الصنف لكن لم يُحفظ عدد القطع في الكرتونة", r.error.message);
  }
  return data;
}

/** Rounding step of lira prices derived from dollar prices (minor units of the shop currency). */
export async function getListPriceStep(sb: SupabaseClient, ctx: ShopContext): Promise<bigint> {
  const { data, error } = await sb.rpc("get_list_price_step", { p_org: ctx.orgId });
  if (error || typeof data !== "string" || !/^[1-9]\d*$/.test(data)) return 1n;
  return BigInt(data);
}

export async function setListPriceStep(sb: SupabaseClient, ctx: ShopContext, stepMinor: bigint): Promise<number> {
  const { data, error } = await sb.rpc("set_list_price_step", { p_org: ctx.orgId, p_step_minor: stepMinor.toString() });
  if (error) fail("لم يُحفظ التقريب", error.message);
  return Number((data as { repriced?: number } | null)?.repriced ?? 0);
}

/** One tap: every price follows the exchange rate from now on; no price changes at that moment. */
export async function followRateForAll(sb: SupabaseClient, ctx: ShopContext): Promise<number> {
  const { data, error } = await sb.rpc("follow_rate_for_all", { p_org: ctx.orgId });
  if (error) fail("لم يُحفظ ربط الأسعار بسعر الصرف", error.message);
  return Number((data as { items?: number } | null)?.items ?? 0);
}

/** Stock that was already on the shelf: added at its buying price, without counting as profit. */
export async function recordOpeningStock(sb: SupabaseClient, ctx: ShopContext, productId: string, qtyMilli: bigint, unitCostMinor: bigint): Promise<void> {
  if (qtyMilli <= 0n) return;
  const payload = { branch: ctx.branchId, product: productId, qty: qtyMilli, cost: unitCostMinor };
  await keyed(sb, ctx, `opening-stock:${ctx.orgId}:${productId}`, payload, "shop-open-stock", (key, date) => sb.rpc("record_opening_stock", {
    p_org: ctx.orgId, p_branch: ctx.branchId, p_product: productId, p_qty_milli: qtyMilli.toString(),
    p_unit_cost_minor: unitCostMinor.toString(), p_date: date, p_key: key,
  }), "لم تُسجَّل الكمية");
}

/** A stock count: the difference from what the app expected is recorded (shortage or surplus). */
export async function recordStockCount(sb: SupabaseClient, ctx: ShopContext, item: StockItem, countedMilli: bigint, unitCostMinor: bigint): Promise<void> {
  const delta = countedMilli - item.qtyMilli;
  if (delta === 0n) return;
  if (countedMilli < 0n) fail("الكمية لا تكون سالبة");
  // Sales still waiting on this phone are not in the server's quantity: they would be taken off twice.
  if (readOutbox(outboxKey(ctx.orgId, ctx.userId)).some((o) => o.op === "trade" && o.lines.some((l) => l.product_id === item.id)))
    fail("لم يُسجَّل الجرد", "على هذا الهاتف عمليات لهذا الصنف لم تُرسل بعد. انتظر إرسالها ثم أعد العد");
  if (delta > 0n && unitCostMinor <= 0n) fail("اكتب سعر الشراء أولاً حتى تُحسب قيمة الزيادة");
  // The difference is right only against the quantity the server has now: something sold or received
  // since the list was read would be counted twice. A retry of a count whose reply was lost goes on.
  const scope = `count:${ctx.orgId}:${item.id}`;
  const payload = { branch: ctx.branchId, product: item.id, seen: item.qtyMilli, delta, cost: delta > 0n ? unitCostMinor : null };
  if (!isRetry(`${ctx.userId}:${scope}`, payload)) {
    const live = await sb.from("v_stock_on_hand").select("product_id, qty_milli, branch_id").eq("org_id", ctx.orgId).eq("product_id", item.id);
    if (live.error) fail("لم يُسجَّل الجرد", live.error.message);
    const now = stockByProduct((live.data ?? []) as StockRow[], ctx.branchId).get(item.id)?.qty ?? 0n;
    if (now !== item.qtyMilli) fail("لم يُسجَّل الجرد", "تغيّرت كمية هذا الصنف منذ فتحت القائمة. حدّث المخزون ثم أعد العد");
  }
  await keyed(sb, ctx, scope, payload, "shop-count", (key, date) => sb.rpc("record_inventory_adjustment", {
    p_org: ctx.orgId, p_branch: ctx.branchId, p_product: item.id, p_delta_qty_milli: delta.toString(),
    p_unit_cost_minor: delta > 0n ? unitCostMinor.toString() : null,
    p_reason: delta > 0n ? "جرد: زيادة" : "جرد: نقص", p_date: date, p_key: key,
  }), "لم يُسجَّل الجرد");
}
