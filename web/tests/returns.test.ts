import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReturnContext, previewReturn, returnLineAmount, selectAll, splitRefund, hasReturnable, type ReturnContext } from "../src/lib/returns.ts";

// Same fixture as pgTAP 019: 3 units at 333, 5% discount, 10% tax → line total 1044 (949 + 95).
const raw = {
  invoice_id: "15900000-0000-0000-0000-000000000001", number: "TAX-1", currency: "USD", has_contact: true,
  credit_room_minor: "500", returned_minor: "0",
  lines: [{ invoice_line_id: "7", product_id: "p", name: "Taxed", qty_sold: "3000", qty_left: "3000", unit_minor: "333",
            discount_bp: 500, tax_bp: 1000, taxable_left: "949", tax_left: "95" }],
};

test("parses the server context with bigint amounts", () => {
  const c = parseReturnContext(raw);
  assert.equal(c.lines[0].qtyLeft, 3000n);
  assert.equal(c.creditRoom, 500n);
  assert.equal(c.hasContact, true);
  assert.throws(() => parseReturnContext({ ...raw, credit_room_minor: "1.5" }));
  assert.throws(() => parseReturnContext({}));
});

test("partial and closing returns match the server exactly (316+32, 316+32, 317+31)", () => {
  let c: ReturnContext = parseReturnContext(raw);
  const got: string[] = [];
  for (let i = 0; i < 3; i++) {
    const a = returnLineAmount(c.lines[0], 1000n);
    got.push(`${a.taxable}+${a.tax}`);
    const l = c.lines[0];
    c = { ...c, lines: [{ ...l, qtyLeft: l.qtyLeft - 1000n, taxableLeft: l.taxableLeft - a.taxable, taxLeft: l.taxLeft - a.tax }] };
  }
  assert.deepEqual(got, ["316+32", "316+32", "317+31"]);
  assert.equal(c.lines[0].taxableLeft, 0n);
  assert.equal(c.lines[0].taxLeft, 0n);
  assert.equal(hasReturnable(c), false);
});

test("refuses more than is left", () => {
  const c = parseReturnContext(raw);
  assert.throws(() => returnLineAmount(c.lines[0], 3001n));
  assert.deepEqual(returnLineAmount(c.lines[0], 0n), { taxable: 0n, tax: 0n, total: 0n });
});

test("full return equals the line total", () => {
  const c = parseReturnContext(raw);
  const p = previewReturn(c, selectAll(c));
  assert.equal(p.total, 1044n);
  assert.equal(p.tax, 95n);
});

test("credit first lowers the debt, the rest is refunded in cash", () => {
  const c = parseReturnContext(raw);
  assert.deepEqual(splitRefund(1044n, c, "credit_first"), { refund: 544n, credit: 500n });
  assert.deepEqual(splitRefund(300n, c, "credit_first"), { refund: 0n, credit: 300n });
  assert.deepEqual(splitRefund(1044n, c, "cash"), { refund: 1044n, credit: 0n });
  assert.deepEqual(splitRefund(1044n, { hasContact: false, creditRoom: 900n }, "credit_first"), { refund: 1044n, credit: 0n });
  assert.deepEqual(splitRefund(0n, c, "credit_first"), { refund: 0n, credit: 0n });
});
