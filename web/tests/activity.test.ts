import { test } from "node:test";
import assert from "node:assert/strict";
import { toActivity } from "../src/lib/activity.ts";

test("activity rows are read exactly and unknown kinds are dropped", () => {
  assert.deepEqual(toActivity({ kind: "sale", ref: "S2026-000036", party: null, amount_minor: "1800000", paid_minor: "1500000", currency: "SYP", at: "2026-12-07T04:07:34Z" }),
    { kind: "sale", ref: "S2026-000036", party: null, amountMinor: 1800000n, paidMinor: 1500000n, currency: "SYP", at: "2026-12-07T04:07:34Z" });
  assert.equal(toActivity({ kind: "hack", at: "2026-12-07" }), null);
  assert.equal(toActivity({ kind: "expense", amount_minor: "x", at: "2026-12-07" })!.amountMinor, 0n);
});
