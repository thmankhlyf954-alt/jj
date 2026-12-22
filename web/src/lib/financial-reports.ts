// The financial statements from the general ledger totals (get_financial_summary):
// profit and loss for a period, the balance sheet and the trial balance at a date. Exact
// arithmetic on BigInt minor units; nothing is rounded. One currency at a time (the shop's).

import { convertMinor, normalizeRate } from "./fx.ts";

export type LedgerAccount = { /** The account's id, to open its statement; empty from an older server. */ id: string; code: string; name: string; type: string; currency: string; debit: bigint; credit: bigint };
export type Row = { id: string; code: string; name: string; amount: bigint };

const DIGITS = /^-?\d+$/;
const big = (v: unknown): bigint => {
  const s = String(v ?? "0").trim();
  if (!DIGITS.test(s)) throw new Error("مبلغ غير صالح في التقرير");
  return BigInt(s);
};

/** Parses the `accounts` array of get_financial_summary. A missing list or a bad amount is refused,
 * never shown as zeros that would look "balanced". */
export function parseLedger(raw: unknown): LedgerAccount[] {
  const list = (raw as { accounts?: unknown } | null)?.accounts;
  if (!Array.isArray(list)) throw new Error("ملخص الدفتر غير صالح");
  return list.map((r) => {
    const o = r as Record<string, unknown>;
    return {
      id: String(o.account_id ?? ""), code: String(o.code ?? ""), name: String(o.name ?? ""), type: String(o.type ?? ""), currency: String(o.currency ?? ""),
      debit: big(o.debit), credit: big(o.credit),
    };
  });
}

const of = (accs: LedgerAccount[], currency: string) => accs.filter((a) => a.currency.toUpperCase() === currency.toUpperCase());
const sum = (rows: Row[]) => rows.reduce((t, r) => t + r.amount, 0n);
const nonZero = (rows: Row[]) => rows.filter((r) => r.amount !== 0n);

/** Cost of goods sold is the expense account 5000; other expense accounts are operating expenses. */
export const COGS_CODE = "5000";

export type ProfitAndLoss = {
  revenue: Row[]; revenueTotal: bigint;
  cogs: bigint; grossProfit: bigint;
  expenses: Row[]; expensesTotal: bigint;
  net: bigint;
};

/** `usd`: also keep an account that nets to zero here but not in dollars, so the dollar lines add up to their totals. */
export function profitAndLoss(accs: LedgerAccount[], currency: string, usd: UsdByCode | null = null): ProfitAndLoss {
  const a = of(accs, currency);
  const shown = (rows: Row[]) => rows.filter((r) => r.amount !== 0n || (usd?.get(r.code) ?? 0n) !== 0n);
  const revenue = shown(a.filter((x) => x.type === "revenue").map((x) => ({ id: x.id, code: x.code, name: x.name, amount: x.credit - x.debit })));
  const cogs = a.filter((x) => x.type === "expense" && x.code === COGS_CODE).reduce((t, x) => t + x.debit - x.credit, 0n);
  const expenses = shown(a.filter((x) => x.type === "expense" && x.code !== COGS_CODE).map((x) => ({ id: x.id, code: x.code, name: x.name, amount: x.debit - x.credit })));
  const revenueTotal = sum(revenue);
  const expensesTotal = sum(expenses);
  const grossProfit = revenueTotal - cogs;
  return { revenue, revenueTotal, cogs, grossProfit, expenses, expensesTotal, net: grossProfit - expensesTotal };
}

export type BalanceSheet = {
  assets: Row[]; assetsTotal: bigint;
  liabilities: Row[]; liabilitiesTotal: bigint;
  equity: Row[]; equityTotal: bigint;
  /** Profit not yet closed into equity: all revenue minus all expenses up to the date. */
  earnings: bigint;
  /** Assets = liabilities + equity + earnings; anything else means the ledger is broken. */
  balanced: boolean;
  difference: bigint;
};

