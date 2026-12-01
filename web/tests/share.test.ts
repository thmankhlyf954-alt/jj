import { test } from "node:test";
import assert from "node:assert/strict";
import { arabicDate, arabicWeekday, clock, debtReminderText, dialCodeFor, normalizePhone, qtyText, receiptText, whatsappLink, type Receipt } from "../src/lib/share.ts";

test("Arabic day name and numeric date", () => {
  const d = new Date(2026, 11, 1, 20, 5);
  assert.equal(arabicWeekday(d), "الثلاثاء");
  assert.equal(arabicDate(d), "الثلاثاء 1/12/2026");
  assert.equal(clock(d), "20:05");
});

test("phone numbers become wa.me digits", () => {
  assert.equal(normalizePhone("0999 123 456", "963"), "963999123456");
  assert.equal(normalizePhone("+963 999-123-456", null), "963999123456");
  assert.equal(normalizePhone("00964 770 123 4567", null), "9647701234567");
  assert.equal(normalizePhone("٠٧٧٠١٢٣٤٥٦٧", "964"), "9647701234567");
  assert.equal(normalizePhone("0999123456", null), null); // local number, unknown country
  assert.equal(normalizePhone("", "963"), null);
  assert.equal(normalizePhone("12", "963"), null);
  assert.equal(dialCodeFor("syp"), "963");
  assert.equal(dialCodeFor("USD"), null);
});

test("WhatsApp links and reminder text", () => {
  assert.equal(whatsappLink("963999123456", "a b"), "https://wa.me/963999123456?text=a%20b");
  assert.equal(whatsappLink(null, "x"), "https://wa.me/?text=x");
  assert.match(debtReminderText({ name: "أبو أحمد", shop: "بقالة الأمل", amount: 25000n, currency: "USD", decimals: 2 }), /250\.00 \$/);
});

test("receipt text lists every item with quantity, price, line total, date and day", () => {
  const r: Receipt = {
    id: "i", number: "S-1", kind: "sales", createdAt: new Date(2026, 11, 1, 9, 30).toISOString(),
    partyName: "أبو أحمد", partyPhone: null, currency: "USD",
    lines: [{ name: "خبز", qtyMilli: 2000n, unitMinor: 150n }, { name: "حليب", qtyMilli: 1500n, unitMinor: 333n }],
    total: 800n, paid: 300n,
  };
  const t = receiptText(r, "بقالة الأمل", 2);
  assert.match(t, /الثلاثاء 1\/12\/2026/);
  assert.match(t, /2 × 1\.50 = 3\.00/);
  assert.match(t, /1\.5 × 3\.33 = 5\.00/);
  assert.match(t, /المجموع: 8\.00 \$/);
  assert.match(t, /الباقي دَين: 5\.00 \$/);
  assert.equal(qtyText(1250n), "1.25");
});

import { curShort, refTotalOf, showMoney } from "../src/lib/share.ts";

test("Syrian receipt: dollar prices at the invoice rate, the rate and the dollar total are printed", () => {
  const r: Receipt = {
    id: "i", number: "S-2", kind: "sales", createdAt: new Date(2026, 11, 1, 9, 30).toISOString(),
    partyName: null, partyPhone: null, currency: "SYP",
    // 2 kg ghee at 1.30$ with 1$ = 12,000 SYP: 15,600 SYP per kg, 31,200 SYP in all.
    lines: [{ name: "سمنة", qtyMilli: 2000n, unitMinor: 1560000n, refUnitMinor: 130n }],
    total: 3120000n, paid: 3120000n, fx: { base: "USD", rate: "12000.00000000" },
  };
  const t = receiptText(r, "بقالة الأمل", 2);
  assert.match(t, /2 × 15,600 \(1\.30\$\) = 31,200/);
  assert.match(t, /المجموع: 31,200 ل\.س/);
  assert.match(t, /سعر الصرف: 1\$ = 12,000 ل\.س/);
  assert.match(t, /المجموع بالدولار: 2\.60\$/);
  assert.equal(refTotalOf(r), 260n);
  assert.equal(refTotalOf({ ...r, lines: [...r.lines, { name: "خبز", qtyMilli: 1000n, unitMinor: 500000n }] }), null);
});

test("whole-number currencies hide only a zero fraction", () => {
  assert.equal(showMoney(1560000n, 2, "SYP"), "15,600");
  assert.equal(showMoney(1560050n, 2, "SYP"), "15,600.50");
  assert.equal(showMoney(130n, 2, "USD"), "1.30");
  assert.equal(curShort("SYP"), "ل.س");
  assert.equal(curShort("XYZ"), "XYZ");
});
