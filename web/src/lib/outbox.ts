// العمل دون إنترنت (offline). A sale, purchase, expense or debt payment made without a
// connection is kept on the device with its own permanent idempotency key and its business date,
// then sent through the same atomic server call used online (record_shop_trade,
// post_smart_expense, post_contact_payment). Resending is always safe: the server replays a key
// it has seen and refuses the same key with different data.
// A new customer/supplier or a new item can be made offline too: the customer is queued as its own
// operation (create_contact with its own key) and gets a local id ("local-…") that later operations
// use until the server answers with the real id; a new item travels inside its trade and is saved by
// name or barcode (upsert, same result every time) just before the trade is sent.

type Common = {
  key: string;
  orgId: string;
  branchId: string;
  currency: string;
  /** Local business date (YYYY-MM-DD) recorded on the server. */
  date: string;
  createdAt: number;
  status: "pending" | "failed";
  error?: string;
  attempts: number;
  /** Took over a lost online attempt: a copy saved since then may already include it. */
  copiesUnsure?: true;
  /** Tries in a row that reached the server without a decision. */
  undecided?: number;
};

export type OutboxTrade = Common & {
  op: "trade";
  kind: "sales" | "purchase";
  contactId: string | null;
  cashboxId: string | null;
  /** product_id is "" for a new item: it is saved by `barcode` (when set) or by `name` before sending. */
  lines: Array<{ product_id: string; qty_milli: string; unit_minor: string; name: string; barcode?: string | null; cost_minor?: string }>;
  paidMinor: string;
  totalMinor: string;
};

export type OutboxExpense = Common & { op: "expense"; amountMinor: string; memo: string };

export type OutboxPayment = Common & {
  op: "payment";
  contactId: string;
  contactName: string;
  side: "receivable" | "payable";
  cashboxId: string;
  amountMinor: string;
};

/** A customer or supplier added without a connection; `localId` stands for it until it is sent. */
export type OutboxContact = Common & {
  op: "contact";
  localId: string;
  name: string;
  kind: "customer" | "supplier";
  phone: string;
};

export type OutboxItem = OutboxTrade | OutboxExpense | OutboxPayment | OutboxContact;

const LOCAL_PREFIX = "local-";
export const isLocalId = (id: string | null | undefined): boolean => !!id && id.startsWith(LOCAL_PREFIX);

export type KV = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };

const PREFIX = "sama-outbox:";
export const outboxKey = (orgId: string, userId: string) => `${PREFIX}${orgId}:${userId}`;

function store(): KV | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

const DIGITS = /^(0|[1-9][0-9]{0,18})$/;
const POSITIVE = /^[1-9][0-9]{0,18}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Brings one stored entry to the current shape, or drops it when it cannot be sent as is.
 * Queues written before purchases/expenses/payments existed hold sales without `op`/`kind`.
 */
