// Customer / supplier statement (كشف الحساب): every posted invoice of one contact with its items,
// plus the contact's ledger movements (opening balance, invoices, payments). Read-only; all money
// is bigint in minor units and every line total comes from the shared invoice arithmetic.
import type { SupabaseClient } from "@supabase/supabase-js";
import { roundDiv } from "./invoice.ts";
import { arabicDate, clock, lineTotal, qtyText } from "./share.ts";
import { formatMinor } from "./money.ts";
import type { ShopContext } from "./shop.ts";

export type StatementSide = "receivable" | "payable";

type StatementLine = { name: string; qtyMilli: bigint; unitMinor: bigint; discountBp: number; taxBp: number; total: bigint };

export type StatementInvoice = {
  id: string;
  number: string;
  kind: "sales" | "purchase";
  /** issue_date, "YYYY-MM-DD". */
  date: string;
  createdAt: string;
  total: bigint;
  /** Paid at the time of the sale/purchase (later payments are movements). */
  paid: bigint;
  lines: StatementLine[];
  /** Sales returns of this invoice (مرتجع), oldest first. */
  returns?: StatementReturn[];
  /** What is still owed on it now, after later payments, cancelled ones and returns (0104); absent when unknown. */
  left?: bigint;
  /** The debt was also revalued by the exchange rate, so what is off it was not all paid. */
  revalued?: boolean;
};

type StatementReturn = { number: string; date: string; total: bigint; refund: bigint; credit: bigint };

/** Value returned from the invoice, and the part of it taken off the customer's debt. */
export function invoiceReturned(inv: Pick<StatementInvoice, "returns">): { returned: bigint; credited: bigint } {
  let returned = 0n, credited = 0n;
  for (const r of inv.returns ?? []) { returned += r.total; credited += r.credit; }
  return { returned, credited };
}

export type StatementMovement = {
  id: string;
  /** contact_transactions.kind: opening_balance, sales_invoice, purchase_bill, receipt, supplier_payment, … */
  kind: string;
  /** Always positive, as stored. */
  amount: bigint;
  /** +1 raises the balance (invoice, opening), -1 lowers it (payment, credit note). */
  direction: 1 | -1;
  balanceAfter: bigint;
  note: string | null;
  /** Invoice number when the movement belongs to one of the loaded invoices. */
  invoiceNumber: string | null;
  createdAt: string;
};

export type StatementTotals = {
  /** Sum of the posted invoices' totals. */
  invoiced: bigint;
  /** Everything paid: ledger payments when the ledger loaded, else paid-at-sale on the invoices. */
  paid: bigint;
  /** What is still owed: the ledger's running balance, else invoiced - paid. */
  balance: bigint;
  /** Opening balances carried in from before the app (ledger only, 0 otherwise). */
  opening: bigint;
  /** Value of sales returns on the listed invoices. */
  returned?: bigint;
};

export type Statement = {
  invoices: StatementInvoice[];
  movements: StatementMovement[];
  totals: StatementTotals;
  /** The ledger could not be read: balance falls back to invoiced - paid. */
  movementsFailed: boolean;
  /** More invoices exist than the page cap; the oldest ones are not listed. */
  truncated: boolean;
  /** Returns could not be read: invoices show without them (the ledger balance stays exact). */
  returnsFailed?: boolean;
};

export const STATEMENT_PAGE_SIZE = 1000;
export const STATEMENT_MAX_PAGES = 20;
export const STATEMENT_ID_CHUNK = 100;
const LINE_CONCURRENCY = 4;

function fail(prefix: string, message?: string): never {
  throw new Error(message ? `${prefix}: ${message}` : prefix);
}

function big(v: unknown): bigint {
  const s = v === null || v === undefined || v === "" ? "0" : String(v).trim();
  if (!/^-?\d+$/.test(s)) fail("قيمة مالية غير صالحة في كشف الحساب", s);
  return BigInt(s);
}

