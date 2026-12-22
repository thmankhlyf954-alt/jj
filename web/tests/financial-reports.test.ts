import { test } from "node:test";
import assert from "node:assert/strict";
import {
  balanceSheet, memoText, parseAccountStatement, parseCashFlow, parseLedger, parseUsd, periodRange, previousRange, profitAndLoss, profitUsd, reportText, trialBalance, dayBefore, rateFor, usdAt } from "../src/lib/financial-reports.ts";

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
  assert.deepEqual(tb.rows.find((r) => r.code === "2100"), { id: "", code: "2100", name: "الذمم الدائنة", type: "liability", debit: 0n, credit: 25000n });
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

test("the period before: same days of last month or year, month ends included", () => {
  assert.deepEqual(previousRange("today", { from: "2026-03-01", to: "2026-03-01" }), { from: "2026-02-28", to: "2026-02-28" });
  assert.deepEqual(previousRange("month", { from: "2026-03-01", to: "2026-03-31" }), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(previousRange("month", { from: "2026-01-01", to: "2026-01-15" }), { from: "2025-12-01", to: "2025-12-15" });
  assert.deepEqual(previousRange("year", { from: "2028-01-01", to: "2028-02-29" }), { from: "2027-01-01", to: "2027-02-28" });
  assert.deepEqual(previousRange("custom", { from: "2026-03-10", to: "2026-03-14" }), { from: "2026-03-05", to: "2026-03-09" });
});

test("dollars at each day's rate: totals are the sums of the lines; a missing rate hides them all", () => {
  const pl = profitAndLoss(parseLedger(raw), "USD");
  const reply = { unrated: 0, accounts: [{ code: "4000", usd_minor: "680" }, { code: "5000", usd_minor: "350" }, { code: "6000", usd_minor: "70" }] };
  const usd = profitUsd(pl, parseUsd(reply))!;
  assert.deepEqual([usd.revenueTotal, usd.grossProfit, usd.net], [680n, 330n, 260n]);
  assert.equal(parseUsd({ ...reply, unrated: 2 }), null);
  assert.equal(parseUsd({ unrated: 0, accounts: [] }), null);
  assert.equal(parseUsd(null), null);
  assert.equal(profitUsd(pl, null), null);
});

test("cash flow: in and out by source, largest first, and it must add up", () => {
  const g = (kind: string, i: string, o: string) => ({ kind, operations: 1, in_minor: i, out_minor: o, in_usd_minor: null, out_usd_minor: "5" });
  const flow = { opening_minor: "100", closing_minor: "160", unrated: 0, groups: [g("collections", "20", "0"), g("sales", "90", "0"), g("purchases", "10", "50"), g("new-kind", "0", "10")] };
  const c = parseCashFlow(flow);
  assert.deepEqual(c.moneyIn.map((x) => x.kind), ["sales", "collections", "purchases"]);
  assert.deepEqual(c.moneyOut.map((x) => [x.kind, x.amount, x.usd]), [["purchases", 50n, 5n], ["other", 10n, 5n]]);
  assert.equal(c.balanced, true);
  assert.equal(parseCashFlow({ ...flow, closing_minor: "161" }).difference, -1n);
  assert.throws(() => parseCashFlow(null));
  assert.throws(() => parseCashFlow({ groups: [] }));
});

test("account statement: what is owed reads positive for a supplier account", () => {
  const line = { id: "7", date: "2026-05-01", at: "2026-05-01T10:00:00Z", memo: "x", debit_minor: "0", credit_minor: "30", balance_minor: "-80" };
  const s = parseAccountStatement({ code: "2100", name: "الموردون", type: "liability", opening_minor: "-50", closing_minor: "-80", debit_minor: "0", credit_minor: "30", total: 1, lines: [line] });
  assert.deepEqual([s.opening, s.closing, s.lines[0].balance, s.lines[0].credit], [50n, 80n, 80n, 30n]);
  assert.throws(() => parseAccountStatement({}));
});

test("the server's memos are read in Arabic; typed ones stay", () => {
  assert.equal(memoText("Sales return R2026-000001 of S2026-000007", "ar"), "مرتجع بيع R2026-000001 من S2026-000007");
  assert.equal(memoText("Inventory adjustment: تالف", "ar"), "تسوية مخزون: تالف");
  assert.equal(memoText("إيجار المحل", "ar"), "إيجار المحل");
  assert.equal(memoText("Opening stock", "en"), "Opening stock");
});

test("a report as text", () => {
  assert.equal(reportText("T", "P", [["a", 1n], null, ["b", -2n]], (v) => `${v}!`), "T\nP\n\na: 1!\n------------------------\nb: -2!");
});

test("an operation without a rate: no saved dollar value is mixed with today's", () => {
  const c = parseCashFlow({ opening_minor: "0", closing_minor: "5", unrated: 1, groups: [{ kind: "sales", operations: 1, in_minor: "5", out_minor: "0", in_usd_minor: "9", out_usd_minor: "0" }] });
  assert.equal(c.rated, false);
  assert.equal(c.moneyIn[0].usd, null);
});

test("an account that is zero in pounds but not in dollars stays, so the dollar lines add up", () => {
  const usd = parseUsd({ unrated: 0, accounts: [{ code: "4000", usd_minor: "200" }, { code: "6000", usd_minor: "5" }] });
  const accs = parseLedger({ accounts: [
    { code: "4000", name: "s", type: "revenue", currency: "SYP", debit: "40000", credit: "40000" },
    { code: "6000", name: "e", type: "expense", currency: "SYP", debit: "1000", credit: "0" }] });
  assert.equal(profitAndLoss(accs, "SYP").revenue.length, 0);
  const pl = profitAndLoss(accs, "SYP", usd);
  assert.equal(pl.revenue.length, 1);
  assert.equal(profitUsd(pl, usd)!.net, 195n);
});

test("a past balance in dollars uses the rate saved for its date", () => {
  const reply = [{ quote: "TRY", rate: "40" }, { quote: "SYP", rate: "100.50" }];
  assert.equal(rateFor(reply, "syp"), "100.5");
  assert.equal(rateFor([], "SYP"), null);
  assert.equal(rateFor(null, "SYP"), null);
  assert.equal(usdAt(173300n, "SYP", 2, "100"), 1733n);
  assert.equal(usdAt(-173300n, "SYP", 2, "100"), -1733n);
  assert.equal(usdAt(5n, "SYP", 2, null), null);
  assert.equal(usdAt(5n, "USD", 2, "100"), null);
  assert.equal(dayBefore("2026-03-01"), "2026-02-28");
});
