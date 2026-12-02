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

import { recordTrade, type ShopContext } from "../src/lib/shop.ts";

const ctx = { userId: "u", email: "", orgId: "o", orgName: "", role: "owner", currency: "USD", decimals: 2, branchId: "b", cashboxId: "cb", planCode: "", periodEnd: null, isPlatformOwner: false } as ShopContext;
function fakeSb() {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const sb = { rpc: async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    return { data: { invoice_id: "i1", number: "P2026-000001", replayed: false }, error: null };
  } };
  return { sb: sb as unknown as Parameters<typeof recordTrade>[0], calls };
}

test("a carton purchase is sent as pieces at an exact piece price", async () => {
  const { sb, calls } = fakeSb();
  await recordTrade(sb, ctx, "purchase", [
    { productId: "p1", name: "Water", qtyMilli: 3000n, unitMinor: 1000n, pack: 24 },
    { productId: "p2", name: "Soap", qtyMilli: 2000n, unitMinor: 150n },
  ], 3300n, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, "record_shop_trade");
  assert.deepEqual(calls[0].args.p_lines, [
    { product_id: "p1", qty_milli: "24000", unit_minor: "41" },
    { product_id: "p1", qty_milli: "48000", unit_minor: "42" },
    { product_id: "p2", qty_milli: "2000", unit_minor: "150" },
  ]);
  assert.equal(calls[0].args.p_paid_minor, "3300");
});

test("cartons are refused in a sale, for a new item, or as a fraction, before any write", async () => {
  const { sb, calls } = fakeSb();
  await assert.rejects(recordTrade(sb, ctx, "sales", [{ productId: "p1", name: "W", qtyMilli: 1000n, unitMinor: 1000n, pack: 24 }], 1000n, null));
  await assert.rejects(recordTrade(sb, ctx, "purchase", [{ productId: null, name: "New", qtyMilli: 1000n, unitMinor: 1000n, pack: 24 }], 1000n, null));
  await assert.rejects(recordTrade(sb, ctx, "purchase", [
    { productId: null, name: "Other new", qtyMilli: 1000n, unitMinor: 500n },
    { productId: "p1", name: "W", qtyMilli: 1500n, unitMinor: 1000n, pack: 24 },
  ], 2000n, null), /عدداً صحيحاً/);
  assert.equal(calls.length, 0);
});

import { sessionRefused } from "../src/lib/shop.ts";

test("only a refusal from the server signs out; a weak connection never does", () => {
  assert.equal(sessionRefused({ name: "AuthSessionMissingError", status: 400 }), true);
  assert.equal(sessionRefused({ name: "AuthApiError", status: 401 }), true);
  assert.equal(sessionRefused({ name: "AuthApiError", status: 403 }), true);
  assert.equal(sessionRefused({ name: "AuthRetryableFetchError", status: 0 }), false);
  assert.equal(sessionRefused({ name: "AuthRetryableFetchError", status: 502 }), false);
  assert.equal(sessionRefused({ name: "AuthApiError", status: 500 }), false);
  assert.equal(sessionRefused({ name: "AuthApiError", status: 429 }), false);
  assert.equal(sessionRefused({ name: "AuthUnknownError" }), false);
});

import { averageCost, stockByProduct } from "../src/lib/shop.ts";

test("stock and its value are summed for the shop's branch, legacy rows included", () => {
  const rows = [
    { product_id: "p1", branch_id: "b1", qty_milli: "16000", value_minor: "8800" },
    { product_id: "p1", branch_id: "b2", qty_milli: "3000", value_minor: "2100" },
    { product_id: "p1", branch_id: null, qty_milli: "1000", value_minor: "500" },
    { product_id: "p2", branch_id: "b1", qty_milli: "2000", value_minor: null },
  ];
  const by = stockByProduct(rows, "b1");
  // Shown: branch + legacy rows. Averaged: the branch alone, as the server does (0011, 0034, 0037).
  assert.deepEqual(by.get("p1"), { qty: 17000n, value: 9300n, ownQty: 16000n, ownValue: 8800n });
  assert.deepEqual(by.get("p2"), { qty: 2000n, value: null, ownQty: 2000n, ownValue: null });
  const avg = (q: bigint, v: bigint | null) => averageCost({ ownQtyMilli: q, ownValueMinor: v });
  assert.equal(avg(16000n, 8800n), 550n, "the legacy row at 5.00 does not lower the branch average");
  assert.equal(avg(3000n, 1000n), 333n); // 333.33 -> 333
  assert.equal(avg(3000n, 1001n), 334n); // 333.67 -> 334
  assert.equal(avg(0n, 0n), null);
  assert.equal(avg(5n, null), null);
  assert.equal(avg(5000n, -100n), null, "a negative carrying value never becomes a cost");
});
