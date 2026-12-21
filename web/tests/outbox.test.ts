import { test } from "node:test";
import assert from "node:assert/strict";
import { flushOutbox, makeOfflineTrade, outboxSummary, readOutbox, retryFailed, writeOutbox, type KV } from "../src/lib/outbox.ts";

/** A queued sale. */
const makeOfflineSale = (input: Omit<Parameters<typeof makeOfflineTrade>[0], "kind">) => makeOfflineTrade({ ...input, kind: "sales" });
const mem = (): KV => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) }; };
const base = { orgId: "o", branchId: "b", currency: "SYP", cashboxId: "cb", contactId: null, date: "2026-12-02" };
const line = { productId: "p1", name: "Cable", qtyMilli: 2000n, unitMinor: 500n };

test("an offline sale keeps a permanent key and exact text amounts", () => {
  const s = makeOfflineSale({ ...base, lines: [line], paidMinor: 1000n, totalMinor: 1000n, id: "x1", now: 5 });
  assert.equal(s.key, "offline-sale-x1");
  assert.deepEqual(s.lines[0], { product_id: "p1", qty_milli: "2000", unit_minor: "500", name: "Cable" });
  assert.equal(s.status, "pending");
});

test("refuses what cannot be recorded later; a named new item is kept to be saved on sending", () => {
  assert.throws(() => makeOfflineSale({ ...base, lines: [{ ...line, productId: null, name: " " }], paidMinor: 1000n, totalMinor: 1000n }), /اسم كل صنف/);
  const n = makeOfflineSale({ ...base, lines: [{ ...line, productId: null, name: " شاي ", barcode: "6281000000001" }], paidMinor: 1000n, totalMinor: 1000n });
  assert.deepEqual(n.lines[0], { product_id: "", qty_milli: line.qtyMilli.toString(), unit_minor: line.unitMinor.toString(), name: "شاي", barcode: "6281000000001" });
  assert.throws(() => makeOfflineSale({ ...base, lines: [line], paidMinor: 0n, totalMinor: 1000n }), /الزبون/);
  assert.throws(() => makeOfflineSale({ ...base, cashboxId: null, lines: [line], paidMinor: 1000n, totalMinor: 1000n }), /صندوق/);
  assert.equal(makeOfflineSale({ ...base, contactId: "c", cashboxId: "cb", lines: [line], paidMinor: 0n, totalMinor: 1000n }).cashboxId, null);
});

test("flush: sent ones leave, refusals are kept with the reason, a network failure stops", async () => {
  const a = makeOfflineSale({ ...base, lines: [line], paidMinor: 1000n, totalMinor: 1000n, id: "a", now: 1 });
  const b = makeOfflineSale({ ...base, lines: [line], paidMinor: 1000n, totalMinor: 1000n, id: "b", now: 2 });
  const c = makeOfflineSale({ ...base, lines: [line], paidMinor: 1000n, totalMinor: 1000n, id: "c", now: 3 });
  const d = makeOfflineSale({ ...base, lines: [line], paidMinor: 1000n, totalMinor: 1000n, id: "d", now: 4 });
  const seen: string[] = [];
  const r = await flushOutbox([d, c, b, a], async (s) => {
    seen.push(s.key);
    if (s.key.endsWith("b")) return { ok: false, network: false, message: "closed period" };
    if (s.key.endsWith("c")) return { ok: false, network: true, message: "offline" };
    return { ok: true };
  });
  assert.deepEqual(seen, ["offline-sale-a", "offline-sale-b", "offline-sale-c"], "oldest first, stops when offline");
  assert.equal(r.sent, 1);
  assert.deepEqual(r.left.map((s) => `${s.key.slice(-1)}:${s.status}`), ["b:failed", "c:pending", "d:pending"]);
  assert.equal(r.left[0].error, "closed period");
  const again = retryFailed(r.left, "offline-sale-b");
  assert.equal(again[0].status, "pending");
  assert.deepEqual(outboxSummary(r.left), { pending: 2, failed: 1, pendingCash: 2000n });
});

test("storage round trip ignores junk", () => {
  const kv = mem();
  const s = makeOfflineSale({ ...base, lines: [line], paidMinor: 1000n, totalMinor: 1000n, id: "z" });
  writeOutbox("k", [s], kv);
  assert.equal(readOutbox("k", kv)[0].key, "offline-sale-z");
  kv.setItem("k", "{bad");
  assert.deepEqual(readOutbox("k", kv), []);
  writeOutbox("k", [], kv);
  assert.equal(kv.getItem("k"), null);
});
