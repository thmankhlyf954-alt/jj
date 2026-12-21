import { test } from "node:test";
import assert from "node:assert/strict";
import { collectedPercent, netProfit, parseShopBoxes, revalueBoxes } from "../src/lib/shop-boxes.ts";

const raw = {
  currency: "SYP", cash_minor: "500000", other_cash: [{ currency: "USD", minor: "12000" }, { currency: "EUR", minor: "0" }],
  stock_minor: "10000000", receivable_minor: "250000", payable_minor: "100000",
  profit_minor: "800000", collected_profit_minor: "533333", pending_profit_minor: "266667",
  expenses_minor: "50000", worth_minor: "10650000", other_minor: "0",
};

test("the four boxes are read exactly and add up", () => {
  const b = parseShopBoxes(raw);
  assert.equal(b.cash, 500000n);
  assert.equal(b.stock, 10000000n);
  assert.equal(b.worth, b.cash + b.stock + b.receivable - b.payable);
  assert.equal(b.collected + b.pending, b.profit);
  assert.deepEqual(b.otherCash, [{ currency: "USD", minor: 12000n }]); // empty boxes are left out
  assert.equal(netProfit(b), 750000n);
});

test("a negative cash box and a loss are kept as they are", () => {
  const b = parseShopBoxes({ ...raw, cash_minor: "-200", worth_minor: "10149800", profit_minor: "-100", collected_profit_minor: "-100", pending_profit_minor: "0" });
  assert.equal(b.cash, -200n);
  assert.equal(b.profit, -100n);
  assert.equal(collectedPercent(b), 0);
});

test("figures beyond 2^53 stay exact", () => {
  const big = "90071992547409930";
  const b = parseShopBoxes({ ...raw, stock_minor: big, worth_minor: (BigInt(big) + 650000n).toString() });
  assert.equal(b.stock, 90071992547409930n);
});

test("a missing or malformed figure is refused, not shown as zero", () => {
  assert.throws(() => parseShopBoxes(null));
  assert.throws(() => parseShopBoxes({ ...raw, cash_minor: undefined }));
  assert.throws(() => parseShopBoxes({ ...raw, stock_minor: "1.5" }));
  assert.throws(() => parseShopBoxes({ ...raw, currency: "" }));
});

test("boxes that do not add up are refused", () => {
  assert.throws(() => parseShopBoxes({ ...raw, pending_profit_minor: "266666" }), /الأرباح/);
  assert.throws(() => parseShopBoxes({ ...raw, worth_minor: "1" }), /قيمة المحل/);
});

test("collected share for the bar", () => {
  assert.equal(collectedPercent({ profit: 800000n, collected: 533333n }), 66);
  assert.equal(collectedPercent({ profit: 800000n, collected: 800000n }), 100);
  assert.equal(collectedPercent({ profit: 0n, collected: 0n }), 0);
});

test("dollar-linked debts at today's rate: the boxes still add up, cash and collected profit do not move on a gain", () => {
  const b = parseShopBoxes(raw);
  const sums = (x: typeof b) => {
    assert.equal(x.collected + x.pending, x.profit);
    assert.equal(x.cash + x.stock + x.receivable - x.payable + x.other, x.worth);
  };
  const up = revalueBoxes(b, 50000n); sums(up);
  assert.equal(up.receivable, 300000n);
  assert.equal(up.pending, b.pending + 50000n);
  assert.equal(up.collected, b.collected);
  const down = revalueBoxes(b, -50000n); sums(down);
  assert.equal(down.pending, b.pending - 50000n);
  // A loss larger than the profit still in debts eats into the rest; pending never goes below zero.
  const deep = revalueBoxes(b, -266668n); sums(deep);
  assert.equal(deep.pending, 0n);
  assert.equal(deep.collected, b.collected - 1n);
  assert.equal(revalueBoxes(b, 0n), b);
});
