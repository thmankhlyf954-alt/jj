import { test } from "node:test";
import assert from "node:assert/strict";
import { countVerdict, denominationsFor, parseCashShift, shiftTotals, sumNotes } from "../src/lib/till.ts";

const raw = {
  cashbox_id: "cb", cashbox_name: "Main", currency: "USD", since: "2026-05-01T10:00:00Z",
  opening_minor: "2800", expected_minor: "3600",
  groups: { sales: { in: "1000", out: "0", count: 1 }, expenses: { in: "0", out: "300", count: 1 }, collections: { in: "100", out: "0", count: 1 } },
  sales_count: 1, last_count: { at: "2026-05-01T10:00:00Z", counted_minor: "2800", difference_minor: "-200" },
};

test("parses the server shift in a stable order with bigint amounts", () => {
  const s = parseCashShift(raw);
  assert.deepEqual(s.groups.map((g) => g.id), ["sales", "collections", "expenses"]);
  assert.equal(s.expected, 3600n);
  assert.equal(s.lastCount?.difference, -200n);
  assert.throws(() => parseCashShift({ ...raw, expected_minor: "1.5" }));
  assert.throws(() => parseCashShift({}));
});

test("opening + in - out reconciles to the expected cash", () => {
  const t = shiftTotals(parseCashShift(raw));
  assert.deepEqual(t, { cashIn: 1100n, cashOut: 300n, reconciles: true });
  assert.equal(shiftTotals(parseCashShift({ ...raw, expected_minor: "3601" })).reconciles, false);
});

test("count verdict", () => {
  assert.deepEqual(countVerdict(3600n, 3600n), { difference: 0n, kind: "exact" });
  assert.deepEqual(countVerdict(3600n, 3400n), { difference: -200n, kind: "short" });
  assert.deepEqual(countVerdict(3600n, 3650n), { difference: 50n, kind: "over" });
});

test("counting notes is exact in minor units", () => {
  assert.equal(sumNotes({ 5000: 3, 1000: 2, 100: 0 }, 0), 17000n);
  assert.equal(sumNotes({ 100: 2, 20: 1, 1: 3 }, 2), 22300n);
  assert.equal(sumNotes({ 50: -1, 10: 1.5 }, 2), 0n);
  assert.deepEqual(denominationsFor("SYP").slice(0, 2), [5000, 2000]);
  assert.deepEqual(denominationsFor("XXX"), []);
});

test("shift report text states the verdict exactly", async () => {
  const { shiftReportText } = await import("../src/lib/till.ts");
  const s = parseCashShift(raw);
  const fmt = (v: bigint) => (Number(v) / 100).toFixed(2);
  const t = shiftReportText({ shop: "Shop", shift: s, counted: 3400n, note: "late refund", by: "sara", format: fmt, now: new Date(2026, 4, 2, 21, 5) });
  assert.match(t, /المفروض في الصندوق: 36\.00 USD/);
  assert.match(t, /عجز: 2\.00 USD/);
  assert.match(t, /\+ مبيعات نقدية: 10\.00 USD/);
  assert.match(t, /- مصروفات: 3\.00 USD/);
  assert.match(t, /2026-05-02 21:05/);
  assert.match(shiftReportText({ shop: "S", shift: s, counted: 3600n, format: fmt }), /الصندوق مطابق/);
});
