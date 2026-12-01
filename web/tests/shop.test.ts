import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTotal, todayISO, newKey } from "../src/lib/shop.ts";

test("cartTotal sums quantity times price exactly in minor units", () => {
  assert.equal(cartTotal([
    { productId: null, name: "خبز", qtyMilli: 2000n, unitMinor: 150n },
    { productId: "p", name: "حليب", qtyMilli: 1500n, unitMinor: 333n },
  ]), 300n + 500n); // 1.5 × 3.33 = 4.995 -> 5.00 (half away from zero)
});

test("cartTotal ignores empty lines and returns zero for an empty cart", () => {
  assert.equal(cartTotal([]), 0n);
  assert.equal(cartTotal([{ productId: null, name: "x", qtyMilli: 0n, unitMinor: 100n }]), 0n);
});

test("todayISO uses the local calendar date", () => {
  assert.equal(todayISO(new Date(2026, 11, 1, 23, 59)), "2026-12-01");
  assert.equal(todayISO(new Date(2027, 0, 5, 0, 1)), "2027-01-05");
});

test("newKey is unique per call", () => {
  assert.notEqual(newKey("a"), newKey("a"));
});
