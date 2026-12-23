import assert from "node:assert/strict";
import test from "node:test";
import { allDone, loadStartDone, nextStep } from "../src/lib/start-guide.ts";

type Reply = { data: unknown[] | null; error: Error | null };
/** Answers by table; a sales query that asks for a customer gets `debt`. */
const sb = (a: { item: Reply; sale: Reply; debt: Reply }) => ({ from: (t: string) => {
  let named = false;
  const q = { select: () => q, eq: () => q, not: () => { named = true; return q; }, limit: () => Promise.resolve(t === "v_products_safe" ? a.item : named ? a.debt : a.sale) };
  return q;
} }) as never;
const some: Reply = { data: [{ id: "x" }], error: null }, none: Reply = { data: [], error: null };

test("the guide follows what the shop recorded", async () => {
  const fresh = await loadStartDone(sb({ item: none, sale: none, debt: none }), "o");
  assert.equal(nextStep(fresh), "item");
  const sold = await loadStartDone(sb({ item: some, sale: some, debt: none }), "o");
  assert.deepEqual(sold, { item: true, sale: true, debt: false });
  assert.equal(nextStep(sold), "debt");
  const all = await loadStartDone(sb({ item: some, sale: some, debt: some }), "o");
  assert.ok(allDone(all));
  assert.equal(nextStep(all), null);
});

test("nothing is guessed when a figure cannot be read", async () => {
  await assert.rejects(loadStartDone(sb({ item: some, sale: { data: null, error: new Error("offline") }, debt: none }), "o"));
});