export function balanceSheet(accs: LedgerAccount[], currency: string): BalanceSheet {
  const a = of(accs, currency);
  const side = (type: string, debitNormal: boolean) => nonZero(a.filter((x) => x.type === type)
    .map((x) => ({ id: x.id, code: x.code, name: x.name, amount: debitNormal ? x.debit - x.credit : x.credit - x.debit })));
  const assets = side("asset", true);
  const liabilities = side("liability", false);
  const equity = side("equity", false);
  const earnings = profitAndLoss(accs, currency).net;
  const assetsTotal = sum(assets), liabilitiesTotal = sum(liabilities), equityTotal = sum(equity);
  const difference = assetsTotal - (liabilitiesTotal + equityTotal + earnings);
  return { assets, assetsTotal, liabilities, liabilitiesTotal, equity, equityTotal, earnings, balanced: difference === 0n, difference };
}

export type TrialRow = { id: string; code: string; name: string; type: string; debit: bigint; credit: bigint };
export type TrialBalance = { rows: TrialRow[]; debitTotal: bigint; creditTotal: bigint; balanced: boolean };

/** Each account's net balance on its own side; total debits must equal total credits. */
export function trialBalance(accs: LedgerAccount[], currency: string): TrialBalance {
  const rows = of(accs, currency)
    .map((x) => {
      const net = x.debit - x.credit;
      return { id: x.id, code: x.code, name: x.name, type: x.type, debit: net > 0n ? net : 0n, credit: net < 0n ? -net : 0n };
    })
    .filter((r) => r.debit !== 0n || r.credit !== 0n)
    .sort((p, q) => (p.code < q.code ? -1 : p.code > q.code ? 1 : 0));
  const debitTotal = rows.reduce((t, r) => t + r.debit, 0n);
  const creditTotal = rows.reduce((t, r) => t + r.credit, 0n);
  return { rows, debitTotal, creditTotal, balanced: debitTotal === creditTotal };
}

export type Period = "today" | "month" | "year" | "custom";

