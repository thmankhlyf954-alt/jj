// Closing the till (إغلاق الصندوق): the server's shift summary for one cash box and the
// difference between what the ledger expects and what was counted. Money is bigint minor units.

export type ShiftGroupId = "sales" | "collections" | "returns" | "purchases" | "supplier_payments" | "expenses" | "transfers" | "other";

export type ShiftGroup = { id: ShiftGroupId; cashIn: bigint; cashOut: bigint; count: number };

export type CashShift = {
  cashboxId: string;
  cashboxName: string;
  currency: string;
  /** When the previous count was taken; null for the first count. */
  since: string | null;
  /** Counted amount at the previous count (the drawer this shift started with). */
  opening: bigint;
  /** What the ledger says is in the drawer now. */
  expected: bigint;
  groups: ShiftGroup[];
  salesCount: number;
  lastCount: { at: string; counted: bigint; difference: bigint } | null;
};

export const GROUP_ORDER: ShiftGroupId[] = ["sales", "collections", "returns", "purchases", "supplier_payments", "expenses", "transfers", "other"];

export const GROUP_LABELS: Record<ShiftGroupId, [string, string]> = {
  sales: ["مبيعات نقدية", "Cash sales"],
  collections: ["تحصيل ديون", "Debt collections"],
  returns: ["مرتجعات مردودة", "Refunds"],
  purchases: ["مشتريات نقدية", "Cash purchases"],
  supplier_payments: ["دفعات للموردين", "Supplier payments"],
  expenses: ["مصروفات", "Expenses"],
  transfers: ["تحويلات بين الصناديق", "Transfers"],
  other: ["حركات أخرى", "Other movements"],
};

function big(v: unknown, what: string): bigint {
  const s = v === null || v === undefined ? "" : String(v).trim();
  if (!/^-?\d+$/.test(s)) throw new Error(`قيمة غير صالحة في ملخص الوردية (${what})`);
  return BigInt(s);
}

export function parseCashShift(raw: unknown): CashShift {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r.cashbox_id !== "string") throw new Error("تعذر قراءة ملخص الوردية");
  const g = (r.groups ?? {}) as Record<string, { in?: unknown; out?: unknown; count?: unknown }>;
  const groups: ShiftGroup[] = GROUP_ORDER.filter((id) => g[id]).map((id) => ({
    id, cashIn: big(g[id].in ?? "0", id), cashOut: big(g[id].out ?? "0", id), count: Number(g[id].count ?? 0),
  }));
  const last = r.last_count as { at?: unknown; counted_minor?: unknown; difference_minor?: unknown } | null | undefined;
  return {
    cashboxId: r.cashbox_id,
    cashboxName: String(r.cashbox_name ?? ""),
    currency: String(r.currency ?? ""),
    since: typeof r.since === "string" ? r.since : null,
    opening: big(r.opening_minor ?? "0", "opening"),
    expected: big(r.expected_minor, "expected"),
    groups,
    salesCount: Number(r.sales_count ?? 0),
    lastCount: last && typeof last.at === "string"
      ? { at: last.at, counted: big(last.counted_minor, "last"), difference: big(last.difference_minor ?? "0", "last diff") }
      : null,
  };
}

/** Totals of the shift; opening + in - out always equals expected (the server reconciles). */
export function shiftTotals(s: CashShift): { cashIn: bigint; cashOut: bigint; reconciles: boolean } {
  let cashIn = 0n, cashOut = 0n;
  for (const g of s.groups) { cashIn += g.cashIn; cashOut += g.cashOut; }
  return { cashIn, cashOut, reconciles: s.opening + cashIn - cashOut === s.expected };
}

export type CountVerdict = { difference: bigint; kind: "exact" | "short" | "over" };

export function countVerdict(expected: bigint, counted: bigint): CountVerdict {
  const difference = counted - expected;
  return { difference, kind: difference === 0n ? "exact" : difference < 0n ? "short" : "over" };
}

/** Cash denominations for quick counting (minor units = note value × 10^decimals). */
export function denominationsFor(currency: string): number[] {
  switch (currency) {
    case "SYP": return [5000, 2000, 1000, 500, 200, 100];
    case "USD": return [100, 50, 20, 10, 5, 1];
    case "TRY": return [200, 100, 50, 20, 10, 5];
    case "EUR": return [500, 200, 100, 50, 20, 10, 5];
    default: return [];
  }
}

/** Sum of counted notes, exact in minor units. */
export function sumNotes(counts: Record<number, number>, decimals: number): bigint {
  let total = 0n;
  const scale = 10n ** BigInt(decimals);
  for (const [value, n] of Object.entries(counts)) {
    if (!Number.isSafeInteger(n) || n <= 0) continue;
    total += BigInt(value) * BigInt(n) * scale;
  }
  return total;
}

/** Plain-text shift report to share (WhatsApp, thermal printer app). */
export function shiftReportText(input: {
  shop: string; shift: CashShift; counted: bigint; note?: string; by?: string;
  format: (v: bigint) => string; now?: Date;
}): string {
  const { shift: s, format: m } = input;
  const c = s.currency;
  const now = input.now ?? new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  const stamp = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
  const v = countVerdict(s.expected, input.counted);
  const rule = "------------------------";
  const out = [input.shop, `إغلاق الصندوق: ${s.cashboxName}`, `الوقت: ${stamp(now)}`];
  if (s.since) out.push(`منذ: ${stamp(new Date(s.since))}`);
  if (input.by) out.push(`بواسطة: ${input.by}`);
  out.push(rule, `رصيد البداية: ${m(s.opening)} ${c}`);
  for (const g of s.groups) {
    const label = GROUP_LABELS[g.id][0];
    if (g.cashIn > 0n) out.push(`+ ${label}: ${m(g.cashIn)} ${c}`);
    if (g.cashOut > 0n) out.push(`- ${label}: ${m(g.cashOut)} ${c}`);
  }
  out.push(`عدد فواتير البيع: ${s.salesCount}`, rule);
  out.push(`المفروض في الصندوق: ${m(s.expected)} ${c}`);
  out.push(`المعدود فعلاً: ${m(input.counted)} ${c}`);
  out.push(v.kind === "exact" ? "الصندوق مطابق" : v.kind === "short" ? `عجز: ${m(-v.difference)} ${c}` : `زيادة: ${m(v.difference)} ${c}`);
  if (input.note?.trim()) out.push(`ملاحظة: ${input.note.trim()}`);
  return out.join("\n");
}