/** Line total through the shared invoice arithmetic; a malformed stored line never breaks the statement. */
export function statementLineTotal(l: { qtyMilli: bigint; unitMinor: bigint; discountBp?: number; taxBp?: number }): bigint {
  if (l.qtyMilli <= 0n) return 0n;
  try { return lineTotal({ name: "", ...l }); } catch { return roundDiv(l.qtyMilli * l.unitMinor, 1000n); }
}

/** Still owed on the invoice; without the server's figure: total - paid at the invoice - returns credited. */
export function invoiceRemaining(inv: Pick<StatementInvoice, "total" | "paid" | "returns" | "left">): bigint {
  return inv.left ?? inv.total - inv.paid - invoiceReturned(inv).credited;
}

/** Paid on the invoice after it was made (0 when unknown). */
export function paidLater(inv: Pick<StatementInvoice, "total" | "paid" | "returns" | "left" | "revalued">): bigint {
  const later = inv.left === undefined || inv.revalued ? 0n : inv.total - inv.paid - invoiceReturned(inv).credited - inv.left;
  return later > 0n ? later : 0n;
}

/** "2026-12-01" → local Date at midnight (no UTC shift). */
export function parseIssueDate(date: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return new Date(date);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export type StatementPeriod = "all" | "30d" | "month";

/** Invoices in the period (by issue date, local calendar) that contain an item matching the query. */
export function filterInvoices(invoices: StatementInvoice[], period: StatementPeriod, query: string, now = new Date()): StatementInvoice[] {
  const today = isoDay(now);
  const from = period === "30d" ? isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29))
    : period === "month" ? `${today.slice(0, 7)}-01` : null;
  const q = query.trim().toLowerCase();
  return invoices.filter((inv) => {
    const day = inv.date.slice(0, 10);
    if (from && (day < from || day > today)) return false;
    if (q && !inv.lines.some((l) => l.name.toLowerCase().includes(q)) && !inv.number.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function sumInvoices(invoices: StatementInvoice[]): { invoiced: bigint; paid: bigint; remaining: bigint; returned: bigint } {
  let invoiced = 0n, paid = 0n, returned = 0n, remaining = 0n;
  for (const i of invoices) {
    invoiced += i.total; paid += i.paid + paidLater(i); remaining += invoiceRemaining(i);
    const r = invoiceReturned(i);
    returned += r.returned;
  }
  return { invoiced, paid, remaining, returned };
}

const KINDS: Record<string, [string, string]> = {
  opening_balance: ["رصيد افتتاحي", "Opening balance"],
  sales_invoice: ["فاتورة بيع", "Sale invoice"],
  purchase_bill: ["فاتورة شراء", "Purchase bill"],
  receipt: ["دفعة مقبوضة", "Payment received"],
  supplier_payment: ["دفعة مدفوعة", "Payment made"],
  credit_note: ["إشعار دائن", "Credit note"],
  debit_note: ["إشعار مدين", "Debit note"],
  adjustment: ["تسوية", "Adjustment"],
  reversal: ["عكس قيد", "Reversal"],
  payment_cancel: ["إلغاء دفعة", "Payment cancelled"],
};

export function movementLabel(kind: string, lang: "ar" | "en" = "ar"): string {
  const k = KINDS[kind];
  return k ? k[lang === "en" ? 1 : 0] : kind;
}

const PAYMENT_KINDS = new Set(["receipt", "supplier_payment"]);

type RawMovement = { id: unknown; kind: unknown; amount_minor: unknown; balance_after_minor: unknown; note: unknown; created_at: unknown };

/** Movements arrive newest first; direction is read from the running balance, with the kind as fallback. */
export function mapMovements(rows: RawMovement[], invoiceNumbers: Map<string, string>): StatementMovement[] {
  const out: StatementMovement[] = rows.map((r) => {
    const note = (r.note as string | null) || null;
    const ref = note ? /#\s*([0-9a-f-]{36})/i.exec(note)?.[1]?.toLowerCase() ?? null : null;
    return {
      id: String(r.id), kind: note?.startsWith("payment_cancel") ? "payment_cancel" : String(r.kind ?? ""), amount: big(r.amount_minor), direction: 1 as 1 | -1,
      balanceAfter: big(r.balance_after_minor), note, invoiceNumber: ref ? invoiceNumbers.get(ref) ?? null : null,
      createdAt: String(r.created_at ?? ""),
    };
  });
  for (let i = out.length - 1; i >= 0; i--) {
    const before = i + 1 < out.length ? out[i + 1].balanceAfter : 0n;
    const diff = out[i].balanceAfter - before;
    if (diff === out[i].amount && diff !== 0n) out[i].direction = 1;
    else if (diff === -out[i].amount && diff !== 0n) out[i].direction = -1;
    else out[i].direction = PAYMENT_KINDS.has(out[i].kind) || out[i].kind === "credit_note" ? -1 : 1;
  }
  return out;
}

async function loadInvoiceHeads(sb: SupabaseClient, ctx: ShopContext, contactId: string, kind: "sales" | "purchase") {
  const rows: Array<Record<string, unknown>> = [];
  for (let page = 0; page < STATEMENT_MAX_PAGES; page++) {
    const start = page * STATEMENT_PAGE_SIZE;
    const { data, error } = await sb.from("v_invoices_safe")
      .select("id, number, kind, issue_date, created_at, total_minor, paid_minor")
      .eq("org_id", ctx.orgId).eq("contact_id", contactId).eq("currency", ctx.currency)
      .eq("status", "posted").eq("kind", kind)
      .order("created_at", { ascending: false }).order("id", { ascending: false })
      .range(start, start + STATEMENT_PAGE_SIZE - 1);
    if (error) fail("تعذر تحميل فواتير كشف الحساب", error.message);
    const got = (data ?? []) as Array<Record<string, unknown>>;
    rows.push(...got);
    if (got.length < STATEMENT_PAGE_SIZE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

async function loadLinesFor(sb: SupabaseClient, ctx: ShopContext, ids: string[]): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  // A chunk of 100 invoices can hold more than one response page of lines: page inside it too.
  for (let page = 0; ; page++) {
    const start = page * STATEMENT_PAGE_SIZE;
    const { data, error } = await sb.from("invoice_lines")
      .select("id, invoice_id, qty_milli::text, unit_minor::text, discount_bp, tax_bp, products(name)")
      .in("invoice_id", ids).eq("org_id", ctx.orgId)
      .order("invoice_id").order("id")
      .range(start, start + STATEMENT_PAGE_SIZE - 1);
    if (error) fail("تعذر تحميل أصناف كشف الحساب", error.message);
    const got = (data ?? []) as Array<Record<string, unknown>>;
    rows.push(...got);
    if (got.length < STATEMENT_PAGE_SIZE) return rows;
  }
}

async function loadReturnsFor(sb: SupabaseClient, ctx: ShopContext, ids: string[], kind: "sales" | "purchase"): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  for (let page = 0; ; page++) {
    const start = page * STATEMENT_PAGE_SIZE;
    const { data, error } = await sb.from(kind === "sales" ? "sales_returns" : "purchase_returns")
      .select(`invoice_id, number, return_date, total_minor::text, refund_minor::text, credit_minor:${kind === "sales" ? "credit_minor" : "debit_minor"}::text`)
      .in("invoice_id", ids).eq("org_id", ctx.orgId)
      .order("created_at").order("number")
      .range(start, start + STATEMENT_PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const got = (data ?? []) as Array<Record<string, unknown>>;
    rows.push(...got);
    if (got.length < STATEMENT_PAGE_SIZE) return rows;
  }
}

export async function loadStatement(sb: SupabaseClient, ctx: ShopContext, contactId: string, side: StatementSide): Promise<Statement> {
  if (!contactId) fail("اختر الزبون أو المورد");
  const kind = side === "receivable" ? "sales" : "purchase";

  // The ledger is a bonus: if it cannot be read the invoices still show.
  const loadLedger = async (): Promise<{ data: unknown; error: { message: string } | null }> => {
    try {
      const r = await sb.rpc("get_contact_statement", { p_org: ctx.orgId, p_contact: contactId, p_side: side, p_currency: ctx.currency });
      return { data: r.data, error: r.error ? { message: r.error.message } : null };
    } catch (e) {
      return { data: null, error: { message: e instanceof Error ? e.message : String(e) } };
    }
  };
  // What is left on each invoice; a server without it leaves the figures as they were at the invoice.
  const loadRooms = async (): Promise<Record<string, unknown>> => {
    try {
      const r = await sb.rpc("contact_invoice_rooms", { p_org: ctx.orgId, p_contact: contactId, p_side: side, p_currency: ctx.currency });
      return !r.error && r.data && typeof r.data === "object" && !Array.isArray(r.data) ? r.data as Record<string, unknown> : {};
    } catch { return {}; }
  };
  const [heads, ledger, rooms] = await Promise.all([loadInvoiceHeads(sb, ctx, contactId, kind), loadLedger(), loadRooms()]);

  const ids = heads.rows.map((r) => String(r.id));
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += STATEMENT_ID_CHUNK) chunks.push(ids.slice(i, i + STATEMENT_ID_CHUNK));
  const byInvoice = new Map<string, StatementLine[]>();
  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const chunk = chunks[next++];
      for (const l of await loadLinesFor(sb, ctx, chunk)) {
        const prod = (Array.isArray(l.products) ? l.products[0] : l.products) as { name?: string } | null;
        const line = {
          name: prod?.name ?? "صنف", qtyMilli: big(l.qty_milli), unitMinor: big(l.unit_minor),
          discountBp: Number(l.discount_bp ?? 0), taxBp: Number(l.tax_bp ?? 0),
        };
        const key = String(l.invoice_id);
        const list = byInvoice.get(key) ?? [];
        list.push({ ...line, total: statementLineTotal(line) });
        byInvoice.set(key, list);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LINE_CONCURRENCY, chunks.length) }, worker));

  // If the returns cannot be read the statement still shows (flagged).
  const returnsBy = new Map<string, StatementReturn[]>();
  let returnsFailed = false;
  try {
    for (const chunk of chunks) {
      for (const r of await loadReturnsFor(sb, ctx, chunk, kind)) {
        const key = String(r.invoice_id);
        const list = returnsBy.get(key) ?? [];
        list.push({ number: String(r.number ?? ""), date: String(r.return_date ?? "").slice(0, 10), total: big(r.total_minor), refund: big(r.refund_minor), credit: big(r.credit_minor) });
        returnsBy.set(key, list);
      }
    }
  } catch { returnsBy.clear(); returnsFailed = true; }

  const invoices: StatementInvoice[] = heads.rows.map((r) => ({
    id: String(r.id), number: String(r.number ?? ""), kind: (r.kind as "sales" | "purchase") ?? kind,
    date: String(r.issue_date ?? r.created_at ?? "").slice(0, 10), createdAt: String(r.created_at ?? ""),
    total: big(r.total_minor), paid: big(r.paid_minor), lines: byInvoice.get(String(r.id)) ?? [],
    returns: returnsBy.get(String(r.id)) ?? [],
    ...(typeof rooms[String(r.id)] === "string" ? { left: big(rooms[String(r.id)]) } : {}),
  }));

  let movements: StatementMovement[] = [];
  let movementsFailed = false;
  if (ledger.error || !Array.isArray(ledger.data)) movementsFailed = true;
  else {
    try {
      movements = mapMovements(ledger.data as RawMovement[], new Map(invoices.map((i) => [i.id.toLowerCase(), i.number])));
    } catch { movements = []; movementsFailed = true; }
  }

  if (movements.some((m) => m.note?.startsWith("fx_revaluation"))) for (const i of invoices) i.revalued = true;
  const sums = sumInvoices(invoices);
  let paid = sums.paid, balance = sums.remaining, opening = 0n;
  if (movements.length) {
    balance = movements[0].balanceAfter;
    paid = movements.filter((m) => PAYMENT_KINDS.has(m.kind)).reduce((t, m) => t + m.amount, 0n)
      - movements.filter((m) => m.kind === "payment_cancel").reduce((t, m) => t + m.amount, 0n);
    opening = movements.filter((m) => m.kind === "opening_balance").reduce((t, m) => (m.direction === 1 ? t + m.amount : t - m.amount), 0n);
  }
  return {
    invoices, movements, totals: { invoiced: sums.invoiced, paid, balance, opening, returned: sums.returned },
    movementsFailed, truncated: heads.truncated, returnsFailed,
  };
}

/* ---------------- نص المشاركة ---------------- */
export type StatementTextInput = {
  shop: string;
  contactName: string;
  side: StatementSide;
  currency: string;
  decimals: number;
  invoices: StatementInvoice[];
  totals: StatementTotals;
  /** Payments after the sale are listed when given. */
  movements?: StatementMovement[];
  /** e.g. "آخر 30 يوماً" when the list is filtered. */
  periodLabel?: string;
  /** Dollar-linked customer: what is owed at today's rate, instead of the booked balance. */
  dueToday?: bigint | null;
  now?: Date;
};

export function statementText(s: StatementTextInput): string {
  const m = (v: bigint) => formatMinor(v, s.decimals);
  const c = s.currency;
  const rule = "------------------------";
  const now = s.now ?? new Date();
  const sales = s.side === "receivable";
  const out = [
    s.shop,
    `كشف حساب ${sales ? "الزبون" : "المورد"}: ${s.contactName}`,
    `تاريخ الكشف: ${arabicDate(now)}  ${clock(now)}`,
  ];
  if (s.periodLabel) out.push(`الفترة: ${s.periodLabel}`);
  out.push(rule);

  // Oldest first reads like a ledger.
  const list = [...s.invoices].reverse();
  if (!list.length) out.push(sales ? "لا فواتير بيع" : "لا فواتير شراء");
  for (const inv of list) {
    out.push(`${sales ? "فاتورة بيع" : "فاتورة شراء"} ${inv.number} — ${arabicDate(parseIssueDate(inv.date))}`);
    for (const l of inv.lines) out.push(`  ${l.name} × ${qtyText(l.qtyMilli)} @ ${m(l.unitMinor)} = ${m(l.total)}`);
    out.push(`  المجموع: ${m(inv.total)} ${c}`);
    out.push(`  المدفوع: ${m(inv.paid + paidLater(inv))} ${c}`);
    for (const r of inv.returns ?? []) {
      out.push(`  مرتجع ${r.number} — ${arabicDate(parseIssueDate(r.date))}: ${m(r.total)} ${c}`);
    }
    out.push(`  الباقي: ${m(invoiceRemaining(inv))} ${c}`);
    out.push(rule);
  }

  const later = (s.movements ?? []).filter((x) => PAYMENT_KINDS.has(x.kind) || x.kind === "credit_note" || x.kind === "payment_cancel");
  if (later.length) {
    out.push("الدفعات:");
    for (const x of [...later].reverse()) {
      const d = new Date(x.createdAt);
      out.push(`  ${arabicDate(d)}  ${movementLabel(x.kind)}: ${m(x.amount)} ${c}`);
    }
    out.push(rule);
  }

  const sums = sumInvoices(s.invoices);
  out.push(`عدد الفواتير: ${s.invoices.length}`);
  out.push(`إجمالي الفواتير: ${m(sums.invoiced)} ${c}`);
  if (sums.returned > 0n) out.push(`إجمالي المرتجع: ${m(sums.returned)} ${c}`);
  if (s.totals.opening !== 0n) out.push(`رصيد افتتاحي: ${m(s.totals.opening)} ${c}`);
  if (s.periodLabel) out.push(`المدفوع على هذه الفواتير: ${m(sums.paid)} ${c}`);
  else out.push(`إجمالي المدفوع: ${m(s.totals.paid)} ${c}`);
  const balance = s.dueToday ?? s.totals.balance;
  if (balance !== s.totals.balance) out.push(`فرق سعر الصرف: ${m(balance - s.totals.balance)} ${c}`);
  out.push(`${sales ? "الرصيد المتبقي عليكم" : "الرصيد المتبقي لكم"}: ${m(balance)} ${c}`);
  out.push(rule);
  out.push("شكراً لتعاملكم");
  out.push("تم إنشاء الكشف ببرنامج سما المحاسبي");
  return out.join("\n");
}
