import test from "node:test";
import assert from "node:assert/strict";
import { canonical, isNetworkError, operationKey, settleOperation, type KeyStore } from "../src/lib/op-key.ts";
import { recordExpense, recordTrade, settleBalance, type ShopContext } from "../src/lib/shop.ts";

function memStore(): KeyStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => { map.set(k, v); }, removeItem: (k) => { map.delete(k); } };
}

test("canonical JSON is order-independent and bigint-safe", () => {
  assert.equal(canonical({ b: 2n, a: [1, { y: null, x: "s" }] }), canonical({ a: [1, { x: "s", y: null }], b: 2n }));
  assert.equal(canonical({ v: 12345678901234567890n }), '{"v":"12345678901234567890"}');
  assert.notEqual(canonical({ a: 1 }), canonical({ a: 2 }));
});

test("same payload reuses key and original date until settled", () => {
  const s = memStore();
  const a = operationKey("trade:o:sales", { x: 1n }, "shop-sale", "2026-03-05", s, 1000);
  const b = operationKey("trade:o:sales", { x: 1n }, "shop-sale", "2026-03-06", s, 2000);
  assert.equal(a.key, b.key, "retry keeps the key");
  assert.equal(b.date, "2026-03-05", "retry keeps the business date even after midnight");
  assert.match(a.key, /^shop-sale-[0-9a-f-]{20,}$/);
  settleOperation("trade:o:sales", s);
  const c = operationKey("trade:o:sales", { x: 1n }, "shop-sale", "2026-03-06", s, 3000);
  assert.notEqual(c.key, a.key, "after success the identical next sale is a new operation");
});

test("different payload or expired entry starts a new operation", () => {
  const s = memStore();
  const a = operationKey("exp:o", { amount: 5n }, "shop-exp", "2026-03-05", s, 0);
  const b = operationKey("exp:o", { amount: 6n }, "shop-exp", "2026-03-05", s, 1);
  assert.notEqual(a.key, b.key);
  assert.equal(operationKey("exp:o", { amount: 6n }, "shop-exp", "2026-03-05", s, 2).reused, true);
  s.map.set("sama-op:bad", "{not json");
  assert.ok(operationKey("bad", {}, "p", "2026-01-01", s).key.startsWith("p-"), "corrupt entries are replaced");
  const late = operationKey("late", { a: 1 }, "p", "2026-01-01", s, 0);
  assert.notEqual(operationKey("late", { a: 1 }, "p", "2026-01-01", s, 16 * 60_000).key, late.key, "a pending key only covers a prompt retry (15 minutes)");
});

test("network errors are told apart from refusals", () => {
  assert.equal(isNetworkError("TypeError: Failed to fetch"), true);
  assert.equal(isNetworkError("Load failed"), true);
  assert.equal(isNetworkError("paid amount exceeds invoice total"), false);
});

const ctx: ShopContext = {
  userId: "u", email: "e", orgId: "org-1", orgName: "Shop", role: "owner", currency: "USD", decimals: 2,
  branchId: "br-1", cashboxId: "cb-1", planCode: "free", periodEnd: null, isPlatformOwner: false,
};

type Call = { fn: string; args: Record<string, unknown> };
function fakeClient(script: Array<"network" | "ok" | { error: string }>) {
  const calls: Call[] = [];
  let i = 0;
  const sb = {
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      const step = script[Math.min(i++, script.length - 1)];
      if (step === "network") return Promise.reject(new TypeError("Failed to fetch"));
      if (step === "ok") {
        if (fn === "record_shop_trade") return Promise.resolve({ data: { invoice_id: "inv-1", number: "S2026-000001" }, error: null });
        return Promise.resolve({ data: "id-1", error: null });
      }
      return Promise.resolve({ data: null, error: { message: step.error } });
    },
    from() { throw new Error("no direct table writes expected"); },
  };
  return { sb: sb as unknown as Parameters<typeof recordTrade>[0], calls };
}

