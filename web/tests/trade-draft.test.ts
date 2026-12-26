import test from "node:test";
import assert from "node:assert/strict";
import { FRESH_MS, keepSent, readDraft, resolveSent, saveDraft, sendDraft, whenSettled } from "../src/lib/trade-draft.ts";
import { stepQty } from "../src/lib/money.ts";
import { checkNewItem, checkTrade } from "../src/lib/mistake-guard.ts";

const kv = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); }, m }; };
const shop = { orgId: "o", userId: "u", branchId: "b" };
type L = { key: number };
const draft = (n = 2, pay = "5") => ({ lines: Array.from({ length: n }, (_, i): L => ({ key: i })), credit: true, personId: "p", newPerson: "", newPhone: "", pay, ownMoney: false, dueDay: "" });
const later = () => Date.now() + FRESH_MS + 1000;
const never = async (): Promise<string | null> => { throw new Error("asked"); };
/** The app is closed while the sale is on its way: what is stored at that moment is all that is left. */
async function killed(s: ReturnType<typeof kv>, key: string | null, d = draft(), at = shop) {
  const copy = kv();
  let go = () => {};
  void sendDraft(at, "sales", () => d, (leaving) => { if (key) leaving(key); for (const [k, v] of s.m) copy.m.set(k, v); return new Promise<boolean>((ok) => { go = () => ok(true); }); }, s);
  await Promise.resolve(); go(); await whenSettled(at, "sales");
  s.m.clear(); for (const [k, v] of copy.m) s.m.set(k, v);
}

test("a draft is kept per person, branch and kind, dropped when emptied, and forgotten after a day", () => {
  const s = kv();
  saveDraft(shop, "sales", draft(), s, 1000);
  assert.equal(readDraft(shop, "sales", s, 2000)?.lines.length, 2);
  assert.equal(readDraft(shop, "purchase", s, 2000), null);
  assert.equal(readDraft({ ...shop, userId: "other" }, "sales", s, 2000), null);
  assert.equal(readDraft({ ...shop, branchId: "other" }, "sales", s, 2000), null);
  assert.equal(readDraft(shop, "sales", s, 1000 + 25 * 3600_000), null);
  saveDraft(shop, "sales", draft(0), s, 3000);
  assert.equal(readDraft(shop, "sales", s, 3000), null);
  s.setItem("sama-draft:o:u:b:sales", "{broken");
  assert.equal(readDraft(shop, "sales", s, 3000), null);
});

test("sold: nothing is left. Refused: it is a draft again. Thrown: the same", async () => {
  const s = kv();
  saveDraft(shop, "sales", draft(), s);
  await sendDraft(shop, "sales", () => draft(), async (leaving) => { leaving("k1"); assert.equal(readDraft(shop, "sales", s), null); return true; }, s);
  assert.equal(s.m.size, 0);
  await sendDraft(shop, "sales", () => draft(), async (leaving) => { leaving("k2"); return false; }, s);
  assert.equal(readDraft(shop, "sales", s)?.lines.length, 2);
  await assert.rejects(sendDraft(shop, "sales", () => draft(3), async () => { throw new Error("x"); }, s));
  assert.equal(readDraft(shop, "sales", s)?.lines.length, 3);
  assert.deepEqual(await resolveSent(shop, "sales", never, s, later()), { recorded: [], waiting: 0, restore: null });
});

test("the app closed on the way: back only when the server has no record of that very key", async () => {
  const s = kv();
  await killed(s, null);
  assert.equal((await resolveSent<L>(shop, "sales", never, s, later())).restore?.lines.length, 2, "it never left the phone: nobody to ask");
  await killed(s, "k1");
  assert.deepEqual(await resolveSent(shop, "sales", never, s, later()), { recorded: [], waiting: 1, restore: null }, "cannot ask: it waits");
  assert.deepEqual(await resolveSent(shop, "sales", async () => null, s, Date.now()), { recorded: [], waiting: 1, restore: null }, "still young: it may be on its way");
  const r = await resolveSent(shop, "sales", async (k) => { assert.equal(k, "k1"); return "S-7"; }, s, later());
  assert.deepEqual(r, { recorded: ["S-7"], waiting: 0, restore: null });
  assert.equal(s.m.size, 0, "it never comes back");
  await killed(s, "k2");
  assert.deepEqual(await resolveSent(shop, "sales", async () => "", s, later()), { recorded: [], waiting: 0, restore: null }, "in the queue: silent");
  assert.equal(s.m.size, 0);
});

