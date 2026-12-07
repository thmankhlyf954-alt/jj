// العمل دون إنترنت (offline). A sale, purchase, expense or debt payment made without a
// connection is kept on the device with its own permanent idempotency key and its business date,
// then sent through the same atomic server call used online (record_shop_trade,
// post_smart_expense, post_contact_payment). Resending is always safe: the server replays a key
// it has seen and refuses the same key with different data.
// Offline operations use only items, customers and suppliers already known to the server, so
// nothing has to be created while offline; new names need a connection.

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
};

export type OutboxTrade = Common & {
  op: "trade";
  kind: "sales" | "purchase";
  contactId: string | null;
  cashboxId: string | null;
  lines: Array<{ product_id: string; qty_milli: string; unit_minor: string; name: string }>;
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

export type OutboxItem = OutboxTrade | OutboxExpense | OutboxPayment;
/** @deprecated kept for older imports: every queued operation, not only sales. */
export type OutboxSale = OutboxItem;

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
  };
  const op = s.op ?? "trade";
  if (op === "trade") {
    if (!Array.isArray(s.lines) || !s.lines.length || typeof s.paidMinor !== "string" || !DIGITS.test(s.paidMinor)
      || typeof s.totalMinor !== "string" || !DIGITS.test(s.totalMinor)) return null;
    const lines = (s.lines as Array<Record<string, unknown>>).filter((l) => l && typeof l.product_id === "string" && l.product_id
      && typeof l.qty_milli === "string" && POSITIVE.test(l.qty_milli) && typeof l.unit_minor === "string" && DIGITS.test(l.unit_minor));
    if (lines.length !== s.lines.length) return null;
    return {
      ...common, op: "trade", kind: s.kind === "purchase" ? "purchase" : "sales",
      contactId: typeof s.contactId === "string" && s.contactId ? s.contactId : null,
      cashboxId: typeof s.cashboxId === "string" && s.cashboxId ? s.cashboxId : null,
      lines: lines.map((l) => ({ product_id: l.product_id as string, qty_milli: l.qty_milli as string, unit_minor: l.unit_minor as string, name: typeof l.name === "string" ? l.name : "" })),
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

export function writeOutbox(key: string, items: OutboxItem[], kv: KV | null = store()): void {
  if (!kv) throw new Error("لا يمكن الحفظ على هذا الجهاز");
  if (items.length) kv.setItem(key, JSON.stringify(items)); else kv.removeItem(key);
  try { if (typeof window !== "undefined" && typeof Event === "function") window.dispatchEvent(new Event(OUTBOX_EVENT)); } catch { /* optional */ }
}

function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Roles the server lets record each kind of operation (checked again by the server). */
const ROLES: Record<"sales" | "purchase" | "expense" | "payment", string[]> = {
  sales: ["owner", "admin", "accountant", "cashier"],
  purchase: ["owner", "admin", "accountant"],
  expense: ["owner", "admin", "accountant"],
  payment: ["owner", "admin", "accountant", "cashier"],
};
export function mayQueue(role: string, what: keyof typeof ROLES): boolean {
  return ROLES[what].includes(role);
}

/** Builds a queued sale or purchase; refuses what cannot be recorded later without the server. */
export function makeOfflineTrade(input: {
  kind?: "sales" | "purchase";
  orgId: string; branchId: string | null; currency: string; cashboxId: string | null; contactId: string | null;
  lines: Array<{ productId: string | null; name: string; qtyMilli: bigint; unitMinor: bigint }>;
  paidMinor: bigint; totalMinor: bigint; date: string; now?: number; id?: string;
}): OutboxTrade {
  const kind = input.kind ?? "sales";
  const sales = kind === "sales";
  if (!input.branchId) throw new Error("لا يوجد فرع للمحل");
  const lines = input.lines.filter((l) => l.qtyMilli > 0n);
  if (!lines.length) throw new Error("أضف صنفاً واحداً على الأقل");
  if (lines.some((l) => !l.productId)) throw new Error("دون إنترنت يمكن استعمال الأصناف المحفوظة فقط. الصنف الجديد يحتاج اتصالاً.");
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
    lines: lines.map((l) => ({ product_id: l.productId!, qty_milli: l.qtyMilli.toString(), unit_minor: l.unitMinor.toString(), name: l.name })),
    paidMinor: input.paidMinor.toString(), totalMinor: input.totalMinor.toString(), date: input.date,
    createdAt: input.now ?? Date.now(), status: "pending", attempts: 0,
  };
}

/** Kept for existing callers: a queued sale. */
export function makeOfflineSale(input: Omit<Parameters<typeof makeOfflineTrade>[0], "kind">): OutboxTrade {
  return makeOfflineTrade({ ...input, kind: "sales" });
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

export type SendResult = { ok: true } | { ok: false; network: boolean; message: string };

/**
 * Sends queued operations oldest first (a credit sale goes before the payment that settles it).
 * Stops at the first network failure (still offline); a refusal from the server marks that
 * operation failed with the reason and moves on. Returns the new queue.
 */
export async function flushOutbox(items: OutboxItem[], send: (s: OutboxItem) => Promise<SendResult>): Promise<{ left: OutboxItem[]; sent: number; failed: number }> {
  const left: OutboxItem[] = [];
  let sent = 0, failed = 0, offline = false;
  for (const s of [...items].sort((a, b) => a.createdAt - b.createdAt)) {
    if (offline || s.status === "failed") { left.push(s); continue; }
    const r = await send(s);
    if (r.ok) { sent++; continue; }
    if (r.network) { offline = true; left.push({ ...s, attempts: s.attempts + 1 }); continue; }
    failed++;
    left.push({ ...s, status: "failed", error: r.message, attempts: s.attempts + 1 });
  }
  return { left, sent, failed };
}

/** A failed operation can be retried after the cause is fixed (same key, so never duplicated). */
export function retryFailed(items: OutboxItem[], key: string): OutboxItem[] {
  return items.map((s) => (s.key === key ? { ...s, status: "pending", error: undefined } : s));
}

/** Signed effect on the cash box: money in is positive, money out negative. */
export function cashEffect(s: OutboxItem): bigint {
  if (s.op === "trade") return s.kind === "sales" ? BigInt(s.paidMinor) : -BigInt(s.paidMinor);
  if (s.op === "expense") return -BigInt(s.amountMinor);
  return s.side === "receivable" ? BigInt(s.amountMinor) : -BigInt(s.amountMinor);
}

export function outboxSummary(items: OutboxItem[]): { pending: number; failed: number; pendingCash: bigint } {
  let pending = 0, failed = 0, pendingCash = 0n;
  for (const s of items) {
    if (s.status === "failed") failed++; else { pending++; pendingCash += cashEffect(s); }
  }
  return { pending, failed, pendingCash };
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
