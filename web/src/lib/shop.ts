// Data layer for the simple shop interface. The shop owner never sees accounts or journal entries:
// every action below calls an existing, tested database function that writes the accounting itself.
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeInvoice, roundDiv } from "./invoice.ts";
import type { Receipt } from "./share.ts";
import { convertMinor, parseRate } from "./fx.ts";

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
  /** Shop exchange rate: 1 unit of `base` (USD) = `rate` units of the shop currency. null when the shop sells in USD. */
  fx: { base: string; baseDecimals: number; rate: string | null; at: string | null } | null;
  planCode: string;
  /** null = no end date. */
  periodEnd: string | null;
  isPlatformOwner: boolean;
};

export type ShopProduct = {
  id: string; sku: string; name: string; price_minor: string; cost_minor: string; track_stock: boolean; currency: string;
  category: string | null; unit: string; min_qty_milli: string | null;
  ref_currency: string | null; ref_price_minor: string | null; ref_cost_minor: string | null;
};
export type ShopContact = { id: string; name: string; kind: "customer" | "supplier" | "both"; phone: string | null; currency: string };
export type CartLine = { productId: string | null; name: string; qtyMilli: bigint; unitMinor: bigint; barcode?: string | null; refUnitMinor?: bigint | null };
export type Balance = { contactId: string; name: string; phone: string | null; side: "receivable" | "payable"; amount: bigint };

