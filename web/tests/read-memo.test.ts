import { test } from "node:test";
import assert from "node:assert/strict";
import { pendingReads, sharedRead } from "../src/lib/read-memo.ts";

test("identical reads at the same moment share one request", async () => {
  let calls = 0;
  const run = () => new Promise<number>((r) => { calls++; setTimeout(() => r(42), 10); });
  const [a, b] = await Promise.all([sharedRead("k", run), sharedRead("k", run)]);
  assert.equal(a, 42); assert.equal(b, 42); assert.equal(calls, 1);
  assert.equal(pendingReads(), 0);
});

test("a finished read is never reused: the next one asks again", async () => {
  let calls = 0;
  const run = async () => ++calls;
  assert.equal(await sharedRead("k2", run), 1);
  assert.equal(await sharedRead("k2", run), 2);
});

test("a failed read is shared by its waiters and then forgotten", async () => {
  let calls = 0;
  const run = () => { calls++; return Promise.reject(new Error("x")); };
  await Promise.all([assert.rejects(sharedRead("k3", run)), assert.rejects(sharedRead("k3", run))]);
  assert.equal(calls, 1);
  assert.equal(pendingReads(), 0);
});
