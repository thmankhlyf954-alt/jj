import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CTX_KEY, clearDeviceCaches, fetchWithTimeout, fromJson, readSavedContext, readSavedToday, sameContext, saveContext, saveToday, toJson, type KV,
} from "../src/lib/fast-start.ts";
import { isNetworkError } from "../src/lib/op-key.ts";

function memKV(): KV & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
    key: (i) => [...data.keys()][i] ?? null,
    get length() { return data.size; },
  };
}

test("bigint survives the device copy exactly", () => {
  const v = { cash: 9223372036854775807n, list: [{ q: -5n }], n: 3, s: "x" };
  assert.deepEqual(fromJson(toJson(v)), v);
});

test("the saved shop opens only for the same user and a complete shop", () => {
  const kv = memKV();
  saveContext({ userId: "u1", orgId: "o1", branchId: "b1" }, kv);
  assert.equal(readSavedContext("u1", kv)?.orgId, "o1");
  assert.equal(readSavedContext("u2", kv), null, "another user never sees it");
  assert.equal(readSavedContext("", kv), null);
  saveContext({ userId: "u1", orgId: "o1", branchId: "" }, kv);
  assert.equal(readSavedContext("u1", kv), null, "no branch chosen yet");
  saveContext({ userId: "u1", orgId: "o1", branchId: "b1", needsOrgChoice: true }, kv);
  assert.equal(readSavedContext("u1", kv), null);
  kv.setItem(CTX_KEY, "{broken");
  assert.equal(readSavedContext("u1", kv), null);
});

test("sameContext compares what is shown", () => {
  assert.equal(sameContext({ a: 1, b: [1] }, { a: 1, b: [1] }), true);
  assert.equal(sameContext({ a: 1, role: "owner" }, { a: 1, role: "cashier" }), false);
});

test("today's figures are kept for today only, per shop, user and branch", () => {
  const kv = memKV();
  saveToday("o1", "u1", "b1", "SYP", "2026-12-01", { cash: 5n }, kv);
  saveToday("o1", "u1", "b1", "SYP", "2026-12-02", { cash: 7n }, kv);
  assert.equal(readSavedToday("o1", "u1", "b1", "SYP", "2026-12-01", kv), null, "older days are removed");
  assert.deepEqual(readSavedToday("o1", "u1", "b1", "SYP", "2026-12-02", kv), { cash: 7n });
  assert.equal(readSavedToday("o1", "u2", "b1", "SYP", "2026-12-02", kv), null);
  assert.equal(readSavedToday("o1", "u1", "b2", "SYP", "2026-12-02", kv), null);
});

test("sign-out removes device copies but keeps unsent sales", () => {
  const kv = memKV();
  saveContext({ userId: "u1", orgId: "o1", branchId: "b1" }, kv);
  saveToday("o1", "u1", "b1", "SYP", "2026-12-02", { cash: 7n }, kv);
  kv.setItem("sama-cache:products:o1:SYP", "[]");
  kv.setItem("sama-outbox:o1:u1", "[1]");
  kv.setItem("sama-lang", "ar");
  clearDeviceCaches(kv);
  assert.deepEqual([...kv.data.keys()].sort(), ["sama-lang", "sama-outbox:o1:u1"]);
});

test("a request with no answer is cut off as a network error", async () => {
  const never: typeof fetch = (_i, init) => new Promise((_r, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
  const f = fetchWithTimeout(30, never);
  await assert.rejects(f("https://x"), (e: unknown) => e instanceof TypeError && isNetworkError(e.message));
});

test("a quick answer passes through, and the caller's own abort is kept", async () => {
  const ok: typeof fetch = async () => new Response("hi");
  assert.equal(await (await fetchWithTimeout(1000, ok)("https://x")).text(), "hi");
  const never: typeof fetch = (_i, init) => new Promise((_r, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
  const ctl = new AbortController();
  const p = fetchWithTimeout(5000, never)("https://x", { signal: ctl.signal });
  ctl.abort();
  await assert.rejects(p, (e: unknown) => e instanceof DOMException && e.name === "AbortError");
});

test("the time limit can depend on the method (reads shorter than writes)", async () => {
  const seen: number[] = [];
  const never: typeof fetch = (_i, init) => new Promise((_r, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
  });
  const f = fetchWithTimeout((m) => { const v = m === "GET" ? 20 : 60; seen.push(v); return v; }, never);
  await assert.rejects(f("https://x"), /timeout after 20 ms/);
  await assert.rejects(f("https://x", { method: "POST" }), /timeout after 60 ms/);
  assert.deepEqual(seen, [20, 60]);
});
