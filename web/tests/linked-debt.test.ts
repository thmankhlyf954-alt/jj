import { test } from "node:test";
import assert from "node:assert/strict";
import { amountDueToday, parseLinkedDebt, parseLinkedDebts, revaluationPreview } from "../src/lib/linked-debt.ts";

const row = { contact_id: "c1", link_currency: "USD", currency: "SYP", linked_minor: "150", rate: "12000", book_minor: "2250000", due_minor: "1800000" };

test("parses a linked debt with exact bigint amounts", () => {
  const d = parseLinkedDebt(row)!;
  assert.equal(d.linked, 150n);
  assert.equal(d.due, 1800000n);
  assert.equal(d.rate, "12000");
  assert.equal(parseLinkedDebt({ ...row, link_currency: null }), null);
  assert.throws(() => parseLinkedDebt({ ...row, book_minor: "1.5" }));
  assert.equal(parseLinkedDebt({ ...row, due_minor: null, rate: null })!.due, null);
});

test("the amount to collect is today's value when linked", () => {
  const map = parseLinkedDebts([row, { contact_id: "c2", link_currency: null }, "junk"]);
  assert.equal(map.size, 1);
  assert.equal(amountDueToday(2250000n, map.get("c1")), 1800000n);
  assert.equal(amountDueToday(2250000n, undefined), 2250000n);
  assert.equal(amountDueToday(2250000n, { ...map.get("c1")!, due: null }), 2250000n);
});

test("revaluation preview is due - book", () => {
  assert.equal(revaluationPreview(parseLinkedDebt(row)!), -450000n);
  assert.equal(revaluationPreview(parseLinkedDebt({ ...row, due_minor: "3750000", book_minor: "3250000" })!), 500000n);
});
