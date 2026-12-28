import test from "node:test";
import assert from "node:assert/strict";
import { checkItem, checkNewName, checkTrade, plainName, type GuardProduct } from "../src/lib/mistake-guard.ts";

const soap: GuardProduct = { id: "a", name: "صابون", price_minor: "25000", cost_minor: "20000", pack_size: 24 };
const L = (unitMinor: bigint, qtyMilli = 1000n, pack: number | null = null) => [{ productId: "a", name: "x", qtyMilli, unitMinor, pack }];
const rules = (w: Array<{ rule: string }>) => w.map((x) => x.rule);
const sell = (u: bigint, q?: bigint) => checkTrade("sales", L(u, q), [soap]);
const buy = (u: bigint, pack: number | null = null) => checkTrade("purchase", L(u, 1000n, pack), [soap]);

test("a sale at the saved price, or near it, is never questioned", () => {
  for (const p of [25000n, 24000n, 20000n, 30000n, 50000n, 124999n]) assert.deepEqual(sell(p), []);
});

test("a zero too many or too few, and the old lira, are caught and named", () => {
  let [w] = sell(250000n); assert.equal(w.rule, "price-high"); assert.equal(w.zeros, 1); assert.equal(w.typed, 250000n); assert.equal(w.usual, 25000n);
  [w] = sell(2500000n); assert.equal(w.rule, "price-high"); assert.equal(w.zeros, 2);
  [w] = sell(2500n); assert.equal(w.rule, "price-low"); assert.equal(w.zeros, 1);
  [w] = sell(125000n); assert.equal(w.rule, "price-high"); assert.equal(w.zeros, 0); // exactly five times
  assert.deepEqual(rules(sell(5000n)), ["price-low"]);
  assert.deepEqual(rules(sell(5001n)), ["below-cost"]);
});

test("below the cost is asked about, typed or saved", () => {
  const [w] = sell(19999n); assert.equal(w.rule, "below-cost"); assert.equal(w.usual, 20000n);
  // The item's own price too: since 0102 a new exchange rate can bring it under the cost by itself.
  assert.deepEqual(checkTrade("sales", L(10000n), [{ ...soap, price_minor: "10000" }]).map((x) => x.rule), ["below-cost"]);
});

test("purchases: the carton and the piece mixed up, and a cost above the selling price", () => {
  assert.deepEqual(buy(20000n), []);
  assert.deepEqual(buy(480000n, 24), []);
  let [w] = buy(480000n); assert.equal(w.rule, "cost-high"); assert.equal(w.carton, 24);
  [w] = buy(20000n, 24); assert.equal(w.rule, "cost-low"); assert.equal(w.carton, 24); assert.equal(w.usual, 480000n);
  // One zero too many is a zero, not a carton; near the carton price is the carton.
  [w] = buy(200000n); assert.equal(w.zeros, 1); assert.equal(w.carton, null);
  [w] = buy(450000n); assert.equal(w.carton, 24);
  // A small carton is under five times: caught when it is exactly the other unit's price.
  const four = { ...soap, price_minor: "90000", pack_size: 4 };
  [w] = checkTrade("purchase", L(20000n, 1000n, 4), [four]); assert.equal(w.rule, "cost-low"); assert.equal(w.carton, 4);
  [w] = checkTrade("purchase", L(80000n), [four]); assert.equal(w.rule, "cost-high"); assert.equal(w.carton, 4);
  assert.deepEqual(checkTrade("purchase", L(60000n), [four]), []);
  assert.deepEqual(buy(25000n), []);
  [w] = buy(25001n); assert.equal(w.rule, "cost-above-price"); assert.equal(w.usual, 25000n);
  assert.deepEqual(rules(buy(600001n, 24)), ["cost-above-price"]);
});

test("a price or barcode typed as the quantity is caught; a normal quantity is not", () => {
  assert.deepEqual(sell(25000n, 999_999n), []);
  assert.deepEqual(rules(sell(25000n, 6281001000n)), ["quantity"]);
  // Agreeing to a thousand pieces once is not agreeing to a barcode later.
  assert.notEqual(sell(25000n, 1_000_000n)[0].key, sell(25000n, 6281001000n)[0].key);
  assert.equal(sell(25000n, 1_000_000n)[0].key, sell(25000n, 2_000_000n)[0].key);
});