/** The date range of a period, in local dates (YYYY-MM-DD). */
export function periodRange(p: Period, today: string, custom?: { from: string; to: string }): { from: string; to: string } {
  if (p === "custom" && custom) return custom;
  if (p === "today") return { from: today, to: today };
  if (p === "month") return { from: `${today.slice(0, 7)}-01`, to: today };
  return { from: `${today.slice(0, 4)}-01-01`, to: today };
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const utc = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** The period to compare with: yesterday, the same days of last month or last year, or the days just before a chosen range. */
export function previousRange(p: Period, range: { from: string; to: string }): { from: string; to: string } {
  const back = (iso: string, months: number) => {
    const [y, m, d] = iso.split("-").map(Number);
    const last = new Date(Date.UTC(y, m - months, 0)).getUTCDate(); // last day of the target month
    return isoDay(Date.UTC(y, m - 1 - months, Math.min(d, last)));
  };
  if (p === "month") return { from: back(range.from, 1), to: back(range.to, 1) };
  if (p === "year") return { from: back(range.from, 12), to: back(range.to, 12) };
  const len = utc(range.to) - utc(range.from);
  const to = utc(range.from) - 86_400_000;
  return { from: isoDay(to - len), to: isoDay(to) };
}

/* ---------------- Dollars at each day's rate (get_profit_loss_usd, 0090) ---------------- */
/** Dollar cents by account code, or null when some entry has no saved rate: a partial total is never shown. */
export type UsdByCode = Map<string, bigint>;

export function parseUsd(raw: unknown): UsdByCode | null {
  const r = raw as { unrated?: unknown; accounts?: unknown } | null;
  if (!r || !Array.isArray(r.accounts) || !r.accounts.length || big(r.unrated) !== 0n) return null;
  return new Map(r.accounts.map((x) => { const o = x as Record<string, unknown>; return [String(o.code ?? ""), big(o.usd_minor)]; }));
}

export type ProfitUsd = { of: (code: string) => bigint; revenueTotal: bigint; cogs: bigint; grossProfit: bigint; expensesTotal: bigint; net: bigint };

/** The same statement in dollar cents; its totals are the sums of the lines shown. */
export function profitUsd(pl: ProfitAndLoss, usd: UsdByCode | null): ProfitUsd | null {
  if (!usd) return null;
  const of = (code: string) => usd.get(code) ?? 0n;
  const total = (rows: Row[]) => rows.reduce((t, r) => t + of(r.code), 0n);
  const revenueTotal = total(pl.revenue), cogs = of(COGS_CODE), expensesTotal = total(pl.expenses);
  const grossProfit = revenueTotal - cogs;
  return { of, revenueTotal, cogs, grossProfit, expensesTotal, net: grossProfit - expensesTotal };
}

/* ---------------- Cash flow (get_cash_flow, 0090) ---------------- */
export const CASH_KINDS = ["sales", "collections", "purchase_returns", "other_income", "purchases", "supplier_payments", "expenses", "sales_returns", "owner", "count", "other"] as const;
export type CashKind = (typeof CASH_KINDS)[number];
export type CashGroup = { kind: CashKind; operations: number; amount: bigint; usd: bigint | null };
export type CashFlow = {
  opening: bigint; closing: bigint;
  moneyIn: CashGroup[]; moneyOut: CashGroup[]; inTotal: bigint; outTotal: bigint;
  /** Every operation has a dollar rate; otherwise no saved dollar value is given at all. */
  rated: boolean;
  /** opening + in - out = closing. */
  balanced: boolean; difference: bigint;
};

export function parseCashFlow(raw: unknown): CashFlow {
  const r = raw as Record<string, unknown> | null;
  if (!r || !Array.isArray(r.groups) || r.opening_minor === undefined || r.closing_minor === undefined) throw new Error("حركة الصندوق غير صالحة");
  const moneyIn: CashGroup[] = [], moneyOut: CashGroup[] = [];
  const rated = big(r.unrated) === 0n;
  for (const x of r.groups) {
    const g = x as Record<string, unknown>;
    const kind = (CASH_KINDS as readonly string[]).includes(String(g.kind)) ? (String(g.kind) as CashKind) : "other";
    const usd = (v: unknown) => (!rated || v === null || v === undefined ? null : big(v));
    const operations = Number(g.operations) || 0;
    const cashIn = big(g.in_minor), cashOut = big(g.out_minor);
    if (cashIn > 0n) moneyIn.push({ kind, operations, amount: cashIn, usd: usd(g.in_usd_minor) });
    if (cashOut > 0n) moneyOut.push({ kind, operations, amount: cashOut, usd: usd(g.out_usd_minor) });
  }
  const largest = (a: CashGroup, b: CashGroup) => (a.amount === b.amount ? 0 : a.amount > b.amount ? -1 : 1);
  moneyIn.sort(largest); moneyOut.sort(largest);
  const add = (l: CashGroup[]) => l.reduce((t, g) => t + g.amount, 0n);
  const opening = big(r.opening_minor), closing = big(r.closing_minor), inTotal = add(moneyIn), outTotal = add(moneyOut);
  const difference = opening + inTotal - outTotal - closing;
  return { opening, closing, moneyIn, moneyOut, inTotal, outTotal, rated, balanced: difference === 0n, difference };
}

/* ---------------- One account's statement (get_account_statement, 0090) ---------------- */
export type StatementLine = { id: string; date: string; at: string; memo: string; debit: bigint; credit: bigint; balance: bigint };
export type AccountStatement = { code: string; name: string; opening: bigint; closing: bigint; debit: bigint; credit: bigint; total: number; lines: StatementLine[] };

/** Balances read the way the account is normally kept: what is owed or earned is positive for liability, equity and income accounts. */
export function parseAccountStatement(raw: unknown): AccountStatement {
  const r = raw as Record<string, unknown> | null;
  if (!r || !Array.isArray(r.lines)) throw new Error("كشف الحساب غير صالح");
  const flip = ["liability", "equity", "revenue"].includes(String(r.type)) ? -1n : 1n;
  return {
    code: String(r.code ?? ""), name: String(r.name ?? ""),
    opening: big(r.opening_minor) * flip, closing: big(r.closing_minor) * flip, debit: big(r.debit_minor), credit: big(r.credit_minor), total: Number(r.total) || 0,
    lines: r.lines.map((x) => {
      const o = x as Record<string, unknown>;
      return {
        id: String(o.id ?? ""), date: String(o.date ?? "").slice(0, 10), at: String(o.at ?? ""), memo: String(o.memo ?? ""),
        debit: big(o.debit_minor), credit: big(o.credit_minor), balance: big(o.balance_minor) * flip,
      };
    }),
  };
}

/** A report as plain text for WhatsApp: a title, then label and amount lines. */
export function reportText(title: string, period: string, lines: Array<[string, bigint] | null>, amount: (v: bigint) => string): string {
  return [title, period, "", ...lines.map((l) => (l ? `${l[0]}: ${amount(l[1])}` : "------------------------"))].join("\n");
}

/** The server names its own entries in English; the Arabic screen reads them in Arabic. A memo typed by a person is left as it is. */
const MEMO_AR: Array<[RegExp, string]> = [
  [/^Sales invoice (.+)$/, "فاتورة بيع $1"], [/^Cash sale receipt - (.+)$/, "قبض فاتورة $1"],
  [/^Purchase invoice (.+)$/, "فاتورة شراء $1"], [/^Cash purchase payment - (.+)$/, "دفع فاتورة شراء $1"],
  [/^Sales return (\S+) of (.+)$/, "مرتجع بيع $1 من $2"], [/^Purchase return (\S+) of (.+)$/, "مرتجع شراء $1 من $2"],
  [/^Customer receipt - (.+)$/, "دفعة من الزبون $1"], [/^Supplier payment - (.+)$/, "دفعة للمورد $1"],
  [/^Purchase cancelled (.+)$/, "إلغاء شراء $1"], [/^Purchase payment cancelled (.+)$/, "استرداد دفعة شراء $1"], [/^Payment cancelled$/, "إلغاء دفعة"],
  [/^Owner funds a purchase$/, "شراء من مال المالك"], [/^Owner funds returned (.+)$/, "إعادة مال المالك $1"],
  [/^Opening balance - (.+)$/, "رصيد افتتاحي: $1"], [/^Opening stock$/, "بضاعة أول المدة"],
  [/^Inventory adjustment: Switch to lira$/, "تحويل المحل إلى الليرة"], [/^Inventory adjustment: (.+)$/, "تسوية مخزون: $1"],
  [/^Exchange revaluation of customer debt$/, "فرق صرف على دين زبون"], [/^Internal cashbox transfer: (.+)$/, "نقل بين الصناديق: $1"],
  [/^Reversal of .+$/, "قيد عكسي"],
];
export function memoText(memo: string, lang: "ar" | "en"): string {
  if (lang === "ar") for (const [re, ar] of MEMO_AR) if (re.test(memo)) return memo.replace(re, ar);
  return memo;
}

/* ---------------- Dollars at the rate of the report's date (0091) ---------------- */
export const dayBefore = (iso: string): string => isoDay(utc(iso) - 86_400_000);

/** This currency's rate in a get_exchange_rates reply; null in a dollar shop or when none was saved by that day. */
export function rateFor(raw: unknown, currency: string): string | null {
  const row = Array.isArray(raw) ? (raw as Array<{ quote?: unknown; rate?: unknown }>).find((r) => String(r?.quote ?? "").toUpperCase() === currency.toUpperCase()) : undefined;
  if (!row) return null;
  try { return normalizeRate(String(row.rate)); } catch { return null; }
}

/** Dollar cents of a balance at a saved rate; null without one. */
export function usdAt(minor: bigint, currency: string, decimals: number, rate: string | null): bigint | null {
  if (!rate || currency.toUpperCase() === "USD") return null;
  return convertMinor(minor, currency, "USD", { local: currency.toUpperCase(), rate }, { USD: 2, [currency.toUpperCase()]: decimals });
}
