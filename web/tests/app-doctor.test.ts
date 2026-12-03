import { test } from "node:test";
import assert from "node:assert/strict";
import { doctorReport, repairStorage, runChecks, summary, topFrame, type Check } from "../src/lib/app-doctor.ts";

function store(init: Record<string, string>) {
  const m = new Map(Object.entries(init));
  return {
    get length() { return m.size; },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    removeItem: (k: string) => { m.delete(k); },
    map: m,
  };
}

test("repairStorage removes unreadable saved copies but never offline sales or operation keys", () => {
  const kv = store({
    "sama-cache:products:o:USD": "{broken",
    "sama-cache:customers:o:USD": "[]",
    "sama-today:o": "not json",
    "sama-fx:o": "{\"local\":\"SYP\",\"rate\":\"-5\"}",
    "sama-fx:p": "{\"local\":\"SYP\",\"rate\":\"13000\"}",
    "sama-outbox:o:u": "{broken",
    "sama-op:u:trade:o:1": "{broken",
    "other-app": "{broken",
  });
  const r = repairStorage(kv);
  assert.deepEqual(r.removed.sort(), ["sama-cache:products:o:USD", "sama-fx:o", "sama-today:o"]);
  assert.equal(r.checked, 7);
  assert.ok(kv.map.has("sama-outbox:o:u"));
  assert.ok(kv.map.has("sama-op:u:trade:o:1"));
  assert.ok(kv.map.has("other-app"));
});

test("runChecks turns a throwing or hanging check into a failure and keeps going", async () => {
  const checks: Check[] = [
    { id: "a", title: ["أ", "a"], where: "lib/a.ts", run: async () => ({ status: "ok", detail: ["", ""] }) },
    { id: "b", title: ["ب", "b"], where: "lib/b.ts", run: async () => { throw new TypeError("x is undefined"); } },
    { id: "c", title: ["ج", "c"], where: "lib/c.ts", run: () => new Promise(() => {}) },
    { id: "d", title: ["د", "d"], where: "lib/d.ts", run: async () => ({ status: "fixed", detail: ["", "resent 2 sales"] }) },
  ];
  const seen: string[] = [];
  const res = await runChecks(checks, (r) => seen.push(r.id), 50);
  assert.deepEqual(seen, ["a", "b", "c", "d"]);
  assert.equal(res[1].status, "fail");
  assert.match(res[1].error ?? "", /TypeError: x is undefined/);
  assert.match(res[2].error ?? "", /timeout/);
  assert.deepEqual(summary(res), { ok: 1, fixed: 1, warn: 0, fail: 2 });
  const text = doctorReport(res, { build: "123", device: "Android", at: "2026-12-03" });
  assert.match(text, /\[FAIL\] b @ lib\/b\.ts/);
  assert.match(text, /\[FIXED\] d @ lib\/d\.ts: resent 2 sales/);
  assert.doesNotMatch(text, /\] a @/);
});

test("topFrame finds the first file:line in a stack", () => {
  assert.equal(topFrame("TypeError: x\n    at f (https://app.test/_next/static/chunks/page-abc.js:1:2345)\n"), "/_next/static/chunks/page-abc.js:1:2345");
  assert.equal(topFrame(null), null);
});
