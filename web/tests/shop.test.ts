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

import { subscriptionState, formatCode } from "../src/lib/shop.ts";

test("subscription state: unlimited, trial, active and expired", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  assert.equal(subscriptionState("free", null, now).kind, "unlimited");
  const t = subscriptionState("free", "2026-12-15T12:00:00Z", now);
  assert.equal(t.kind, "trial"); assert.equal(t.daysLeft, 14);
  assert.equal(subscriptionState("shop", "2027-01-01T00:00:00Z", now).kind, "active");
  assert.equal(subscriptionState("shop", "2026-11-30T00:00:00Z", now).kind, "expired");
});

test("activation codes are grouped by four", () => {
  assert.equal(formatCode("A1B2C3D4E5F6A7B8"), "A1B2-C3D4-E5F6-A7B8");
});
