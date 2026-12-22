import { test } from "node:test";
import assert from "node:assert/strict";
import { agingToday, amountDueToday, debtsToday, parseLinkedDebt, parseLinkedDebts, revaluationPreview, unbookedDifference } from "../src/lib/linked-debt.ts";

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

test("debts carry today's value: dearer, cheaper, no rate, and a debt whose booked part is zero", () => {
  const b = (contactId: string, amount: bigint, side: "receivable" | "payable" = "receivable") => ({ contactId, side, amount });
  const map = parseLinkedDebts([
    { ...row, contact_id: "up", book_minor: "100", due_minor: "150" },
    { ...row, contact_id: "down", book_minor: "100", due_minor: "80" },
    { ...row, contact_id: "norate", book_minor: "100", due_minor: null, rate: null },
    { ...row, contact_id: "hidden", book_minor: "0", due_minor: "40" },
    { ...row, contact_id: "gone", book_minor: "5", due_minor: "0" },
    { ...row, contact_id: "other", currency: "TRY", book_minor: "7", due_minor: "9" },
  ]);
  const got = debtsToday([b("up", 100n), b("up", 30n, "payable"), b("down", 100n), b("norate", 100n), b("hidden", 0n), b("gone", 5n), b("other", 7n), b("plain", 12n)], map, "SYP");
  assert.deepEqual(got.map((x) => `${x.side[0]}:${x.contactId}:${x.amount}`),
    ["r:up:150", "p:up:30", "r:down:80", "r:norate:100", "r:hidden:40", "r:other:7", "r:plain:12"]);
  assert.equal(unbookedDifference(map, "SYP"), 50n - 20n + 40n - 5n);
});

test("aging: linked rows and totals move to today's value and every bucket still adds up", () => {
  const c = (id: string, side: "receivable" | "payable", bal: string, cur: string, o1: string) => ({
    id, account_side: side, currency: "SYP", balance_minor: bal, current_minor: cur, overdue_1_30: o1, overdue_31_60: "0", overdue_60_plus: "0",
    credit_limit_minor: "300", utilization_pct: 0,
  });
  const summary = [{ account_side: "receivable" as const, currency: "SYP", total_minor: "110", current_minor: "43", overdue_1_30: "67", overdue_31_60: "0", overdue_60_plus: "0", debtors_count: 2 }];
  const linked = parseLinkedDebts([
    { ...row, contact_id: "a", book_minor: "100", due_minor: "151" },
    { ...row, contact_id: "z", book_minor: "0", due_minor: "20" },
  ]);
  const zero = { id: "z", account_side: "receivable" as const, currency: "SYP", balance_minor: "0", credit_limit_minor: "0", utilization_pct: 0 };
  const r = agingToday(summary, [c("a", "receivable", "100", "33", "67"), c("b", "receivable", "10", "10", "0"), zero], linked);
  assert.equal(r.contacts[0].balance_minor, "151");
  assert.equal(r.contacts[0].utilization_pct, 50);
  assert.equal(r.contacts[1].balance_minor, "10");
  assert.equal(r.contacts[2].balance_minor, "20");
  const s = r.summary[0];
  assert.equal(s.total_minor, "181");
  assert.equal(BigInt(s.current_minor) + BigInt(s.overdue_1_30) + BigInt(s.overdue_31_60) + BigInt(s.overdue_60_plus), 181n);
  assert.equal(s.current_minor, String(49 + 10 + 20));
  assert.equal(s.debtors_count, 3);
  assert.equal(summary[0].total_minor, "110"); // input untouched
});