export function normalizeItem(raw: unknown): OutboxItem | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  if (typeof s.key !== "string" || !s.key || typeof s.orgId !== "string" || typeof s.branchId !== "string"
    || typeof s.currency !== "string" || typeof s.date !== "string" || !DATE.test(s.date)) return null;
  const common: Common = {
    key: s.key, orgId: s.orgId, branchId: s.branchId, currency: s.currency, date: s.date,
    createdAt: typeof s.createdAt === "number" ? s.createdAt : 0,
    status: s.status === "failed" ? "failed" : "pending",
    error: typeof s.error === "string" ? s.error : undefined,
    attempts: typeof s.attempts === "number" ? s.attempts : 0,
    ...(typeof s.undecided === "number" ? { undecided: s.undecided } : {}),
    ...(s.copiesUnsure === true ? { copiesUnsure: true as const } : {}),
  };
  const op = s.op ?? "trade";
  if (op === "trade") {
    if (!Array.isArray(s.lines) || !s.lines.length || typeof s.paidMinor !== "string" || !DIGITS.test(s.paidMinor)
      || typeof s.totalMinor !== "string" || !DIGITS.test(s.totalMinor)) return null;
    const lines = (s.lines as Array<Record<string, unknown>>).filter((l) => l && typeof l.product_id === "string"
      && (l.product_id || (typeof l.name === "string" && l.name.trim()))
      && typeof l.qty_milli === "string" && POSITIVE.test(l.qty_milli) && typeof l.unit_minor === "string" && DIGITS.test(l.unit_minor));
    if (lines.length !== s.lines.length) return null;
    return {
      ...common, op: "trade", kind: s.kind === "purchase" ? "purchase" : "sales",
      contactId: typeof s.contactId === "string" && s.contactId ? s.contactId : null,
      cashboxId: typeof s.cashboxId === "string" && s.cashboxId ? s.cashboxId : null,
      lines: lines.map((l) => ({
        product_id: l.product_id as string, qty_milli: l.qty_milli as string, unit_minor: l.unit_minor as string, name: typeof l.name === "string" ? l.name : "",
        ...(l.product_id ? {} : { barcode: typeof l.barcode === "string" && l.barcode ? l.barcode : null }),
        ...(typeof l.cost_minor === "string" && POSITIVE.test(l.cost_minor) ? { cost_minor: l.cost_minor } : {}),
      })),
      paidMinor: s.paidMinor, totalMinor: s.totalMinor,
    };
  }
  if (op === "expense") {
    if (typeof s.amountMinor !== "string" || !POSITIVE.test(s.amountMinor) || typeof s.memo !== "string") return null;
    return { ...common, op: "expense", amountMinor: s.amountMinor, memo: s.memo };
  }
  if (op === "payment") {
    if (typeof s.contactId !== "string" || !s.contactId || typeof s.cashboxId !== "string" || !s.cashboxId
      || (s.side !== "receivable" && s.side !== "payable") || typeof s.amountMinor !== "string" || !POSITIVE.test(s.amountMinor)) return null;
    return { ...common, op: "payment", contactId: s.contactId, contactName: typeof s.contactName === "string" ? s.contactName : "", side: s.side, cashboxId: s.cashboxId, amountMinor: s.amountMinor };
  }
  if (op === "contact") {
    if (typeof s.localId !== "string" || !isLocalId(s.localId) || typeof s.name !== "string" || !s.name.trim()
      || (s.kind !== "customer" && s.kind !== "supplier")) return null;
    return { ...common, op: "contact", localId: s.localId, name: s.name, kind: s.kind, phone: typeof s.phone === "string" ? s.phone : "" };
  }
  return null;
}

