// The three financial statements from the general ledger totals (get_financial_summary):
// profit and loss for a period, the balance sheet and the trial balance at a date. Exact
// arithmetic on BigInt minor units; nothing is rounded. One currency at a time (the shop's).

export type LedgerAccount = { code: string; name: string; type: string; currency: string; debit: bigint; credit: bigint };
export type Row = { code: string; name: string; amount: bigint };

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
      code: String(o.code ?? ""), name: String(o.name ?? ""), type: String(o.type ?? ""), currency: String(o.currency ?? ""),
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

export function profitAndLoss(accs: LedgerAccount[], currency: string): ProfitAndLoss {
  const a = of(accs, currency);
  const revenue = nonZero(a.filter((x) => x.type === "revenue").map((x) => ({ code: x.code, name: x.name, amount: x.credit - x.debit })));
  const cogs = a.filter((x) => x.type === "expense" && x.code === COGS_CODE).reduce((t, x) => t + x.debit - x.credit, 0n);
  const expenses = nonZero(a.filter((x) => x.type === "expense" && x.code !== COGS_CODE).map((x) => ({ code: x.code, name: x.name, amount: x.debit - x.credit })));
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
    .map((x) => ({ code: x.code, name: x.name, amount: debitNormal ? x.debit - x.credit : x.credit - x.debit })));
  const assets = side("asset", true);
  const liabilities = side("liability", false);
  const equity = side("equity", false);
  const earnings = profitAndLoss(accs, currency).net;
  const assetsTotal = sum(assets), liabilitiesTotal = sum(liabilities), equityTotal = sum(equity);
  const difference = assetsTotal - (liabilitiesTotal + equityTotal + earnings);
  return { assets, assetsTotal, liabilities, liabilitiesTotal, equity, equityTotal, earnings, balanced: difference === 0n, difference };
}

export type TrialRow = { code: string; name: string; type: string; debit: bigint; credit: bigint };
export type TrialBalance = { rows: TrialRow[]; debitTotal: bigint; creditTotal: bigint; balanced: boolean };

/** Each account's net balance on its own side; total debits must equal total credits. */
export function trialBalance(accs: LedgerAccount[], currency: string): TrialBalance {
  const rows = of(accs, currency)
    .map((x) => {
      const net = x.debit - x.credit;
      return { code: x.code, name: x.name, type: x.type, debit: net > 0n ? net : 0n, credit: net < 0n ? -net : 0n };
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
