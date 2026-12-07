import { test } from "node:test";
import assert from "node:assert/strict";
import { canCancel, toActivity } from "../src/lib/activity.ts";

test("activity rows are read exactly and unknown kinds are dropped", () => {
  assert.deepEqual(toActivity({ kind: "sale", ref: "S2026-000036", party: null, amount_minor: "1800000", paid_minor: "1500000", currency: "SYP", at: "2026-12-07T04:07:34Z" }),
    { kind: "sale", ref: "S2026-000036", party: null, amountMinor: 1800000n, paidMinor: 1500000n, currency: "SYP", at: "2026-12-07T04:07:34Z", id: null, voided: false, fxRate: null });
  assert.equal(toActivity({ kind: "hack", at: "2026-12-07" }), null);
  assert.equal(toActivity({ kind: "expense", amount_minor: "x", at: "2026-12-07" })!.amountMinor, 0n);
});

test("the dollar rate saved with an operation is read exactly", () => {
  assert.equal(toActivity({ kind: "sale", amount_minor: "1", at: "2026-12-07", fx_rate: "13000.5" })!.fxRate, "13000.5");
  assert.equal(toActivity({ kind: "sale", amount_minor: "1", at: "2026-12-07", fx_rate: 13000 })!.fxRate, null);
  assert.equal(toActivity({ kind: "sale", amount_minor: "1", at: "2026-12-07", fx_rate: "1e5" })!.fxRate, null);
});

test("sales, purchases, payments and expenses with an id that are not cancelled yet can be cancelled", () => {
  const id = "1d3c9599-2e19-484e-abe0-4009e7fb06fd";
  const row = (kind: string, extra: Record<string, unknown> = {}) => toActivity({ kind, id, amount_minor: "100", at: "2026-12-07T00:00:00Z", ...extra })!;
  assert.equal(canCancel(row("sale")), true);
  assert.equal(canCancel(row("expense")), true);
  assert.equal(canCancel(row("sale", { voided: true })), false);
  assert.equal(canCancel(row("purchase")), true);
  assert.equal(canCancel(row("received")), true);
  assert.equal(canCancel(row("paid")), true);
  assert.equal(canCancel(row("purchase", { voided: true })), false);
  assert.equal(canCancel(row("return")), false);
  assert.equal(canCancel(row("stock")), false);
  assert.equal(canCancel(row("sale", { id: "not-a-uuid" })), false);
  assert.equal(row("sale", { id: "x'; drop" }).id, null);
});
