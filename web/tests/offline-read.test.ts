import { test } from "node:test";
import assert from "node:assert/strict";
import { readCopyKey, withCopy } from "../src/lib/offline-read.ts";

const mem = () => { const m = new Map<string, string>(); return { m, kv: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } }; };

test("a good answer is kept; a lost connection answers from it", async () => {
  const { kv } = mem();
  const key = readCopyKey("cash", "o1", "SYP");
  const ok = await withCopy(key, async () => ({ data: { days: [1] }, error: null }), kv);
  assert.deepEqual(ok, { data: { days: [1] }, error: null, saved: false });
  const off = await withCopy(key, async () => ({ data: null, error: { message: "TypeError: Failed to fetch" } }), kv);
  assert.deepEqual(off, { data: { days: [1] }, error: null, saved: true });
  const thrown = await withCopy(key, async () => { throw new TypeError("Failed to fetch"); }, kv);
  assert.equal(thrown.saved, true);
});

test("an empty saved answer is still an answer (a shop with no debts)", async () => {
  const { kv } = mem();
  await withCopy("k", async () => ({ data: [], error: null }), kv);
  const off = await withCopy("k", async () => ({ data: null, error: { message: "Failed to fetch" } }), kv);
  assert.deepEqual(off.data, []);
  assert.equal(off.saved, true);
});

test("a refusal is never hidden behind an old copy; no copy means the error stays", async () => {
  const { kv } = mem();
  await withCopy("k", async () => ({ data: [1], error: null }), kv);
  const refused = await withCopy("k", async () => ({ data: null, error: { message: "forbidden" } }), kv);
  assert.equal(refused.error?.message, "forbidden");
  const none = await withCopy("other", async () => ({ data: null, error: { message: "Failed to fetch" } }), kv);
  assert.equal(none.saved, false);
  assert.ok(none.error);
});
