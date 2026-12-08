import { test } from "node:test";
import assert from "node:assert/strict";
import { cancelOperation, loadPurchaseReturnContext, recordPurchaseReturn, type ShopContext } from "../src/lib/shop.ts";

const ctx = { userId: "u", email: "", orgId: "o", orgName: "", role: "owner", currency: "USD", decimals: 2, branchId: "b", cashboxId: "cb", planCode: "", periodEnd: null, isPlatformOwner: false } as ShopContext;
const INV = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

const context = (over: Record<string, unknown> = {}) => ({
  invoice_id: INV, number: "P2026-000003", currency: "USD", has_contact: true, credit_room_minor: "300", returned_minor: "0",
  lines: [{ invoice_line_id: "7", product_id: "p1", name: "ماء", qty_sold: "10000", qty_left: "10000", unit_minor: "50", discount_bp: 0, tax_bp: 0, taxable_left: "500", tax_left: "0" }],
  ...over,
});

function fakeSb(ctxData: unknown) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const sb = { rpc: async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args });
    if (fn === "purchase_return_context") return { data: ctxData, error: null };
    if (fn === "record_purchase_return") return { data: { return_id: "r1", number: "PR2026-000001", total_minor: "500", refund_minor: "200", debit_minor: "300", replayed: false }, error: null };
    return { data: null, error: null };
  } };
  return { sb: sb as unknown as Parameters<typeof recordPurchaseReturn>[0], calls };
}

test("a purchase return comes off the supplier balance first, the rest in cash, with exact strings", async () => {
  const { sb, calls } = fakeSb(context());
  const rc = await loadPurchaseReturnContext(sb, INV);
  const r = await recordPurchaseReturn(sb, ctx, rc, { "7": 10000n }, "credit_first", " تالف ");
  const call = calls.find((c) => c.fn === "record_purchase_return")!;
  assert.equal(call.args.p_refund_minor, "200");
  assert.equal(call.args.p_cashbox, "cb");
  assert.deepEqual(call.args.p_lines, [{ invoice_line_id: "7", qty_milli: "10000" }]);
  assert.equal(call.args.p_reason, "تالف");
  assert.equal(typeof call.args.p_key, "string");
  assert.deepEqual([r.total, r.refund, r.credit], [500n, 200n, 300n]);
});

test("with no supplier balance, the whole value comes back in cash; nothing selected sends nothing", async () => {
  const { sb, calls } = fakeSb(context({ has_contact: false, credit_room_minor: "0" }));
  const rc = await loadPurchaseReturnContext(sb, INV);
  await recordPurchaseReturn(sb, ctx, rc, { "7": 2000n }, "credit_first", "");
  assert.equal(calls.find((c) => c.fn === "record_purchase_return")!.args.p_refund_minor, "100");
  await assert.rejects(recordPurchaseReturn(sb, ctx, rc, {}, "cash", ""));
  assert.equal(calls.filter((c) => c.fn === "record_purchase_return").length, 1);
});

test("cancelling a purchase with returns returns what is left instead of cancelling", async () => {
  const { sb, calls } = fakeSb(context({ returned_minor: "100", lines: [{ ...context().lines[0], qty_left: "8000", taxable_left: "400" }] }));
  await cancelOperation(sb, ctx, "purchase", INV);
  assert.equal(calls.some((c) => c.fn === "cancel_purchase"), false);
  const call = calls.find((c) => c.fn === "record_purchase_return")!;
  assert.deepEqual(call.args.p_lines, [{ invoice_line_id: "7", qty_milli: "8000" }]);
});

test("cancelling a purchase with no returns uses cancel_purchase", async () => {
  const { sb, calls } = fakeSb(context());
  await cancelOperation(sb, ctx, "purchase", INV);
  assert.equal(calls.some((c) => c.fn === "cancel_purchase"), true);
  assert.equal(calls.some((c) => c.fn === "record_purchase_return"), false);
});

test("a fully returned purchase cannot be cancelled again", async () => {
  const { sb, calls } = fakeSb(context({ returned_minor: "500", lines: [{ ...context().lines[0], qty_left: "0", taxable_left: "0" }] }));
  await assert.rejects(cancelOperation(sb, ctx, "purchase", INV), /أُرجعت كاملة/);
  assert.equal(calls.some((c) => c.fn === "cancel_purchase" || c.fn === "record_purchase_return"), false);
});
