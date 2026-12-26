import test from "node:test";
import assert from "node:assert/strict";
import { forgetSent, markSent, readDraft, resolveSent, saveDraft } from "../src/lib/trade-draft.ts";
import { operationKey, settleOperation, type KeyStore } from "../src/lib/op-key.ts";
import { stepQty } from "../src/lib/money.ts";
import { checkNewItem, checkTrade } from "../src/lib/mistake-guard.ts";

const kv = (): KeyStore => { const m = new Map<string, string>(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); }, keys: () => [...m.keys()] }; };
const shop = { orgId: "o", userId: "u" };
const draft = (n = 2) => ({ lines: Array.from({ length: n }, (_, i) => ({ key: i })), credit: true, personId: "p", newPerson: "", newPhone: "", pay: "5", ownMoney: false, dueDay: "" });

test("a draft is kept per person and kind, dropped when emptied, and forgotten after a day", () => {
  const s = kv();
  saveDraft(shop, "sales", draft(), s, 1000);
  assert.equal(readDraft(shop, "sales", s, 2000)?.lines.length, 2);
  assert.equal(readDraft(shop, "purchase", s, 2000), null);
  assert.equal(readDraft({ ...shop, userId: "other" }, "sales", s, 2000), null);
  assert.equal(readDraft(shop, "sales", s, 1000 + 25 * 3600_000), null);
  saveDraft(shop, "sales", draft(0), s, 3000);
  assert.equal(readDraft(shop, "sales", s, 3000), null);
  s.setItem("sama-draft:o:u:sales", "{broken");
  assert.equal(readDraft(shop, "sales", s, 3000), null);
});

test("a sale sent before the app closed comes back only when the server never recorded it", async () => {
  const run = async (sent: boolean, ask: (k: string) => Promise<string | null>) => {
    const s = kv();
    saveDraft(shop, "sales", draft(), s, 1000); markSent(shop, "sales", s);
    assert.equal(readDraft(shop, "sales", s, 1000), null, "a sent invoice is not a draft");
    if (sent) operationKey("u:trade:o:sales", { a: 1 }, "shop-sale", "2026-12-26", s, 1000);
    return { s, r: await resolveSent(shop, "sales", ask, s, s, 2000) };
  };
  const never = async (): Promise<string | null> => { throw new Error("asked"); };
  assert.equal((await run(false, never)).r.state, "restore", "it never left the phone: nobody to ask");
  assert.equal((await run(true, async () => null)).r.state, "restore");
  const done = await run(true, async (k) => { assert.match(k, /^shop-sale-/); return "S-7"; });
  assert.deepEqual(done.r, { state: "recorded", number: "S-7" });
  assert.equal((await resolveSent(shop, "sales", never, done.s, done.s, 2000)).state, "none");
  const off = await run(true, async () => { throw new Error("offline"); });
  assert.equal(off.r.state, "waiting");
  assert.equal((await resolveSent(shop, "sales", async () => null, off.s, off.s, 3000)).state, "restore", "asked again later");
});

test("found recorded by another check while asking: it does not come back", async () => {
  const s = kv();
  saveDraft(shop, "sales", draft(), s, 1000); markSent(shop, "sales", s);
  operationKey("u:trade:o:sales", { a: 1 }, "shop-sale", "2026-12-26", s, 1000);
  const r = await resolveSent(shop, "sales", async () => { settleOperation("u:trade:o:sales", s); forgetSent(shop, "sales", s); return null; }, s, s, 2000);
  assert.equal(r.state, "none");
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