export function todayISO(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function newKey(prefix: string): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${rand}`;
}

export function cartTotal(lines: CartLine[]): bigint {
  const valid = lines.filter((l) => l.qtyMilli > 0n);
  if (!valid.length) return 0n;
  return computeInvoice(valid.map((l) => ({ qtyMilli: l.qtyMilli, unitMinor: l.unitMinor }))).total;
}

function fail(prefix: string, message?: string): never {
  throw new Error(message ? `${prefix}: ${message}` : prefix);
}

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
/**
 * Reads every row, page by page. The API returns at most 1000 rows per request, so a shop with
 * 1500 items or 2000 customers would silently lose rows without this. `page` must use a stable order.
 */
export async function allRows<T>(page: (from: number, to: number) => Page<T>, what: string, size = 1000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 200_000; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) fail(what, error.message);
    out.push(...(data ?? []));
    if (!data || data.length < size) return out;
  }
  fail(what, "too many rows");
}

/** Loads the signed-in user's first organization with its branch, cashbox and currency. */
export async function loadContext(sb: SupabaseClient): Promise<ShopContext | null> {
  const { data: u } = await sb.auth.getUser();
  const user = u.user;
  if (!user) return null;
  const { data: m, error } = await sb.from("memberships").select("org_id, role, organizations(name, base_currency, default_currency)")
    .eq("user_id", user.id).limit(1).maybeSingle();
  if (error) fail("تعذر تحميل بيانات المحل", error.message);
  if (!m) return { userId: user.id, email: user.email ?? "", orgId: "", orgName: "", role: "", currency: "", decimals: 2, branchId: "", cashboxId: null, fx: null, planCode: "", periodEnd: null, isPlatformOwner: false };
  const org = (Array.isArray(m.organizations) ? m.organizations[0] : m.organizations) as { name: string; base_currency: string; default_currency: string | null } | null;
  const currency = org?.default_currency || org?.base_currency || "USD";
  const [{ data: cur }, { data: branches }, { data: boxes }, { data: sub }, { data: owner }] = await Promise.all([
    sb.from("currencies").select("decimals").eq("code", currency).maybeSingle(),
    sb.from("branches").select("id, name").eq("org_id", m.org_id).order("name"),
    sb.from("cashboxes").select("id, branch_id, currency").eq("org_id", m.org_id).eq("currency", currency),
    sb.from("subscriptions").select("plan_code, period_end").eq("org_id", m.org_id).maybeSingle(),
    sb.rpc("is_platform_owner"),
  ]);
  const branchId = branches?.[0]?.id ?? "";
  const box = boxes?.find((b) => b.branch_id === branchId) ?? boxes?.find((b) => b.branch_id === null) ?? null;
  let cashboxId: string | null = box?.id ?? null;
  if (!cashboxId && branchId && ["owner", "admin", "accountant", "cashier"].includes(String(m.role))) {
    // A shop whose till is in another currency gets a till in the currency it sells in.
    const { data: made } = await sb.rpc("ensure_cashbox", { p_org: m.org_id, p_branch: branchId, p_currency: currency });
    if (typeof made === "string") cashboxId = made;
  }
  let fx: ShopContext["fx"] = null;
  if (currency !== "USD") {
    const [{ data: usd }, { data: rate }] = await Promise.all([
      sb.from("currencies").select("decimals").eq("code", "USD").maybeSingle(),
      sb.rpc("get_exchange_rate", { p_org: m.org_id, p_base: "USD", p_quote: currency }),
    ]);
    const r = rate as { rate?: string; effective_at?: string } | null;
    fx = { base: "USD", baseDecimals: (usd?.decimals as number | undefined) ?? 2, rate: r?.rate ?? null, at: r?.effective_at ?? null };
  }
  return {
    userId: user.id, email: user.email ?? "", orgId: m.org_id, orgName: org?.name ?? "", role: String(m.role),
    currency, decimals: cur?.decimals ?? 2, branchId, cashboxId, fx,
    planCode: (sub?.plan_code as string | undefined) ?? "free", periodEnd: (sub?.period_end as string | null | undefined) ?? null,
    isPlatformOwner: owner === true,
  };
}

export async function createShop(sb: SupabaseClient, name: string, currency: string): Promise<void> {
  const { error } = await sb.rpc("create_organization", { p_name: name.trim(), p_base_currency: currency });
  if (error) fail("تعذر إنشاء المحل", error.message);
}

export async function listProducts(sb: SupabaseClient, ctx: ShopContext): Promise<ShopProduct[]> {
  return allRows<ShopProduct>((from, to) => sb.from("v_products_safe")
    .select("id, sku, name, price_minor, cost_minor, track_stock, currency, category, unit, min_qty_milli, ref_currency, ref_price_minor, ref_cost_minor")
    .eq("org_id", ctx.orgId).eq("currency", ctx.currency).eq("is_active", true).order("name").order("id").range(from, to), "تعذر تحميل الأصناف");
}

/** Dollar-priced items: the selling (or buying) price in the shop currency at the shop rate. */
export function refUnitOf(p: ShopProduct, kind: "sales" | "purchase"): bigint | null {
  const v = kind === "sales" ? p.ref_price_minor : p.ref_cost_minor;
  if (!p.ref_currency || v === null || BigInt(v) <= 0n) return null;
  return BigInt(v);
}

export function toShop(ctx: ShopContext, refMinor: bigint): bigint | null {
  if (!ctx.fx?.rate) return null;
  return convertMinor(refMinor, ctx.fx.baseDecimals, ctx.decimals, ctx.fx.rate);
}

export function toBase(ctx: ShopContext, shopMinor: bigint): bigint | null {
  if (!ctx.fx?.rate) return null;
  // Display only (≈): shop currency back to dollars, rounded half away from zero.
  const { mant, scale } = parseRate(ctx.fx.rate);
  let n = shopMinor * 10n ** BigInt(scale);
  let d = mant;
  const diff = ctx.fx.baseDecimals - ctx.decimals;
  if (diff >= 0) n *= 10n ** BigInt(diff); else d *= 10n ** BigInt(-diff);
  return roundDiv(n, d);
}

export { curShort } from "./share.ts";

/** The shop rate as it is now in the database (another device may have changed it). */
export async function loadRate(sb: SupabaseClient, ctx: ShopContext): Promise<ShopContext["fx"]> {
  if (!ctx.fx) return null;
  const { data, error } = await sb.rpc("get_exchange_rate", { p_org: ctx.orgId, p_base: ctx.fx.base, p_quote: ctx.currency });
  if (error) fail("تعذر قراءة سعر الصرف", error.message);
  const r = data as { rate?: string; effective_at?: string } | null;
  return { ...ctx.fx, rate: r?.rate ?? null, at: r?.effective_at ?? null };
}

export async function listContacts(sb: SupabaseClient, ctx: ShopContext, kind: "customer" | "supplier"): Promise<ShopContact[]> {
  return allRows<ShopContact>((from, to) => sb.from("v_contacts_safe").select("id, name, kind, phone, currency")
    .eq("org_id", ctx.orgId).eq("currency", ctx.currency).eq("is_active", true).in("kind", [kind, "both"])
    .order("name").order("id").range(from, to), "تعذر تحميل الأسماء");
}

export async function addContact(sb: SupabaseClient, ctx: ShopContext, name: string, kind: "customer" | "supplier", phone: string): Promise<string> {
  const { data, error } = await sb.rpc("create_contact", {
    p_org: ctx.orgId, p_name: name.trim(), p_kind: kind, p_currency: ctx.currency,
    p_phone: phone.trim() || null, p_email: null, p_credit_limit_minor: "0", p_notes: null,
    p_opening_balance_minor: "0", p_opening_side: kind === "customer" ? "receivable" : "payable",
    p_opening_due_date: null, p_branch: ctx.branchId || null, p_key: newKey("shop-contact"),
  });
  if (error || typeof data !== "string") fail("تعذر حفظ الاسم", error?.message);
  return data;
}

/**
 * Records a sale or a purchase: unknown item names become products, then the invoice is
 * inserted and posted in one go. paidMinor = total means cash; less than total puts the rest
 * on the customer/supplier.
 */
export async function recordTrade(
  sb: SupabaseClient, ctx: ShopContext, kind: "sales" | "purchase",
  lines: CartLine[], paidMinor: bigint, contactId: string | null,
): Promise<{ invoiceId: string; number: string }> {
  const active = lines.filter((l) => l.qtyMilli > 0n && (l.productId || l.name.trim()));
  if (!active.length) fail("أضف صنفاً واحداً على الأقل");
  if (active.some((l) => l.unitMinor <= 0n)) fail(kind === "sales" ? "اكتب سعر البيع لكل صنف" : "اكتب سعر الشراء لكل صنف");
  const total = cartTotal(active);
  if (total <= 0n) fail("الإجمالي صفر");
  if (paidMinor < 0n || paidMinor > total) fail("المبلغ المدفوع يجب أن يكون بين صفر والإجمالي");
  if (paidMinor < total && !contactId) fail(kind === "sales" ? "اختر الزبون الذي عليه الباقي" : "اختر المورد الذي له الباقي");
  if (paidMinor > 0n && !ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل");
  if (!ctx.branchId) fail("لا يوجد فرع للمحل");

  const resolved: Array<{ productId: string; line: CartLine }> = [];
  if (active.some((l) => !l.productId && !l.name.trim())) fail("اكتب اسم كل صنف جديد");
  for (const l of active) {
    if (l.productId) { resolved.push({ productId: l.productId, line: l }); continue; }
    if (l.barcode) {
      // A new item scanned by barcode keeps the barcode as its code, so the next scan finds it.
      const { data, error } = await sb.rpc("upsert_barcode_product", {
        p_org: ctx.orgId, p_sku: l.barcode, p_name: l.name.trim(), p_currency: ctx.currency,
        p_price_minor: kind === "sales" ? l.unitMinor.toString() : "0",
        p_cost_minor: kind === "purchase" ? l.unitMinor.toString() : "0",
        p_track_stock: kind === "purchase",
      });
      const id = (data as { id?: string } | null)?.id;
      if (error || !id) fail(`تعذر حفظ الصنف «${l.name.trim()}»`, error?.message);
      resolved.push({ productId: id, line: l });
      continue;
    }
    const { data, error } = await sb.rpc("upsert_quick_product", {
      p_org: ctx.orgId, p_name: l.name.trim(), p_currency: ctx.currency,
      p_price_minor: kind === "sales" ? l.unitMinor.toString() : "0",
      p_cost_minor: kind === "purchase" ? l.unitMinor.toString() : "0",
      p_track_stock: kind === "purchase",
    });
    const id = (data as { id?: string } | null)?.id;
    if (error || !id) fail(`تعذر حفظ الصنف «${l.name.trim()}»`, error?.message);
    resolved.push({ productId: id, line: l });
  }

  const converted = active.some((l) => l.refUnitMinor !== undefined && l.refUnitMinor !== null);
  if (converted && !ctx.fx?.rate) fail("حدّد سعر الصرف أولاً");
  if (converted) {
    for (const l of active) {
      if (l.refUnitMinor === undefined || l.refUnitMinor === null) continue;
      if (toShop(ctx, l.refUnitMinor) !== l.unitMinor) fail("تغيّر سعر الصرف أثناء العملية. أعد فتح الفاتورة.");
    }
  }
  const number = `${kind === "sales" ? "S" : "P"}-${Date.now().toString().slice(-8)}`;
  const { data: inv, error: e1 } = await sb.from("invoices").insert({
    org_id: ctx.orgId, branch_id: ctx.branchId, kind, number, contact_id: contactId, currency: ctx.currency,
    issue_date: todayISO(), status: "draft", total_minor: total.toString(), paid_minor: paidMinor.toString(), created_by: ctx.userId,
    ...(converted ? { fx_base: ctx.fx!.base, fx_rate: ctx.fx!.rate } : {}),
  }).select("id").single();
  if (e1 || !inv) fail("تعذر حفظ العملية", e1?.message);
  const { error: e2 } = await sb.from("invoice_lines").insert(resolved.map(({ productId, line }) => ({
    invoice_id: inv.id, org_id: ctx.orgId, product_id: productId, qty_milli: line.qtyMilli.toString(),
    unit_minor: line.unitMinor.toString(), discount_bp: 0, tax_bp: 0,
    ...(line.refUnitMinor !== undefined && line.refUnitMinor !== null ? { ref_unit_minor: line.refUnitMinor.toString() } : {}),
  })));
  if (e2) fail("تعذر حفظ الأصناف", e2.message);

  const cashbox = paidMinor > 0n ? ctx.cashboxId : null;
  const { error: e3 } = kind === "sales"
    ? await sb.rpc("post_sales_invoice_pro", {
        p_invoice: inv.id, p_paid_minor: paidMinor.toString(), p_contact_id: contactId, p_due_date: null,
        p_key: newKey("shop-sale"), p_cashbox_id: cashbox,
      })
    : await sb.rpc("post_purchase_invoice", {
        p_invoice: inv.id, p_key: newKey("shop-buy"), p_paid_minor: paidMinor.toString(),
        p_contact_id: contactId, p_due_date: null, p_cashbox_id: cashbox,
      });
  // A failed posting leaves only an unposted draft: no money, stock or balance has moved.
  if (e3) fail("لم تُسجَّل العملية", e3.message);
  if (kind === "purchase" && converted && ["owner", "admin", "accountant"].includes(ctx.role)) {
    // Items bought in dollars remember their latest dollar cost for future pricing.
    for (const { productId, line } of resolved) {
      if (line.refUnitMinor === undefined || line.refUnitMinor === null) continue;
      await sb.rpc("update_product_ref_cost", { p_org: ctx.orgId, p_product: productId, p_ref_currency: ctx.fx!.base, p_ref_cost_minor: line.refUnitMinor.toString() });
    }
  }
  return { invoiceId: inv.id as string, number };
}

export async function recordExpense(sb: SupabaseClient, ctx: ShopContext, amountMinor: bigint, what: string, note: string): Promise<void> {
  if (amountMinor <= 0n) fail("اكتب المبلغ");
  if (!ctx.branchId) fail("لا يوجد فرع للمحل");
  const memo = note.trim() ? `${what} — ${note.trim()}` : what;
  const { error } = await sb.rpc("post_smart_expense", {
    p_org: ctx.orgId, p_branch: ctx.branchId, p_date: todayISO(), p_currency: ctx.currency,
    p_amount_minor: amountMinor.toString(), p_memo: memo, p_key: newKey("shop-exp"),
  });
  if (error) fail("لم يُسجَّل المصروف", error.message);
}

export async function listBalances(sb: SupabaseClient, ctx: ShopContext): Promise<Balance[]> {
  type Row = { contact_id: string; name: string; phone: string | null; account_side: string; balance_minor: string | null };
  const data = await allRows<Row>((from, to) => sb.from("v_contact_balances").select("contact_id, name, phone, account_side, currency, balance_minor")
    .eq("org_id", ctx.orgId).eq("currency", ctx.currency).not("account_side", "is", null)
    .order("contact_id").order("account_side").range(from, to), "تعذر تحميل الديون");
  return data
    .map((r) => ({ contactId: r.contact_id as string, name: r.name as string, phone: (r.phone as string | null) ?? null,
      side: r.account_side as "receivable" | "payable", amount: BigInt(String(r.balance_minor ?? "0")) }))
    .filter((b) => b.amount > 0n)
    .sort((a, b) => (a.amount > b.amount ? -1 : a.amount < b.amount ? 1 : 0));
}

export async function settleBalance(sb: SupabaseClient, ctx: ShopContext, b: Balance, amountMinor: bigint): Promise<void> {
  if (amountMinor <= 0n) fail("اكتب المبلغ");
  if (amountMinor > b.amount) fail("المبلغ أكبر من الدين");
  if (!ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل");
  const { error } = await sb.rpc("post_contact_payment", {
    p_contact: b.contactId, p_side: b.side, p_branch: ctx.branchId, p_cashbox: ctx.cashboxId,
    p_currency: ctx.currency, p_amount_minor: amountMinor.toString(), p_date: todayISO(), p_key: newKey("shop-pay"),
  });
  if (error) fail("لم تُسجَّل الدفعة", error.message);
}

/** One kind of till movement for the day; amounts in minor units of the shop currency. */
export type TillGroup = { kind: TillKind; in: bigint; out: bigint; count: number };
export type TillKind = "sales" | "collections" | "purchases" | "supplier_payments" | "expenses" | "count" | "opening" | "reversal" | "other";
export type TillMove = { kind: TillKind; amount: bigint; at: string; ref: string | null };
/** The daily till, read from the ledger: opening + movements = closing. */
export type DailyCash = {
  date: string; tills: number; opening: bigint; closing: bigint;
  groups: TillGroup[]; moves: TillMove[]; moveCount: number;
  sales: { count: number; total: bigint; unpaid: bigint };
  purchases: { count: number; total: bigint; unpaid: bigint };
};

type RawTrade = { count: number; total: string; unpaid: string };
type RawDailyCash = {
  date: string; tills: number; opening: string; closing: string; movement_count: number;
  groups: Array<{ kind: TillKind; in: string; out: string; count: number }>;
  movements: Array<{ kind: TillKind; amount: string; at: string; ref: string | null }>;
  sales: RawTrade; purchases: RawTrade;
};

export async function loadDailyCash(sb: SupabaseClient, ctx: ShopContext, day = todayISO()): Promise<DailyCash> {
  const { data, error } = await sb.rpc("get_daily_cash", { p_org: ctx.orgId, p_currency: ctx.currency, p_date: day });
  if (error || !data) fail("تعذر تحميل الصندوق", error?.message);
  const r = data as RawDailyCash;
  const trade = (t: RawTrade) => ({ count: Number(t?.count ?? 0), total: BigInt(t?.total ?? "0"), unpaid: BigInt(t?.unpaid ?? "0") });
  const cash: DailyCash = {
    date: r.date, tills: Number(r.tills ?? 0), opening: BigInt(r.opening), closing: BigInt(r.closing),
    groups: (r.groups ?? []).map((g) => ({ kind: g.kind, in: BigInt(g.in), out: BigInt(g.out), count: Number(g.count) })),
    moves: (r.movements ?? []).map((m) => ({ kind: m.kind, amount: BigInt(m.amount), at: m.at, ref: m.ref })),
    moveCount: Number(r.movement_count ?? 0),
    sales: trade(r.sales), purchases: trade(r.purchases),
  };
  // The books must agree with themselves; a mismatch is shown, never hidden.
  const net = cash.groups.reduce((t, g) => t + g.in - g.out, 0n);
  if (cash.opening + net !== cash.closing) fail("حساب الصندوق غير متطابق. لا تسجّل عمليات جديدة وتواصل مع الدعم.");
  return cash;
}

export type CashCount = { book: bigint; counted: bigint; diff: bigint; kind: "match" | "opening" | "overage" | "shortage" };

/**
 * Records a count of the drawer. The server reads the till balance itself and posts only the
 * difference: cash that was there before the app (opening), or a shortage/overage.
 */
export async function recordCashCount(sb: SupabaseClient, ctx: ShopContext, countedMinor: bigint, opening: boolean): Promise<CashCount> {
  if (!ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل");
  if (countedMinor < 0n) fail("اكتب المبلغ الموجود في الدرج");
  const { data, error } = await sb.rpc("record_cash_count", {
    p_org: ctx.orgId, p_cashbox: ctx.cashboxId, p_counted_minor: countedMinor.toString(), p_opening: opening,
    p_date: todayISO(), p_key: newKey("shop-count"),
  });
  if (error || !data) fail("لم يُسجَّل العدّ", error?.message);
  const r = data as { book: string; counted: string; diff: string; kind: CashCount["kind"] };
  return { book: BigInt(r.book), counted: BigInt(r.counted), diff: BigInt(r.diff), kind: r.kind };
}

export type TodayFigures = {
  till: DailyCash; owedToMe: bigint; iOwe: bigint;
  lowStock: Array<{ name: string; qtyMilli: bigint }>;
  /** null when the role may not see profit (cashier). */
  profit: null | { revenue: bigint; cogs: bigint; expenses: bigint; net: bigint; estimated: boolean };
};

type SummaryAccount = { code: string; type: string; currency: string; debit: string; credit: string };

export async function loadToday(sb: SupabaseClient, ctx: ShopContext): Promise<TodayFigures> {
  const day = todayISO();
  const seesProfit = ["owner", "admin", "accountant", "viewer"].includes(ctx.role);
  const [till, balances, stock, products, summary, sales] = await Promise.all([
    loadDailyCash(sb, ctx, day),
    listBalances(sb, ctx),
    stockRows(sb, ctx),
    listProducts(sb, ctx),
    seesProfit ? sb.rpc("get_financial_summary", { p_org: ctx.orgId, p_from: day, p_to: day }) : Promise.resolve({ data: null, error: null }),
    sb.from("v_invoices_safe").select("id").eq("org_id", ctx.orgId).eq("kind", "sales").eq("status", "posted")
      .eq("currency", ctx.currency).eq("issue_date", day).limit(200),
  ]);
  const qty = new Map<string, bigint>();
  for (const r of stock) {
    if (ctx.branchId && r.branch_id && r.branch_id !== ctx.branchId) continue;
    qty.set(r.product_id, (qty.get(r.product_id) ?? 0n) + BigInt(String(r.qty_milli ?? "0")));
  }
  const tracked = products.filter((p) => p.track_stock);
  const untracked = new Set(products.filter((p) => !p.track_stock).map((p) => p.id));
  // Low stock: the owner's own warning level, or 2 units when none is set.
  const lowStock = tracked
    .map((p) => ({ name: p.name, qtyMilli: qty.get(p.id) ?? 0n, min: p.min_qty_milli === null ? 2000n : BigInt(p.min_qty_milli) }))
    .filter((p) => p.qtyMilli <= p.min)
    .sort((a, b) => (a.qtyMilli < b.qtyMilli ? -1 : a.qtyMilli > b.qtyMilli ? 1 : 0))
    .slice(0, 8)
    .map(({ name, qtyMilli }) => ({ name, qtyMilli }));

  let profit: TodayFigures["profit"] = null;
  if (!summary.error && summary.data) {
    const accounts = ((summary.data as { accounts?: SummaryAccount[] }).accounts ?? []).filter((a) => a.currency === ctx.currency);
    let revenue = 0n, cogs = 0n, expenses = 0n;
    for (const a of accounts) {
      const dr = BigInt(a.debit || "0"), cr = BigInt(a.credit || "0");
      if (a.type === "revenue") revenue += cr - dr;
      else if (a.type === "expense" && a.code === "5000") cogs += dr - cr;
      else if (a.type === "expense") expenses += dr - cr;
    }
    // Items sold without a recorded purchase cost make the profit an estimate.
    const ids = (sales.data ?? []).map((r) => r.id as string);
    let estimated = false;
    if (ids.length && untracked.size) {
      const { data: soldLines } = await sb.from("invoice_lines").select("product_id").in("invoice_id", ids);
      estimated = (soldLines ?? []).some((l) => untracked.has(l.product_id as string));
    }
    profit = { revenue, cogs, expenses, net: revenue - cogs - expenses, estimated };
  }

  return {
    till,
    owedToMe: balances.filter((b) => b.side === "receivable").reduce((t, b) => t + b.amount, 0n),
    iOwe: balances.filter((b) => b.side === "payable").reduce((t, b) => t + b.amount, 0n),
    lowStock,
    profit,
  };
}

/* ---------------- كشف حساب ---------------- */
export type StatementLine = {
  id: string; kind: string; amount: bigint; balanceAfter: bigint; at: string;
  /** Invoice behind the line, when there is one. */
  invoiceId: string | null; invoiceNumber: string | null;
};

export async function loadStatement(sb: SupabaseClient, ctx: ShopContext, b: Balance): Promise<StatementLine[]> {
  const { data, error } = await sb.rpc("get_contact_statement", {
    p_org: ctx.orgId, p_contact: b.contactId, p_side: b.side, p_currency: ctx.currency,
  });
  if (error) fail("تعذر تحميل كشف الحساب", error.message);
  const rows = (data ?? []) as Array<{ id: string; kind: string; amount_minor: string; balance_after_minor: string; created_at: string; note: string | null }>;
  const invoiceIds = [...new Set(rows.map((r) => /^invoice #([0-9a-f-]{36})$/.exec(r.note ?? "")?.[1]).filter((x): x is string => !!x))];
  const numbers = new Map<string, string>();
  for (let i = 0; i < invoiceIds.length; i += 100) {
    const { data: inv } = await sb.from("v_invoices_safe").select("id, number").in("id", invoiceIds.slice(i, i + 100));
    for (const v of inv ?? []) numbers.set(v.id as string, v.number as string);
  }
  return rows.map((r) => {
    const invoiceId = /^invoice #([0-9a-f-]{36})$/.exec(r.note ?? "")?.[1] ?? null;
    return {
      id: r.id, kind: r.kind, amount: BigInt(r.amount_minor), balanceAfter: BigInt(r.balance_after_minor), at: r.created_at,
      invoiceId, invoiceNumber: invoiceId ? numbers.get(invoiceId) ?? null : null,
    };
  });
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
    sb.from("v_invoices_safe").select("id, number, kind, created_at, contact_id, party_name, currency, total_minor, paid_minor, fx_base, fx_rate")
      .eq("id", invoiceId).eq("org_id", ctx.orgId).maybeSingle(),
    sb.from("invoice_lines").select("id, qty_milli::text, unit_minor::text, ref_unit_minor::text, discount_bp, tax_bp, products(name)")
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
      return {
        name: prod?.name ?? "صنف", qtyMilli: BigInt(String(l.qty_milli)), unitMinor: BigInt(String(l.unit_minor)),
        discountBp: Number(l.discount_bp ?? 0), taxBp: Number(l.tax_bp ?? 0),
        refUnitMinor: l.ref_unit_minor === null || l.ref_unit_minor === undefined ? null : BigInt(String(l.ref_unit_minor)),
      };
    }),
    fx: inv.fx_rate ? { base: inv.fx_base as string, rate: String(inv.fx_rate) } : null,
    total: BigInt(String(inv.total_minor ?? "0")), paid: BigInt(String(inv.paid_minor ?? "0")),
  };
}

/* ---------------- الاشتراك والموظفون وأكواد التفعيل ---------------- */
export type SubscriptionState = { kind: "unlimited" | "trial" | "active" | "expired"; daysLeft: number | null; until: Date | null };

export function subscriptionState(planCode: string, periodEnd: string | null, now = new Date()): SubscriptionState {
  if (!periodEnd) return { kind: "unlimited", daysLeft: null, until: null };
  const until = new Date(periodEnd);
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

export type StaffMember = { userId: string; email: string; role: string; isMe: boolean };

export async function listStaff(sb: SupabaseClient, ctx: ShopContext): Promise<StaffMember[]> {
  const { data, error } = await sb.rpc("list_members", { p_org: ctx.orgId });
  if (error) fail("تعذر تحميل الموظفين", error.message);
  return ((data ?? []) as Array<{ user_id: string; email: string; role: string; is_me: boolean }>)
    .map((r) => ({ userId: r.user_id, email: r.email, role: r.role, isMe: r.is_me }));
}

export async function addStaff(sb: SupabaseClient, ctx: ShopContext, email: string, role: "cashier" | "accountant" | "admin"): Promise<void> {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) fail("اكتب بريد الموظف كاملاً");
  const { error } = await sb.rpc("add_member_by_email", { p_org: ctx.orgId, p_email: email.trim(), p_role: role });
  if (error) fail("لم يُضَف الموظف", error.message);
}

export async function removeStaff(sb: SupabaseClient, ctx: ShopContext, userId: string): Promise<void> {
  const { error } = await sb.rpc("remove_member", { p_org: ctx.orgId, p_user: userId });
  if (error) fail("لم يُحذف الموظف", error.message);
}

/** Platform owner only: issues activation codes to hand to agents. */
export async function issueCodes(sb: SupabaseClient, plan: "shop" | "mall", months: number, count: number): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const { data, error } = await sb.rpc("owner_issue_code", { p_plan: plan, p_months: months });
    if (error || typeof data !== "string") fail("تعذر إصدار الكود", error?.message);
    out.push(data);
  }
  return out;
}

/** «A1B2-C3D4-E5F6-A7B8»: easier to read aloud and type. */
export function formatCode(code: string): string {
  return code.replace(/(.{4})(?=.)/g, "$1-");
}

/** Records the cash already in the till when the shop starts using the app (cash against opening balances). */
export async function recordOpeningCash(sb: SupabaseClient, ctx: ShopContext, amountMinor: bigint): Promise<void> {
  if (amountMinor <= 0n) return;
  if (!ctx.cashboxId) fail("لا يوجد صندوق بعملة المحل");
  const [{ data: box }, { data: opening }] = await Promise.all([
    sb.from("cashboxes").select("account_id").eq("id", ctx.cashboxId).maybeSingle(),
    sb.from("accounts").select("id").eq("org_id", ctx.orgId).eq("code", "3000").maybeSingle(),
  ]);
  if (!box?.account_id || !opening?.id) fail("حسابات المحل غير مكتملة");
  const { error } = await sb.rpc("post_journal_entry_safe", {
    p_org: ctx.orgId, p_branch: ctx.branchId, p_date: todayISO(), p_memo: "رصيد الصندوق عند البدء", p_key: newKey("shop-opening"),
    p_lines: [
      { account_id: box.account_id, currency: ctx.currency, debit: amountMinor.toString(), credit: "0" },
      { account_id: opening.id, currency: ctx.currency, debit: "0", credit: amountMinor.toString() },
    ],
  });
  if (error) fail("لم يُسجَّل رصيد الصندوق", error.message);
}

/* ---------------- المخزون ---------------- */
export const UNITS: Array<{ id: string; name: string }> = [
  { id: "unit", name: "قطعة" }, { id: "kg", name: "كغ" }, { id: "l", name: "لتر" },
  { id: "m", name: "متر" }, { id: "box", name: "علبة" }, { id: "carton", name: "كرتونة" },
];
export function unitName(id: string | null | undefined): string {
  return UNITS.find((u) => u.id === id)?.name ?? (id && id !== "unit" ? id : "قطعة");
}

export type StockItem = ShopProduct & { qtyMilli: bigint };

type StockRow = { product_id: string; qty_milli: string | number | null; branch_id: string | null };
function stockRows(sb: SupabaseClient, ctx: ShopContext): Promise<StockRow[]> {
  return allRows<StockRow>((from, to) => sb.from("v_stock_on_hand").select("product_id, qty_milli, branch_id")
    .eq("org_id", ctx.orgId).order("product_id").order("branch_id").range(from, to), "تعذر تحميل الكميات");
}

/** Products of the shop currency with the quantity on hand in the shop's branch. */
export async function listInventory(sb: SupabaseClient, ctx: ShopContext): Promise<StockItem[]> {
  const [products, stock] = await Promise.all([
    listProducts(sb, ctx),
    stockRows(sb, ctx),
  ]);
  const qty = new Map<string, bigint>();
  for (const r of stock) {
    if (ctx.branchId && r.branch_id && r.branch_id !== ctx.branchId) continue;
    qty.set(r.product_id as string, (qty.get(r.product_id as string) ?? 0n) + BigInt(String(r.qty_milli ?? "0")));
  }
  return products.map((p) => ({ ...p, qtyMilli: qty.get(p.id) ?? 0n }));
}

export function categoriesOf(items: Array<{ category: string | null }>): string[] {
  return [...new Set(items.map((i) => i.category?.trim()).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b, "ar"));
}

export type ProductInput = {
  id: string | null; name: string; sku: string; category: string; unit: string;
  priceMinor: bigint; costMinor: bigint; trackStock: boolean; minQtyMilli: bigint | null;
  /** Dollar price/cost when the item is priced in dollars. */
  ref: { currency: string; priceMinor: bigint; costMinor: bigint } | null;
};

export async function saveProduct(sb: SupabaseClient, ctx: ShopContext, p: ProductInput): Promise<string> {
  if (!p.name.trim()) fail("اكتب اسم الصنف");
  const { data, error } = await sb.rpc("save_product", {
    p_org: ctx.orgId, p_id: p.id, p_name: p.name.trim(), p_sku: p.sku.trim() || null, p_category: p.category.trim() || null,
    p_unit: p.unit, p_currency: ctx.currency, p_price_minor: p.priceMinor.toString(), p_cost_minor: p.costMinor.toString(),
    p_track_stock: p.trackStock, p_min_qty_milli: p.minQtyMilli === null ? null : p.minQtyMilli.toString(),
    p_ref_currency: p.ref?.currency ?? null, p_ref_price_minor: p.ref ? p.ref.priceMinor.toString() : null,
    p_ref_cost_minor: p.ref ? p.ref.costMinor.toString() : null,
  });
  if (error || typeof data !== "string") fail("لم يُحفظ الصنف", error?.message);
  return data;
}

/** Stock that was already on the shelf: added at its buying price, without counting as profit. */
export async function recordOpeningStock(sb: SupabaseClient, ctx: ShopContext, productId: string, qtyMilli: bigint, unitCostMinor: bigint): Promise<void> {
  if (qtyMilli <= 0n) return;
  const { error } = await sb.rpc("record_opening_stock", {
    p_org: ctx.orgId, p_branch: ctx.branchId, p_product: productId, p_qty_milli: qtyMilli.toString(),
    p_unit_cost_minor: unitCostMinor.toString(), p_date: todayISO(), p_key: newKey("shop-open-stock"),
  });
  if (error) fail("لم تُسجَّل الكمية", error.message);
}

/** A stock count: the difference from what the app expected is recorded (shortage or surplus). */
export async function recordStockCount(sb: SupabaseClient, ctx: ShopContext, item: StockItem, countedMilli: bigint, unitCostMinor: bigint): Promise<void> {
  const delta = countedMilli - item.qtyMilli;
  if (delta === 0n) return;
  if (countedMilli < 0n) fail("الكمية لا تكون سالبة");
  if (delta > 0n && unitCostMinor <= 0n) fail("اكتب سعر الشراء أولاً حتى تُحسب قيمة الزيادة");
  const { error } = await sb.rpc("record_inventory_adjustment", {
    p_org: ctx.orgId, p_branch: ctx.branchId, p_product: item.id, p_delta_qty_milli: delta.toString(),
    p_unit_cost_minor: delta > 0n ? unitCostMinor.toString() : null,
    p_reason: delta > 0n ? "جرد: زيادة" : "جرد: نقص", p_date: todayISO(), p_key: newKey("shop-count"),
  });
  if (error) fail("لم يُسجَّل الجرد", error.message);
}

export async function setExchangeRate(sb: SupabaseClient, ctx: ShopContext, rate: string): Promise<{ rate: string; effective_at: string }> {
  const clean = rate.replace(/[,\s]/g, "");
  const { data, error } = await sb.rpc("set_exchange_rate", { p_org: ctx.orgId, p_base: ctx.fx?.base ?? "USD", p_quote: ctx.currency, p_rate: clean });
  if (error || !data) fail("لم يُحفظ سعر الصرف", error?.message);
  return data as { rate: string; effective_at: string };
}

export async function listRates(sb: SupabaseClient, ctx: ShopContext, limit = 6): Promise<Array<{ rate: string; at: string }>> {
  const { data, error } = await sb.from("exchange_rates").select("rate::text, effective_at")
    .eq("org_id", ctx.orgId).eq("base_currency", ctx.fx?.base ?? "USD").eq("quote_currency", ctx.currency)
    .order("effective_at", { ascending: false }).limit(limit);
  if (error) fail("تعذر تحميل أسعار الصرف", error.message);
  return (data ?? []).map((r) => ({ rate: String(r.rate), at: r.effective_at as string }));
}

export async function renameShop(sb: SupabaseClient, ctx: ShopContext, name: string): Promise<void> {
  const { error } = await sb.rpc("rename_organization", { p_org: ctx.orgId, p_name: name.trim() });
  if (error) fail("لم يتغير الاسم", error.message);
}