test("another sale made meanwhile neither hides nor deletes one that waits", async () => {
  const s = kv();
  await killed(s, "x");
  await sendDraft(shop, "sales", () => draft(1), async (leaving) => { leaving("y"); return true; }, s);
  assert.deepEqual((await resolveSent(shop, "sales", async (k) => (k === "x" ? "S-1" : null), s, later())).recorded, ["S-1"]);
  await killed(s, "x2"); await killed(s, "z", draft(1));
  const r = await resolveSent<L>(shop, "sales", async () => null, s, later());
  assert.equal(r.restore?.lines.length, 2, "one at a time");
  keepSent(shop, "sales", r.restore!, s);
  assert.equal((await resolveSent<L>(shop, "sales", async () => null, s, later())).restore?.lines.length, 1);
  assert.equal((await resolveSent<L>(shop, "sales", never, s, later())).restore?.lines.length, 2);
});

test("the screen left while it saves: the next one waits for the answer", async () => {
  const s = kv();
  let answer = (_: boolean) => {};
  const run = sendDraft(shop, "sales", () => draft(), (leaving) => { leaving("k"); return new Promise((ok) => { answer = ok; }); }, s);
  let settled = false;
  const wait = whenSettled(shop, "sales").then(() => { settled = true; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(settled, false);
  answer(true); await run; await wait;
  assert.equal(s.m.size, 0);
});

test("an answer lost with no queue to take over: never stored as unsold, and asked about by its key", async () => {
  const s = kv();
  await sendDraft(shop, "purchase", () => draft(), async (leaving) => { leaving("own"); return "unknown"; }, s);
  assert.equal(readDraft(shop, "purchase", s), null);
  assert.deepEqual((await resolveSent(shop, "purchase", async () => "P-1", s, later())).recorded, ["P-1"]);
  // Pressed again with the same key and answered: nothing is left of either attempt.
  await sendDraft(shop, "purchase", () => draft(), async (leaving) => { leaving("own2"); return "unknown"; }, s);
  await sendDraft(shop, "purchase", () => draft(), async (leaving) => { leaving("own2"); return true; }, s);
  assert.equal(s.m.size, 0);
  // Lost before anything left the phone: a plain draft.
  await sendDraft(shop, "purchase", () => draft(), async () => "unknown", s);
  assert.equal(readDraft(shop, "purchase", s)?.lines.length, 2);
});

test("two checks at once give the invoice back once", async () => {
  const s = kv();
  await killed(s, "k");
  const slow = () => new Promise<null>((ok) => setTimeout(() => ok(null), 15));
  const both = await Promise.all([resolveSent<L>(shop, "sales", slow, s, later()), resolveSent<L>(shop, "sales", slow, s, later())]);
  assert.equal(both.filter((r) => r.restore).length, 1);
  assert.equal(s.m.size, 0);
});

test("minus never raises a quantity and never makes it nothing", () => {
  assert.equal(stepQty(1500n, -1000n), 500n);
  assert.equal(stepQty(500n, -1000n), 500n);
  assert.equal(stepQty(1000n, -1000n), 1000n);
  assert.equal(stepQty(3000n, -1000n), 2000n);
  assert.equal(stepQty(500n, 1000n), 1500n);
  assert.equal(stepQty(0n, -1000n), 1000n);
});

test("the guard speaks of a saved price under the cost, and of an item already saved", () => {
  const p = { id: "a", name: "قطعه", price_minor: "6400", cost_minor: "8000" };
  assert.deepEqual(checkTrade("sales", [{ productId: "a", name: p.name, qtyMilli: 1000n, unitMinor: 6400n }], [p]).map((w) => w.rule), ["below-cost"]);
  assert.deepEqual(checkTrade("sales", [{ productId: "a", name: p.name, qtyMilli: 1000n, unitMinor: 9000n }], [{ ...p, price_minor: "9000" }]), []);
  assert.deepEqual(checkNewItem("قطعة ", [p]).map((w) => w.rule), ["same-item"]);
  assert.deepEqual(checkNewItem("سكر", [p]), []);
});
