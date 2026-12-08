import { test } from "node:test";
import assert from "node:assert/strict";
import { balanceSheet, parseLedger, periodRange, profitAndLoss, trialBalance } from "../src/lib/financial-reports.ts";

// A small shop's ledger in USD minor units (and one SYP row that must be ignored).
const raw = { accounts: [
  { code: "1000", name: "الصندوق", type: "asset", currency: "USD", debit: "150000", credit: "44000" },
  { code: "1100", name: "الذمم المدينة", type: "asset", currency: "USD", debit: "30000", credit: "10000" },
  { code: "1300", name: "المخزون", type: "asset", currency: "USD", debit: "60000", credit: "35000" },
  { code: "2100", name: "الذمم الدائنة", type: "liability", currency: "USD", debit: "20000", credit: "45000" },
  { code: "3000", name: "رأس المال", type: "equity", currency: "USD", debit: "0", credit: "100000" },
  { code: "4000", name: "المبيعات", type: "revenue", currency: "USD", debit: "2000", credit: "70000" },
  { code: "5000", name: "تكلفة البضاعة المباعة", type: "expense", currency: "USD", debit: "35000", credit: "0" },
  { code: "6000", name: "المصروفات", type: "expense", currency: "USD", debit: "7000", credit: "0" },
  { code: "1000", name: "الصندوق", type: "asset", currency: "SYP", debit: "999999", credit: "0" },
] };

test("profit and loss: revenue net of returns, cost of goods sold, expenses, net profit", () => {
  const pl = profitAndLoss(parseLedger(raw), "USD");
  assert.equal(pl.revenueTotal, 68000n);
  assert.equal(pl.cogs, 35000n);
  assert.equal(pl.grossProfit, 33000n);
  assert.equal(pl.expensesTotal, 7000n);
  assert.equal(pl.net, 26000n);
  assert.deepEqual(pl.expenses.map((r) => r.code), ["6000"]);
});

test("balance sheet: assets = liabilities + equity + profit not yet closed", () => {
  const bs = balanceSheet(parseLedger(raw), "USD");
  assert.equal(bs.assetsTotal, 106000n + 20000n + 25000n);
  assert.equal(bs.liabilitiesTotal, 25000n);
  assert.equal(bs.equityTotal, 100000n);
  assert.equal(bs.earnings, 26000n);
  assert.equal(bs.balanced, true);
  assert.equal(bs.difference, 0n);
});

test("a broken ledger is reported as such, with the exact difference", () => {
  const bad = { accounts: [...raw.accounts, { code: "1000", name: "x", type: "asset", currency: "USD", debit: "5", credit: "0" }] };
  const bs = balanceSheet(parseLedger(bad), "USD");
  assert.equal(bs.balanced, false);
  assert.equal(bs.difference, 5n);
  assert.equal(trialBalance(parseLedger(bad), "USD").balanced, false);
});

test("trial balance: each account on its own side, totals equal, other currencies apart", () => {
  const tb = trialBalance(parseLedger(raw), "USD");
  assert.equal(tb.debitTotal, tb.creditTotal);
  assert.equal(tb.balanced, true);
  assert.deepEqual(tb.rows.find((r) => r.code === "2100"), { code: "2100", name: "الذمم الدائنة", type: "liability", debit: 0n, credit: 25000n });
  assert.equal(trialBalance(parseLedger(raw), "SYP").debitTotal, 999999n);
});

test("totals beyond 2^53 stay exact", () => {
  const huge = { accounts: [
    { code: "1000", name: "c", type: "asset", currency: "USD", debit: "90071992547409930", credit: "0" },
    { code: "3000", name: "e", type: "equity", currency: "USD", debit: "0", credit: "90071992547409930" },
  ] };
  const bs = balanceSheet(parseLedger(huge), "USD");
  assert.equal(bs.assetsTotal, 90071992547409930n);
  assert.equal(bs.balanced, true);
});

test("a summary without its account list is refused, not shown as zeros", () => {
  assert.throws(() => parseLedger(null));
  assert.throws(() => parseLedger({ total_entries: 3 }));
  assert.deepEqual(parseLedger({ accounts: [] }), []);
});

test("amounts that are not whole numbers are refused, not guessed", () => {
  assert.throws(() => parseLedger({ accounts: [{ code: "1", name: "x", type: "asset", currency: "USD", debit: "1.5", credit: "0" }] }));
});

test("periods", () => {
  assert.deepEqual(periodRange("today", "2026-12-08"), { from: "2026-12-08", to: "2026-12-08" });
  assert.deepEqual(periodRange("month", "2026-12-08"), { from: "2026-12-01", to: "2026-12-08" });
  assert.deepEqual(periodRange("year", "2026-12-08"), { from: "2026-01-01", to: "2026-12-08" });
  assert.deepEqual(periodRange("custom", "2026-12-08", { from: "2026-03-01", to: "2026-03-31" }), { from: "2026-03-01", to: "2026-03-31" });
});
