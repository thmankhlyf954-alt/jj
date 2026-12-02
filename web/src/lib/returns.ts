// Sales returns (مرتجع المبيعات): what can be returned from a posted sale, the exact amounts the
// server will post, and how the value is split between a cash refund and a credit to the customer.
// The arithmetic mirrors record_sales_return (0055) so the screen shows what the ledger will get:
//   net = round(qty * unit / 1000), taxable = net - round(net * discount / 10000),
//   tax = round(taxable * tax_bp / 10000), all half away from zero; the return that closes a
//   line takes exactly what is left of it.
import { roundDiv } from "./invoice.ts";

export type ReturnableLine = {
  invoiceLineId: string;
  productId: string;
  name: string;
  qtySold: bigint;
  qtyLeft: bigint;
  unitMinor: bigint;
  discountBp: number;
  taxBp: number;
  taxableLeft: bigint;
  taxLeft: bigint;
};

export type ReturnContext = {
  invoiceId: string;
  number: string;
  currency: string;
  hasContact: boolean;
  /** What the customer still owes on this invoice: the most that can be credited. */
  creditRoom: bigint;
  /** Value already returned from this invoice. */
  returned: bigint;
  lines: ReturnableLine[];
};

function big(v: unknown, what: string): bigint {
  const s = v === null || v === undefined ? "" : String(v).trim();
  if (!/^-?\d+$/.test(s)) throw new Error(`قيمة غير صالحة في بيانات المرتجع (${what})`);
  return BigInt(s);
}

export function parseReturnContext(raw: unknown): ReturnContext {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r.invoice_id !== "string") throw new Error("تعذر قراءة بيانات المرتجع");
  const lines = Array.isArray(r.lines) ? (r.lines as Array<Record<string, unknown>>) : [];
  return {
    invoiceId: r.invoice_id,
    number: String(r.number ?? ""),
    currency: String(r.currency ?? ""),
    hasContact: r.has_contact === true,
    creditRoom: big(r.credit_room_minor ?? "0", "credit"),
    returned: big(r.returned_minor ?? "0", "returned"),
    lines: lines.map((l) => ({
      invoiceLineId: String(l.invoice_line_id),
      productId: String(l.product_id),
      name: String(l.name ?? "صنف"),
      qtySold: big(l.qty_sold, "qty_sold"),
      qtyLeft: big(l.qty_left, "qty_left"),
      unitMinor: big(l.unit_minor, "unit"),
      discountBp: Number(l.discount_bp ?? 0),
      taxBp: Number(l.tax_bp ?? 0),
      taxableLeft: big(l.taxable_left, "taxable_left"),
      taxLeft: big(l.tax_left, "tax_left"),
    })),
  };
}

export type ReturnLineAmount = { taxable: bigint; tax: bigint; total: bigint };

/** Value of returning qtyMilli of a line, exactly as the server computes it. */
export function returnLineAmount(line: ReturnableLine, qtyMilli: bigint): ReturnLineAmount {
  if (qtyMilli <= 0n) return { taxable: 0n, tax: 0n, total: 0n };
  if (qtyMilli > line.qtyLeft) throw new Error(`لا يمكن إرجاع أكثر من المتبقي من «${line.name}»`);
  if (qtyMilli === line.qtyLeft) {
    return { taxable: line.taxableLeft, tax: line.taxLeft, total: line.taxableLeft + line.taxLeft };
  }
  const net = roundDiv(qtyMilli * line.unitMinor, 1000n);
  let taxable = net - roundDiv(net * BigInt(line.discountBp), 10000n);
  let tax = roundDiv(taxable * BigInt(line.taxBp), 10000n);
  if (taxable > line.taxableLeft) taxable = line.taxableLeft;
  if (tax > line.taxLeft) tax = line.taxLeft;
  return { taxable, tax, total: taxable + tax };
}

export type ReturnSelection = Record<string, bigint>;

export type ReturnPreview = {
  lines: Array<{ line: ReturnableLine; qtyMilli: bigint } & ReturnLineAmount>;
  taxable: bigint;
  tax: bigint;
  total: bigint;
};

export function previewReturn(ctx: ReturnContext, selection: ReturnSelection): ReturnPreview {
  const out: ReturnPreview = { lines: [], taxable: 0n, tax: 0n, total: 0n };
  for (const line of ctx.lines) {
    const q = selection[line.invoiceLineId] ?? 0n;
    if (q <= 0n) continue;
    const a = returnLineAmount(line, q);
    out.lines.push({ line, qtyMilli: q, ...a });
    out.taxable += a.taxable; out.tax += a.tax; out.total += a.total;
  }
  return out;
}

export type RefundMode = "credit_first" | "cash";

/**
 * How the return value is settled. "credit_first" lowers what the customer still owes on this
 * invoice and refunds only the rest in cash; "cash" refunds everything in cash. A sale without a
 * customer is always refunded in cash.
 */
export function splitRefund(total: bigint, ctx: Pick<ReturnContext, "hasContact" | "creditRoom">, mode: RefundMode): { refund: bigint; credit: bigint } {
  if (total <= 0n) return { refund: 0n, credit: 0n };
  if (!ctx.hasContact || mode === "cash") return { refund: total, credit: 0n };
  const credit = total < ctx.creditRoom ? total : ctx.creditRoom < 0n ? 0n : ctx.creditRoom;
  return { refund: total - credit, credit };
}

/** Whole line returned: the full remaining quantity of every line. */
export function selectAll(ctx: ReturnContext): ReturnSelection {
  const s: ReturnSelection = {};
  for (const l of ctx.lines) if (l.qtyLeft > 0n) s[l.invoiceLineId] = l.qtyLeft;
  return s;
}

export function hasReturnable(ctx: ReturnContext): boolean {
  return ctx.lines.some((l) => l.qtyLeft > 0n);
}