// operationKey falls back to an in-memory store in node, shared across these tests.
test("a sale is one atomic RPC and a retry after a lost response reuses the key", async () => {
  const { sb, calls } = fakeClient(["network", "ok"]);
  const lines = [{ productId: "p-1", name: "Sugar", qtyMilli: 2000n, unitMinor: 1000n }];
  await assert.rejects(recordTrade(sb, ctx, "sales", lines, 2000n, null), /لن تتكرر العملية/);
  const r = await recordTrade(sb, ctx, "sales", lines, 2000n, null);
  assert.deepEqual(r, { invoiceId: "inv-1", number: "S2026-000001", replayed: false });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.fn === "record_shop_trade"), "no client-side invoice inserts");
  assert.equal(calls[0].args.p_key, calls[1].args.p_key, "same key on retry");
  assert.equal(calls[0].args.p_issue_date, calls[1].args.p_issue_date);
  assert.deepEqual(calls[0].args.p_lines, [{ product_id: "p-1", qty_milli: "2000", unit_minor: "1000" }]);
  assert.equal(calls[0].args.p_cashbox, "cb-1");

  const next = fakeClient(["ok"]);
  await recordTrade(next.sb, ctx, "sales", lines, 2000n, null);
  assert.notEqual(next.calls[0].args.p_key, calls[0].args.p_key, "the next identical sale after success gets a new key");
});

test("credit sale sends no cashbox; server refusal keeps the message", async () => {
  const { sb, calls } = fakeClient([{ error: "choose an existing customer for a credit invoice" }]);
  const lines = [{ productId: "p-2", name: "Rice", qtyMilli: 1000n, unitMinor: 500n }];
  await assert.rejects(recordTrade(sb, ctx, "sales", lines, 0n, "c-1"), /choose an existing customer/);
  assert.equal(calls[0].args.p_cashbox, null);
  assert.equal(calls[0].args.p_contact, "c-1");
});

test("expenses and debt payments reuse their key on retry", async () => {
  const e = fakeClient(["network", "ok"]);
  await assert.rejects(recordExpense(e.sb, ctx, 500n, "إيجار", ""));
  await recordExpense(e.sb, ctx, 500n, "إيجار", "");
  assert.equal(e.calls[0].args.p_key, e.calls[1].args.p_key);

  const p = fakeClient(["network", "ok"]);
  const bal = { contactId: "c-9", name: "K", phone: null, side: "receivable" as const, amount: 1000n };
  await assert.rejects(settleBalance(p.sb, ctx, bal, 400n));
  await settleBalance(p.sb, ctx, bal, 400n);
  assert.equal(p.calls[0].args.p_key, p.calls[1].args.p_key);
  assert.equal(p.calls[0].args.p_date, p.calls[1].args.p_date);
});

test("a server refusal clears the key so the corrected retry is a new operation", async () => {
  const { sb, calls } = fakeClient([{ error: "insufficient stock" }, "ok"]);
  const lines = [{ productId: "p-7", name: "Oil", qtyMilli: 1000n, unitMinor: 900n }];
  await assert.rejects(recordTrade(sb, ctx, "sales", lines, 900n, null), /insufficient stock/);
  await recordTrade(sb, ctx, "sales", lines, 900n, null);
  assert.notEqual(calls[0].args.p_key, calls[1].args.p_key, "refusal never committed: fresh key");
});

test("replayed results are reported, not presented as a new sale", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const sb = { rpc: (_fn: string, args: Record<string, unknown>) => { calls.push(args); return Promise.resolve({ data: { invoice_id: "inv-9", number: "S2026-000009", replayed: true }, error: null }); } };
  const r = await recordTrade(sb as unknown as Parameters<typeof recordTrade>[0], ctx, "sales", [{ productId: "p-8", name: "Tea", qtyMilli: 1000n, unitMinor: 600n }], 600n, null);
  assert.equal(r.replayed, true);
  assert.ok(String(calls[0].p_key).startsWith("shop-sale-"));
});
