// Offline sales (البيع دون إنترنت). A sale made without a connection is kept on the device with
// its own permanent idempotency key and its sale date, then sent through the same atomic server
// call (record_shop_trade). Resending is always safe: the server replays a key it has seen.
// Offline sales use only items (and customers) already known to the server, so nothing has to
// be created while offline; new items need a connection.

export type OutboxSale = {
  key: string;
  orgId: string;
  branchId: string;
  currency: string;
  contactId: string | null;
  cashboxId: string | null;
  lines: Array<{ product_id: string; qty_milli: string; unit_minor: string; name: string }>;
  paidMinor: string;
  totalMinor: string;
  /** Local sale date (YYYY-MM-DD) recorded on the invoice. */
  date: string;
  createdAt: number;
  status: "pending" | "failed";
  error?: string;
  attempts: number;
};

export type KV = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };

const PREFIX = "sama-outbox:";
export const outboxKey = (orgId: string, userId: string) => `${PREFIX}${orgId}:${userId}`;

function store(): KV | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

export function readOutbox(key: string, kv: KV | null = store()): OutboxSale[] {
  if (!kv) return [];
  try {
    const v = JSON.parse(kv.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((s) => s && typeof s.key === "string" && Array.isArray(s.lines)) : [];
  } catch { return []; }
}

export function writeOutbox(key: string, items: OutboxSale[], kv: KV | null = store()): void {
  if (!kv) throw new Error("لا يمكن الحفظ على هذا الجهاز");
  if (items.length) kv.setItem(key, JSON.stringify(items)); else kv.removeItem(key);
}

function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Builds a queued sale; refuses what cannot be recorded later without the server. */
export function makeOfflineSale(input: {
  orgId: string; branchId: string | null; currency: string; cashboxId: string | null; contactId: string | null;
  lines: Array<{ productId: string | null; name: string; qtyMilli: bigint; unitMinor: bigint }>;
  paidMinor: bigint; totalMinor: bigint; date: string; now?: number; id?: string;
}): OutboxSale {
  if (!input.branchId) throw new Error("لا يوجد فرع للمحل");
  const lines = input.lines.filter((l) => l.qtyMilli > 0n);
  if (!lines.length) throw new Error("أضف صنفاً واحداً على الأقل");
  if (lines.some((l) => !l.productId)) throw new Error("دون إنترنت يمكن بيع الأصناف المحفوظة فقط. الصنف الجديد يحتاج اتصالاً.");
  if (lines.some((l) => l.unitMinor <= 0n)) throw new Error("اكتب سعر البيع لكل صنف");
  if (input.paidMinor < 0n || input.paidMinor > input.totalMinor) throw new Error("المبلغ المدفوع يجب أن يكون بين صفر والإجمالي");
  if (input.paidMinor < input.totalMinor && !input.contactId) throw new Error("اختر الزبون الذي عليه الباقي");
  if (input.paidMinor > 0n && !input.cashboxId) throw new Error("لا يوجد صندوق بعملة المحل");
  return {
    key: `offline-sale-${input.id ?? randomId()}`,
    orgId: input.orgId, branchId: input.branchId, currency: input.currency, contactId: input.contactId,
    cashboxId: input.paidMinor > 0n ? input.cashboxId : null,
    lines: lines.map((l) => ({ product_id: l.productId!, qty_milli: l.qtyMilli.toString(), unit_minor: l.unitMinor.toString(), name: l.name })),
    paidMinor: input.paidMinor.toString(), totalMinor: input.totalMinor.toString(), date: input.date,
    createdAt: input.now ?? Date.now(), status: "pending", attempts: 0,
  };
}

export type SendResult = { ok: true } | { ok: false; network: boolean; message: string };

/**
 * Sends queued sales oldest first. Stops at the first network failure (still offline); a refusal
 * from the server marks that sale failed with the reason and moves on. Returns the new queue.
 */
export async function flushOutbox(items: OutboxSale[], send: (s: OutboxSale) => Promise<SendResult>): Promise<{ left: OutboxSale[]; sent: number; failed: number }> {
  const left: OutboxSale[] = [];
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

/** A failed sale can be retried after the cause is fixed (same key, so never duplicated). */
export function retryFailed(items: OutboxSale[], key: string): OutboxSale[] {
  return items.map((s) => (s.key === key ? { ...s, status: "pending", error: undefined } : s));
}

export function outboxSummary(items: OutboxSale[]): { pending: number; failed: number; pendingCash: bigint } {
  let pending = 0, failed = 0, pendingCash = 0n;
  for (const s of items) {
    if (s.status === "failed") failed++; else { pending++; pendingCash += BigInt(s.paidMinor); }
  }
  return { pending, failed, pendingCash };
}

/** Last known items and customers, so the sale screen opens without a connection. */
export function cacheKey(kind: "products" | "customers", orgId: string, currency: string): string {
  return `sama-cache:${kind}:${orgId}:${currency}`;
}

export function saveCache<T>(key: string, rows: T[], kv: KV | null = store()): void {
  try { kv?.setItem(key, JSON.stringify(rows)); } catch { /* storage full: the cache is optional */ }
}

export function loadCache<T>(key: string, kv: KV | null = store()): T[] {
  try { const v = JSON.parse(kv?.getItem(key) ?? "[]"); return Array.isArray(v) ? (v as T[]) : []; } catch { return []; }
}
