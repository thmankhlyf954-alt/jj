import test from "node:test";
import assert from "node:assert/strict";
import { finishesWithin, NEXT_WAIT_MS, savedInTime, saveWait, SAVE_WAIT_MS, within } from "../src/lib/save-wait.ts";
import { sharedRead, wrote } from "../src/lib/read-memo.ts";
import { isNetworkError } from "../src/lib/op-key.ts";

test("the wait ends as a lost connection, and is shorter right after one", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const a = saveWait(1_000);
  t.mock.timers.tick(SAVE_WAIT_MS - 1); assert.equal(a.aborted, false);
  t.mock.timers.tick(1); assert.equal(a.aborted, true); assert.ok(isNetworkError((a.reason as Error).message));
  savedInTime(false, 1_000);
  const b = saveWait(2_000); t.mock.timers.tick(NEXT_WAIT_MS); assert.equal(b.aborted, true);
  const c = saveWait(1_000 + 3 * 60_000); t.mock.timers.tick(NEXT_WAIT_MS); assert.equal(c.aborted, false);
  savedInTime(false, 5_000); savedInTime(true);
  const d = saveWait(6_000); t.mock.timers.tick(NEXT_WAIT_MS); assert.equal(d.aborted, false);
});

test("without a wait nothing is cut; work left behind goes on, and its late failure is quiet", async () => {
  const q = Promise.resolve(5); assert.equal(within(q), q);
  const ctl = new AbortController(); let done = false;
  const slow = new Promise<void>((ok, bad) => setTimeout(() => { done = true; bad(new Error("late")); }, 30));
  setTimeout(() => ctl.abort(), 5);
  assert.equal(await finishesWithin(slow, ctl.signal), false); assert.equal(done, false);
  await new Promise((r) => setTimeout(r, 50)); assert.equal(done, true);
  assert.equal(await finishesWithin(Promise.resolve(), new AbortController().signal), true);
  assert.equal(await finishesWithin(Promise.resolve(), ctl.signal), false);
});

test("a read never joins one that started before something was recorded", async () => {
  let n = 0; const read = () => sharedRead("x", async () => { const v = ++n; await new Promise((r) => setTimeout(r, 10)); return v; });
  const a = read(), b = read(); wrote(); const c = read();
  assert.deepEqual(await Promise.all([a, b, c]), [1, 1, 2]);
});
