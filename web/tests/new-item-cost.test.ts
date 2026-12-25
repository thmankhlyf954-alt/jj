import test from "node:test";
import assert from "node:assert/strict";
import { makeOfflineTrade, outboxKey, readOutbox, writeOutbox } from "../src/lib/outbox.ts";
import { queueOfflineTrade, recordTrade, sendOffline, type ShopContext } from "../src/lib/shop.ts";
import { checkTrade } from "../src/lib/mistake-guard.ts";

const ctx = { userId: "u", orgId: "o", role: "owner", currency: "SYP", decimals: 2, branchId: "b", cashboxId: "x" } as ShopContext;
function server() {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const none = { select: () => none, eq: () => none, ilike: () => none, limit: async () => ({ data: [], error: null }) } as Record<string, unknown>;
  return { calls, sb: { from: () => none, rpc: async (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return { data: fn.startsWith("upsert") ? { id: "p9" } : { invoice_id: "i", number: "S1", replayed: false }, error: null }; } } as never };
}
const line = { productId: null, name: "سماعة", qtyMilli: 2000n, unitMinor: 10000n, barcode: "999000", costMinor: 6000n };

test("a typed cost goes with the sale, online and from the queue, with the same lines", async () => {
  const a = server(); await recordTrade(a.sb, ctx, "sales", [line], 20000n, null);
  assert.deepEqual(a.calls.map((c) => c.fn), ["upsert_barcode_product", "record_shop_sale_with_costs"]);
  assert.equal(a.calls[0].args.p_cost_minor, "0", "an item saved meanwhile keeps its own cost; the sale fills an empty one");
  assert.deepEqual(a.calls[1].args.p_lines, [{ product_id: "p9", qty_milli: "2000", unit_minor: "10000", cost_minor: "6000" }]);
  assert.equal("p_kind" in a.calls[1].args, false);
  const s = makeOfflineTrade({ kind: "sales", orgId: "o", branchId: "b", currency: "SYP", cashboxId: "x", contactId: null, lines: [line], paidMinor: 20000n, totalMinor: 20000n, date: "2026-12-25" });
  const m = new Map<string, string>(); const kv = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, key: () => null, length: 0 };
  writeOutbox(outboxKey("o", "u"), [s], kv as never);
  const kept = readOutbox(outboxKey("o", "u"), kv as never)[0];
  const b = server(); assert.deepEqual(await sendOffline(b.sb, kept), { ok: true });
  assert.deepEqual(b.calls[1].args.p_lines, a.calls[1].args.p_lines); assert.equal(b.calls[1].fn, "record_shop_sale_with_costs");
});

test("without a cost, or in a purchase, nothing changes", async () => {
  const a = server(); await recordTrade(a.sb, ctx, "sales", [{ ...line, costMinor: null }], 20000n, null);
  assert.equal(a.calls[1].fn, "record_shop_trade"); assert.deepEqual(a.calls[1].args.p_lines, [{ product_id: "p9", qty_milli: "2000", unit_minor: "10000" }]);
  const b = server(); await recordTrade(b.sb, ctx, "purchase", [line], 20000n, null);
  assert.equal(b.calls[1].fn, "record_shop_trade"); assert.equal(b.calls[0].args.p_cost_minor, "10000");
});

test("a cost above the price, or a tenth of it, is asked about", () => {
  assert.deepEqual(checkTrade("sales", [{ ...line, unitMinor: 5000n }], []).map((w) => w.rule), ["below-cost"]);
  assert.deepEqual(checkTrade("sales", [{ ...line, unitMinor: 60000n }], []).map((w) => w.rule), ["margin"]);
  assert.deepEqual(checkTrade("sales", [line], []), []);
});

test("one item, one cost: another line and a later queued sale of it take the cost typed once; a cashier's never", async () => {
  const m = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size; } };
  const w = globalThis as { window?: unknown }; const had = w.window; w.window = { localStorage, dispatchEvent: () => true };
  try {
    const free = { ...line, barcode: null, costMinor: null }, dear = { ...line, barcode: null };
    const a = server(); await recordTrade(a.sb, ctx, "sales", [free, dear], 40000n, null);
    assert.deepEqual((a.calls.at(-1)!.args.p_lines as Array<{ cost_minor?: string }>).map((l) => l.cost_minor), ["6000", "6000"]);
    queueOfflineTrade(ctx, "sales", [dear], 20000n, null);
    const next = queueOfflineTrade(ctx, "sales", [{ ...free, productId: "new:n:سماعة" }], 20000n, null);
    assert.equal(next.lines[0].cost_minor, "6000");
    assert.equal(queueOfflineTrade(ctx, "sales", [{ ...free, name: "غيرها" }], 20000n, null).lines[0].cost_minor, undefined);
    const b = server(); await recordTrade(b.sb, { ...ctx, role: "cashier" } as ShopContext, "sales", [dear], 20000n, null);
    assert.equal(b.calls.at(-1)!.fn, "record_shop_trade");
  } finally { w.window = had; delete (globalThis as { localStorage?: unknown }).localStorage; }
});