export function readOutbox(key: string, kv: KV | null = store()): OutboxItem[] {
  if (!kv) return [];
  try {
    const v = JSON.parse(kv.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.map(normalizeItem).filter((s): s is OutboxItem => s !== null) : [];
  } catch { return []; }
}

/** Fired on window after the queue changes, so the pending bar updates at once. */
export const OUTBOX_EVENT = "sama-outbox-changed";

/** Unsent operations come before saved copies: when the storage is full, copies of other shops go first, then the largest; this shop's items (needed to sell offline) last. */
function setMakingRoom(kv: KV, key: string, value: string): void {
  try { kv.setItem(key, value); return; } catch (full) {
    const all = kv as KV & { length?: number; key?: (i: number) => string | null };
    const copies: string[] = [];
    if (typeof all.length === "number" && typeof all.key === "function") {
      for (let i = 0; i < all.length; i++) { const k = all.key(i); if (k?.startsWith("sama-cache:") && !k.startsWith("sama-cache:notebook:")) copies.push(k); } // typed rows are no copy: the server does not have them
    }
    const org = key.slice(PREFIX.length).split(":")[0];
    const rank = (k: string) => (!k.includes(org) ? 0 : k.startsWith("sama-cache:products:") ? 2 : 1);
    copies.sort((a, b) => rank(a) - rank(b) || (kv.getItem(b)?.length ?? 0) - (kv.getItem(a)?.length ?? 0));
    for (const k of copies) {
      kv.removeItem(k);
      try { kv.setItem(key, value); return; } catch { /* the next one */ }
    }
    throw full;
  }
}

export function writeOutbox(key: string, items: OutboxItem[], kv: KV | null = store()): void {
  if (!kv) throw new Error("لا يمكن الحفظ على هذا الجهاز");
  if (items.length) setMakingRoom(kv, key, JSON.stringify(items)); else kv.removeItem(key);
  try { if (typeof window !== "undefined" && typeof Event === "function") window.dispatchEvent(new Event(OUTBOX_EVENT)); } catch { /* optional */ }
}

function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Roles the server lets record each kind of operation (checked again by the server). */
const ROLES: Record<"sales" | "purchase" | "expense" | "payment" | "contact", string[]> = {
  sales: ["owner", "admin", "accountant", "cashier"],
  purchase: ["owner", "admin", "accountant"],
  expense: ["owner", "admin", "accountant"],
  payment: ["owner", "admin", "accountant", "cashier"],
  contact: ["owner", "admin", "accountant", "cashier"],
};
export function mayQueue(role: string, what: keyof typeof ROLES): boolean {
  return ROLES[what].includes(role);
}

/** Builds a queued sale or purchase; refuses what cannot be recorded later without the server. */
export function makeOfflineTrade(input: {
  kind?: "sales" | "purchase";
  orgId: string; branchId: string | null; currency: string; cashboxId: string | null; contactId: string | null;
  lines: Array<{ productId: string | null; name: string; qtyMilli: bigint; unitMinor: bigint; barcode?: string | null; costMinor?: bigint | null }>;
  paidMinor: bigint; totalMinor: bigint; date: string; now?: number; id?: string;
}): OutboxTrade {
  const kind = input.kind ?? "sales";
  const sales = kind === "sales";
  if (!input.branchId) throw new Error("لا يوجد فرع للمحل");
  const lines = input.lines.filter((l) => l.qtyMilli > 0n);
  if (!lines.length) throw new Error("أضف صنفاً واحداً على الأقل");
  if (lines.some((l) => !l.productId && !l.name.trim())) throw new Error("اكتب اسم كل صنف جديد");
  if (lines.some((l) => l.unitMinor <= 0n)) throw new Error(sales ? "اكتب سعر البيع لكل صنف" : "اكتب سعر الشراء لكل صنف");
  if (input.totalMinor <= 0n) throw new Error("الإجمالي صفر");
  if (input.paidMinor < 0n || input.paidMinor > input.totalMinor) throw new Error("المبلغ المدفوع يجب أن يكون بين صفر والإجمالي");
  if (input.paidMinor < input.totalMinor && !input.contactId) throw new Error(sales ? "اختر الزبون الذي عليه الباقي" : "اختر المورد الذي له الباقي");
  if (input.paidMinor > 0n && !input.cashboxId) throw new Error("لا يوجد صندوق بعملة المحل");
  if (!DATE.test(input.date)) throw new Error("تاريخ غير صالح");
  return {
    op: "trade", kind,
    key: `offline-${sales ? "sale" : "buy"}-${input.id ?? randomId()}`,
    orgId: input.orgId, branchId: input.branchId, currency: input.currency, contactId: input.contactId,
    cashboxId: input.paidMinor > 0n ? input.cashboxId : null,
    lines: lines.map((l) => ({
      product_id: l.productId ?? "", qty_milli: l.qtyMilli.toString(), unit_minor: l.unitMinor.toString(), name: l.productId ? l.name : l.name.trim(),
      ...(l.productId ? {} : { barcode: l.barcode || null }),
      ...(sales && l.costMinor && l.costMinor > 0n ? { cost_minor: l.costMinor.toString() } : {}),
    })),
    paidMinor: input.paidMinor.toString(), totalMinor: input.totalMinor.toString(), date: input.date,
    createdAt: input.now ?? Date.now(), status: "pending", attempts: 0,
  };
}

export function makeOfflineExpense(input: {
  orgId: string; branchId: string | null; currency: string; amountMinor: bigint; memo: string; date: string; now?: number; id?: string;
}): OutboxExpense {
  if (!input.branchId) throw new Error("لا يوجد فرع للمحل");
  if (input.amountMinor <= 0n) throw new Error("اكتب المبلغ");
  if (!DATE.test(input.date)) throw new Error("تاريخ غير صالح");
  return {
    op: "expense", key: `offline-exp-${input.id ?? randomId()}`,
    orgId: input.orgId, branchId: input.branchId, currency: input.currency,
    amountMinor: input.amountMinor.toString(), memo: input.memo, date: input.date,
    createdAt: input.now ?? Date.now(), status: "pending", attempts: 0,
  };
}

export function makeOfflineContact(input: {
  orgId: string; branchId: string | null; currency: string; name: string; kind: "customer" | "supplier"; phone: string;
  date: string; now?: number; id?: string; key?: string;
}): OutboxContact {
  const name = input.name.trim();
  if (!name) throw new Error("اكتب الاسم");
  if (!DATE.test(input.date)) throw new Error("تاريخ غير صالح");
  const id = input.id ?? randomId();
  return {
    op: "contact", key: input.key ?? `offline-contact-${id}`, localId: `${LOCAL_PREFIX}${id}`,
    orgId: input.orgId, branchId: input.branchId ?? "", currency: input.currency, name, kind: input.kind, phone: input.phone.trim(),
    date: input.date, createdAt: input.now ?? Date.now(), status: "pending", attempts: 0,
  };
}

/**
 * A debt payment (received from a customer or paid to a supplier). `availableMinor` is what the
 * device believes is still owed (last saved balance plus queued credit, minus queued payments);
 * the server checks the real balance again when it arrives.
 */
export function makeOfflinePayment(input: {
  orgId: string; branchId: string | null; currency: string; cashboxId: string | null;
  contactId: string; contactName: string; side: "receivable" | "payable";
  amountMinor: bigint; availableMinor: bigint; date: string; now?: number; id?: string;
}): OutboxPayment {
  if (!input.branchId) throw new Error("لا يوجد فرع للمحل");
  if (!input.cashboxId) throw new Error("لا يوجد صندوق بعملة المحل");
  if (!input.contactId) throw new Error("اختر الاسم");
  if (input.amountMinor <= 0n) throw new Error("اكتب المبلغ");
  if (input.amountMinor > input.availableMinor) throw new Error("المبلغ أكبر من الدين");
  if (!DATE.test(input.date)) throw new Error("تاريخ غير صالح");
  return {
    op: "payment", key: `offline-pay-${input.id ?? randomId()}`,
    orgId: input.orgId, branchId: input.branchId, currency: input.currency, cashboxId: input.cashboxId,
    contactId: input.contactId, contactName: input.contactName, side: input.side,
    amountMinor: input.amountMinor.toString(), date: input.date,
    createdAt: input.now ?? Date.now(), status: "pending", attempts: 0,
  };
}

export type SendResult = { ok: true; replayed?: boolean } | { ok: false; network: boolean; message: string; /** The server answered: the connection works, but not for this one now. */ answered?: boolean };

/** After this many tries in a row that the server answered without a decision, the operation is stepped over. */
const STEP_OVER = 5;

/** The people and items an operation is about. What shares one with a waiting operation waits behind it. */
function touches(s: OutboxItem): string[] {
  if (s.op === "expense") return [];
  // A name added offline may be known by its server id in a later operation: all of them count as one.
  const party = s.op === "contact" ? s.localId : s.contactId;
  const out = party ? [`c:${party}`, isLocalId(party) ? "c:new" : "c:known"] : [];
  if (s.op === "trade") for (const l of s.lines) {
    if (l.product_id) out.push(`p:${l.product_id}`);
    if (l.name.trim()) out.push(`n:${l.name.trim().toLowerCase()}`);
    if (l.barcode) out.push(`b:${l.barcode}`);
  }
  return out;
}

function waitsBehind(s: OutboxItem, held: Set<string>): boolean {
  const t = touches(s);
  if (t.includes("c:new") && (held.has("c:new") || held.has("c:known"))) return true;
  if (t.includes("c:known") && held.has("c:new")) return true;
  return t.some((k) => k !== "c:new" && k !== "c:known" && held.has(k));
}

/**
 * Sends queued operations oldest first (a credit sale goes before the payment that settles it).
 * Stops at the first network failure (still offline); a refusal from the server marks that
 * operation failed with the reason and moves on. An operation the server keeps answering «not now»
 * stays pending with that reason and lets the others pass, except those about the same person or item.
 * Returns the new queue.
 */
export async function flushOutbox(items: OutboxItem[], send: (s: OutboxItem) => Promise<SendResult>): Promise<{ left: OutboxItem[]; sent: number; failed: number }> {
  const left: OutboxItem[] = [];
  let sent = 0, failed = 0, offline = false;
  const held = new Set<string>();
  for (const s of items) { // in the order they were saved; the phone's clock may have moved
    if (offline || s.status === "failed") { left.push(s); continue; }
    if (held.size && waitsBehind(s, held)) { touches(s).forEach((k) => held.add(k)); left.push(s); continue; }
    const r = await send(s);
    if (r.ok) { sent++; continue; }
    if (r.network) {
      const undecided = r.answered ? (s.undecided ?? 0) + 1 : 0;
      if (undecided >= STEP_OVER) touches(s).forEach((k) => held.add(k)); else offline = true;
      left.push({ ...s, attempts: s.attempts + 1, undecided: undecided || undefined, error: r.answered ? r.message : undefined });
      continue;
    }
    failed++;
    left.push({ ...s, status: "failed", error: r.message, attempts: s.attempts + 1 });
  }
  return { left, sent, failed };
}

/** A failed operation can be retried after the cause is fixed (same key, so never duplicated). */
export function retryFailed(items: OutboxItem[], key: string): OutboxItem[] {
  return items.map((s) => (s.key === key ? { ...s, status: "pending", error: undefined } : s));
}

/** Refused only for its date: the period was closed meanwhile, or the phone's date was wrong. */
export function refusedForItsDate(s: OutboxItem): boolean {
  return s.status === "failed" && /books are closed|the date is in the future|فترة مقفلة|تاريخ المستقبل/i.test(s.error ?? "");
}

/**
 * Sends such an operation again dated `today`, with the same key: a refused operation was not recorded,
 * and if it somehow was, the server refuses the key instead of recording it twice.
 */
export function retryDated(items: OutboxItem[], key: string, today: string): OutboxItem[] {
  return retryFailed(items.map((s) => (s.key === key ? { ...s, date: today } : s)), key);
}

/** Signed effect on the cash box: money in is positive, money out negative. */
export function cashEffect(s: OutboxItem): bigint {
  if (s.op === "trade") return s.kind === "sales" ? BigInt(s.paidMinor) : -BigInt(s.paidMinor);
  if (s.op === "expense") return -BigInt(s.amountMinor);
  if (s.op === "contact") return 0n;
  return s.side === "receivable" ? BigInt(s.amountMinor) : -BigInt(s.amountMinor);
}

export function outboxSummary(items: OutboxItem[]): { pending: number; failed: number; pendingCash: bigint } {
  let pending = 0, failed = 0, pendingCash = 0n;
  for (const s of items) {
    if (s.status === "failed") failed++; else { pending++; pendingCash += cashEffect(s); }
  }
  return { pending, failed, pendingCash };
}

export type QueuedTotals = {
  /** Operations still waiting to be sent (refused ones are not counted). */
  count: number;
  /** Sales dated `day`: their total and how many. */
  sales: bigint; salesCount: number;
  /** Cash in minus cash out: all of it, and only what is dated `day`. */
  cash: bigint; cashToday: bigint; cashInToday: bigint; cashOutToday: bigint;
  /** Change to what customers owe the shop and what the shop owes suppliers. */
  owedToMe: bigint; iOwe: bigint;
};

/**
 * What the operations waiting on this device add to the shop's figures, so the home screen and
 * the cash box show them before they are sent. Only the shop currency counts.
 */
export function queuedTotals(items: OutboxItem[], currency: string, day: string): QueuedTotals {
  const t: QueuedTotals = { count: 0, sales: 0n, salesCount: 0, cash: 0n, cashToday: 0n, cashInToday: 0n, cashOutToday: 0n, owedToMe: 0n, iOwe: 0n };
  for (const s of items) {
    if (s.status === "failed" || s.currency !== currency || s.op === "contact") continue;
    t.count++;
    const c = cashEffect(s);
    t.cash += c;
    if (s.date === day) {
      t.cashToday += c;
      if (c > 0n) t.cashInToday += c; else t.cashOutToday -= c;
    }
    if (s.op === "trade") {
      const credit = BigInt(s.totalMinor) - BigInt(s.paidMinor);
      if (s.kind === "sales") {
        t.owedToMe += credit;
        if (s.date === day) { t.sales += BigInt(s.totalMinor); t.salesCount++; }
      } else t.iOwe += credit;
    } else if (s.op === "payment") {
      if (s.side === "receivable") t.owedToMe -= BigInt(s.amountMinor); else t.iOwe -= BigInt(s.amountMinor);
    }
  }
  return t;
}

/**
 * How much the queued (not refused) operations change one person's debt: credit trades add,
 * payments subtract. Used to show the right balance offline and to stop paying twice.
 */
export function pendingDebtChange(items: OutboxItem[], contactId: string, side: "receivable" | "payable"): bigint {
  let d = 0n;
  for (const s of items) {
    if (s.status === "failed") continue;
    if (s.op === "trade" && s.contactId === contactId && (s.kind === "sales" ? "receivable" : "payable") === side) d += BigInt(s.totalMinor) - BigInt(s.paidMinor);
    else if (s.op === "payment" && s.contactId === contactId && s.side === side) d -= BigInt(s.amountMinor);
  }
  return d;
}

/** One short line for the pending list. */
export function describeItem(s: OutboxItem, tr: (ar: string, en: string) => string): { title: string; amount: string } {
  if (s.op === "trade") {
    const names = s.lines.map((l) => l.name).filter(Boolean).join("، ");
    return { title: `${s.kind === "sales" ? tr("بيع", "Sale") : tr("شراء", "Purchase")}: ${names}`, amount: s.totalMinor };
  }
  if (s.op === "expense") return { title: `${tr("مصروف", "Expense")}: ${s.memo}`, amount: s.amountMinor };
  if (s.op === "contact") return { title: `${s.kind === "customer" ? tr("زبون جديد", "New customer") : tr("مورد جديد", "New supplier")}: ${s.name}`, amount: "" };
  return { title: `${s.side === "receivable" ? tr("قبض من", "Received from") : tr("دفع إلى", "Paid to")} ${s.contactName}`, amount: s.amountMinor };
}

/** Last known items, customers, suppliers and debts, so the screens open without a connection. */
export function cacheKey(kind: "products" | "customers" | "suppliers" | "balances" | "linked", orgId: string, currency: string): string {
  return `sama-cache:${kind}:${orgId}:${currency}`;
}

export function saveCache<T>(key: string, rows: T[], kv: KV | null = store()): void {
  try { kv?.setItem(key, JSON.stringify(rows, (_k, x) => (typeof x === "bigint" ? x.toString() : x))); } catch { /* storage full: the cache is optional */ }
}

export function loadCache<T>(key: string, kv: KV | null = store()): T[] {
  try { const v = JSON.parse(kv?.getItem(key) ?? "[]"); return Array.isArray(v) ? (v as T[]) : []; } catch { return []; }
}

/* ---------- local ids → server ids ---------- */
const IDS = "sama-outbox-ids:";
export const idMapKey = (orgId: string, userId: string) => `${IDS}${orgId}:${userId}`;

export function readIdMap(key: string, kv: KV | null = store()): Map<string, string> {
  try {
    const v = JSON.parse(kv?.getItem(key) ?? "{}") as Record<string, unknown>;
    return new Map(Object.entries(v).filter((e): e is [string, string] => isLocalId(e[0]) && typeof e[1] === "string" && !!e[1]));
  } catch { return new Map(); }
}

export function writeIdMap(key: string, ids: Map<string, string>, kv: KV | null = store()): void {
  try { kv?.setItem(key, JSON.stringify(Object.fromEntries(ids))); } catch { /* optional: the server replays the same id by key */ }
}

/** The same operations with every local customer id that the server already answered replaced by the real one. */
export function withRealIds(items: OutboxItem[], ids: Map<string, string>): OutboxItem[] {
  return items.map((s) => {
    if ((s.op === "trade" || s.op === "payment") && s.contactId && isLocalId(s.contactId) && ids.has(s.contactId)) return { ...s, contactId: ids.get(s.contactId)! };
    return s;
  });
}

/** Customers or suppliers queued on this device and not sent yet, shaped like the saved list. */
export function queuedContacts(items: OutboxItem[], kind: "customer" | "supplier", currency: string): Array<{ id: string; name: string; kind: "customer" | "supplier"; phone: string | null; currency: string }> {
  return items.flatMap((s) => (s.op === "contact" && s.kind === kind && s.status !== "failed" && s.currency === currency
    ? [{ id: s.localId, name: s.name, kind: s.kind, phone: s.phone || null, currency: s.currency }] : []));
}

/** Id used on the device for an item that exists only in the queue (decoded by newItemOf). */
function newItemId(name: string, barcode: string | null | undefined): string {
  return barcode ? `new:b:${barcode}` : `new:n:${name.trim().toLowerCase()}`;
}
export function newItemOf(productId: string | null | undefined): { barcode: string | null } | null {
  if (!productId || !productId.startsWith("new:")) return null;
  return { barcode: productId.startsWith("new:b:") ? productId.slice(6) : null };
}

/** New items in queued trades (not sent yet), so a second offline sale finds them by name or barcode. */
export function queuedItems(items: OutboxItem[], currency: string): Array<{ id: string; name: string; sku: string; price_minor: string; cost_minor: string }> {
  const out = new Map<string, { id: string; name: string; sku: string; price_minor: string; cost_minor: string }>();
  for (const s of items) {
    if (s.op !== "trade" || s.status === "failed" || s.currency !== currency) continue;
    for (const l of s.lines) {
      if (l.product_id || !l.name.trim()) continue;
      const id = newItemId(l.name, l.barcode);
      const prev = out.get(id);
      out.set(id, {
        id, name: l.name.trim(), sku: l.barcode ?? "",
        price_minor: s.kind === "sales" ? l.unit_minor : prev?.price_minor ?? "0",
        cost_minor: s.kind === "purchase" ? l.unit_minor : prev?.cost_minor ?? "0",
      });
    }
  }
  return [...out.values()];
}
