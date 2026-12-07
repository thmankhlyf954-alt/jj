import { test } from "node:test";
import assert from "node:assert/strict";
import { invoiceSearchFilter, mergeById, normSearch } from "../src/lib/invoice-search.ts";

test("search text becomes a safe filter on number and name", () => {
  assert.equal(normSearch(" فاتورة ٢٠٢٦ "), "فاتورة 2026");
  assert.equal(invoiceSearchFilter("S-٠٠١٢"), 'number.ilike."*s-0012*",party_name.ilike."*s-0012*"');
  assert.equal(invoiceSearchFilter("أبو أحمد"), 'number.ilike."*أبو أحمد*",party_name.ilike."*أبو أحمد*"');
  assert.equal(invoiceSearchFilter("a"), null, "one letter would match everything");
  assert.equal(invoiceSearchFilter("%_*,()\"'\\:."), null, "filter syntax is never sent");
  assert.equal(invoiceSearchFilter("x),id.eq.(1"), 'number.ilike."*x id eq 1*",party_name.ilike."*x id eq 1*"');
});

test("merge keeps one copy of each invoice, newest first", () => {
  const r = (id: string, at: string) => ({ id, created_at: at });
  assert.deepEqual(mergeById([r("a", "2026-12-02"), r("b", "2026-12-01")], [r("c", "2026-12-03"), r("a", "2026-12-02")]).map((x) => x.id), ["c", "a", "b"]);
});