test("nothing to compare with, or data it cannot read: silence, never an error", () => {
  for (const p of [{ id: "a", name: "x" }, { id: "a", name: "x", price_minor: null, cost_minor: null }, { id: "a", name: "x", price_minor: "0", cost_minor: "oops" }] as GuardProduct[]) {
    assert.deepEqual(checkTrade("sales", L(99999999n), [p]), []);
    assert.deepEqual(checkTrade("purchase", L(99999999n), [p]), []);
  }
  assert.deepEqual(checkTrade("sales", [{ productId: null, name: "جديد", qtyMilli: 1000n, unitMinor: 5n }], [soap]), []);
  assert.deepEqual(checkTrade("sales", L(0n), [soap]), []);
  assert.deepEqual(checkTrade("sales", null as never, null as never), []);
  assert.deepEqual(checkItem(null, "x", null as never, 1n), []);
  assert.deepEqual(checkNewName(null as never, []), []);
});

test("editing an item: each new price beside the old one, then beside each other", () => {
  assert.deepEqual(checkItem(soap, "صابون", 25000n, 20000n), []);
  assert.deepEqual(checkItem(soap, "صابون", 27000n, 22000n), []);
  assert.deepEqual(rules(checkItem(soap, "صابون", 250000n, 20000n)), ["price-high"]);
  assert.deepEqual(rules(checkItem(soap, "صابون", 25000n, 200000n)), ["cost-high"]);
  assert.deepEqual(rules(checkItem(soap, "صابون", 25000n, 26000n)), ["below-cost"]);
  assert.deepEqual(checkItem({ ...soap, price_minor: "100" }, "x", 100n, 20000n), []); // saved that way before: not asked again
  assert.deepEqual(checkItem(null, "جديد", 25000n, 20000n), []);
  assert.deepEqual(checkItem(null, "جديد", 25000n, 0n), []);
  assert.deepEqual(rules(checkItem(null, "جديد", 200000n, 20000n)), ["margin"]);
  assert.deepEqual(rules(checkItem(null, "جديد", 19000n, 20000n)), ["below-cost"]);
});

test("a new name that is already saved is found however it is typed, and a different one is not", () => {
  const people = [{ id: "1", name: "أبو محمد" }, { id: "2", name: "فاطمة" }];
  for (const n of ["ابو محمد", " أبو  محمد ", "أبُو مُحمّد", "فاطمه"]) assert.deepEqual(rules(checkNewName(n, people)), ["same-name"], n);
  for (const n of ["أبو محمود", "أبو محمد الحلبي", "", "  "]) assert.deepEqual(checkNewName(n, people), [], n);
  assert.equal(plainName("ليلى"), plainName("ليلي"));
});

test("20,000 random sales: it speaks exactly when the rule says so, and never touches its input", () => {
  let seed = 7; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let i = 0; i < 20000; i++) {
    const price = BigInt(1 + rnd(1_000_000)), cost = BigInt(rnd(1_000_000)), u = BigInt(1 + rnd(3_000_000));
    const p = Object.freeze({ id: "a", name: "x", price_minor: String(price), cost_minor: String(cost) });
    const line = Object.freeze({ productId: "a", name: "x", qtyMilli: 1000n, unitMinor: u });
    const w = checkTrade("sales", [line], [p]);
    const expected = u === price ? null : u >= price * 5n ? "price-high" : u * 5n <= price ? "price-low" : cost > 0n && u < cost ? "below-cost" : null;
    assert.equal(w[0]?.rule ?? null, expected);
    if (w[0]) assert.equal(w[0].typed, u);
  }
});

test("a brand new item sold ten pieces or more is asked about, with what the line makes", () => {
  const line = (qtyMilli: bigint) => checkTrade("sales", [{ productId: null, name: "فول حب", qtyMilli, unitMinor: 5000n, costMinor: 4000n }], []);
  assert.deepEqual(line(9_000n), []);
  const [w] = line(16_000n);
  assert.equal(w.rule, "new-quantity");
  assert.equal(w.typed, 16_000n);
  assert.equal(w.usual, 80_000n);
  // Agreeing to one number is not agreeing to another.
  assert.notEqual(w.key, line(17_000n)[0].key);
  // A saved item sold by tens is everyday work.
  assert.deepEqual(checkTrade("sales", [{ productId: "p", name: "فول", qtyMilli: 16_000n, unitMinor: 5000n }], [{ id: "p", name: "فول", price_minor: "5000", cost_minor: "4000" }]), []);
});
