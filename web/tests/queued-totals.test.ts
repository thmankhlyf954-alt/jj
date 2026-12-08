import { test } from "node:test";
import assert from "node:assert/strict";
import { queuedTotals, type OutboxItem } from "../src/lib/outbox.ts";
import { withQueuedToday, type TodayFigures } from "../src/lib/shop.ts";

const common = { orgId: "o", branchId: "b", currency: "SYP", cashboxId: "cb", createdAt: 1, attempts: 0 };
const DAY = "2026-12-08";
const sale = (key: string, total: string, paid: string, date = DAY, status: "pending" | "failed" = "pending"): OutboxItem => ({
  ...common, key, date, status, op: "trade", kind: "sales", contactId: "c1", lines: [{ product_id: "p", qty_milli: "1000", unit_minor: total, name: "X" }], totalMinor: total, paidMinor: paid,
} as unknown as OutboxItem);
const buy = (key: string, total: string, paid: string): OutboxItem => ({ ...(sale(key, total, paid) as object), kind: "purchase" } as OutboxItem);
const expense = (key: string, amount: string): OutboxItem => ({ ...common, key, date: DAY, status: "pending", op: "expense", amountMinor: amount, memo: "rent" } as unknown as OutboxItem);
const pay = (key: string, side: "receivable" | "payable", amount: string, date = DAY): OutboxItem => ({
  ...common, key, date, status: "pending", op: "payment", side, contactId: "c1", contactName: "A", amountMinor: amount,
} as unknown as OutboxItem);

test("queued sales, purchases, expenses and payments add up to the right figures", () => {
  const t = queuedTotals([
    sale("s1", "1000", "1000"), sale("s2", "500", "200"), sale("old", "300", "300", "2026-12-07"),
    buy("b1", "400", "100"), expense("e1", "50"), pay("p1", "receivable", "70"), pay("p2", "payable", "20", "2026-12-07"),
  ], "SYP", DAY);
  assert.equal(t.count, 7);
  assert.equal(t.sales, 1500n);
  assert.equal(t.salesCount, 2);
  // cash: +1000 +200 +300 −100 −50 +70 −20
  assert.equal(t.cash, 1400n);
  // today only: +1000 +200 −100 −50 +70
  assert.equal(t.cashToday, 1120n);
  assert.equal(t.cashInToday, 1270n);
  assert.equal(t.cashOutToday, 150n);
  assert.equal(t.owedToMe, 300n - 70n);
  assert.equal(t.iOwe, 300n - 20n);
});

test("refused operations and other currencies are not counted", () => {
  const usd = { ...(sale("u", "999", "999") as object), currency: "USD" } as OutboxItem;
  const t = queuedTotals([sale("f", "1000", "1000", DAY, "failed"), usd], "SYP", DAY);
  assert.equal(t.count, 0);
  assert.equal(t.cash, 0n);
  assert.equal(t.sales, 0n);
});

test("today's figures get the queued operations added and marked; nothing queued keeps them as they are", () => {
  const today: TodayFigures = { salesToday: 10n, salesCount: 1, cash: 100n, owedToMe: 5n, iOwe: 7n, lowStock: [], profit: null };
  assert.equal(withQueuedToday(today, queuedTotals([], "SYP", DAY)), today);
  assert.equal(withQueuedToday(null, queuedTotals([sale("s", "1", "1")], "SYP", DAY)), null);
  const shown = withQueuedToday(today, queuedTotals([sale("s", "500", "200")], "SYP", DAY))!;
  assert.equal(shown.salesToday, 510n);
  assert.equal(shown.salesCount, 2);
  assert.equal(shown.cash, 300n);
  assert.equal(shown.owedToMe, 305n);
  assert.equal(shown.iOwe, 7n);
  assert.equal(shown.queued, 1);
  assert.equal(today.cash, 100n, "the saved figures are not changed");
});
