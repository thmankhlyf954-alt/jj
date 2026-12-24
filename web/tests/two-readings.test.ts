import test from "node:test";
import assert from "node:assert/strict";
import { alike, pairUp, readAmount, readQuantity } from "../src/lib/two-readings.ts";
import { mergePage, repeatedNames, rowMinor } from "../src/lib/notebook.ts";
import { mergeSpoken, nearItems } from "../src/lib/spoken-sale.ts";
import { encodeWav, hasSound, toBase64 } from "../src/lib/recorder.ts";

test("a written amount is read only when it can mean one thing", () => {
  const good: Array<[string, string]> = [["١٢٥٠٠", "12500"], ["12,500", "12500"], ["1,234,567", "1234567"], ["١٢٬٥٠٠", "12500"], [" 850 ", "850"], ["12.50", "12.50"], ["1,250.75", "1250.75"], ["007", "7"], ["۳۲۵", "325"], ["١٢٫٥", "12.5"]];
  for (const [a, b] of good) assert.equal(readAmount(a), b, a);
  for (const a of ["1.500", "12,5", "1,25", "12,50", "1.250.000", "0", "0.00", "", "٨؟٠", "5000 ل", "-50", "1/2", "1500 500", "1 500", "1500\n500", "12 500 x", "1234567890123", null, 5, undefined]) assert.equal(readAmount(a), null, String(a));
});

test("a spoken quantity", () => {
  for (const [a, b] of [["2", "2"], ["0.5", "0.5"], ["٣", "3"], ["1.50", "1.5"], ["2.0", "2"], ["10", "10"]]) assert.equal(readQuantity(a), b);
  for (const a of ["0", "", "نص", "1,5", "-1", "123456", null]) assert.equal(readQuantity(a), null);
});

const row = (name: string, amount: string, y: number, struck = false) => ({ name, amount, struck, box_2d: [y, 50, y + 40, 950] });
const page = (...rows: unknown[]) => ({ page_kind: "list", rows, total: "" });

test("an amount is kept only when both readings agree; otherwise it is empty, with what each saw", () => {
  const p = mergePage([page(row("أبو محمد", "١٢٥٠٠", 100), row("خالد", "3250", 150), row("أم علي", "850", 200)), page(row("ابو محمد", "12,500", 101), row("خالد", "8250", 149), row("أم علي", "", 201))]);
  assert.deepEqual(p.rows.map((r) => [r.name, r.amount, r.hints]), [["أبو محمد", "12500", []], ["خالد", "", ["3250", "8250"]], ["أم علي", "", ["850"]]]);
  assert.equal(p.rows[0].otherName, null); // only the hamza differs
});

test("a row one reading missed is kept without an amount, and no other row is shifted", () => {
  const p = mergePage([page(row("علي", "100", 100), row("حسن", "200", 150), row("زياد", "300", 200)), page(row("علي", "100", 100), row("زياد", "300", 200))]);
  assert.deepEqual(p.rows.map((r) => [r.name, r.amount]), [["علي", "100"], ["حسن", ""], ["زياد", "300"]]);
});

test("crossed out in either reading is not a debt; the page's total needs both; junk is survived", () => {
  const p = mergePage([{ ...page(row("ياسر", "7400", 10, true)), total: "٤٧٣٢٥" }, { ...page(row("ياسر", "7400", 10)), total: "47,325" }]);
  assert.equal(p.rows[0].struck, true); assert.equal(p.total, "47325");
  assert.equal(mergePage([{ ...page(), total: "5" }, { ...page(), total: "6" }]).total, null);
  for (const bad of [null, [], [null, 5], [{ rows: "x" }, { rows: [null, 3, { name: 5 }] }], "x"]) assert.deepEqual(mergePage(bad).rows, []);
  assert.equal(mergePage([page({ name: "س", amount: "5", box_2d: [900, 0, 100, 5] }), page()]).rows[0].band, null);
});

test("the old lira is divided by 100 exactly, or refused", () => {
  assert.equal(rowMinor("12500", false, 2), 1250000n);
  assert.equal(rowMinor("12500", true, 2), 12500n); // 125.00
  assert.equal(rowMinor("1,250,050", true, 2), 1250050n);
  assert.equal(rowMinor("12.5", true, 2), null);
  for (const t of ["", "0", "abc", "1.500"]) { assert.equal(rowMinor(t, false, 2), null); assert.equal(rowMinor(t, true, 2), null); }
  assert.deepEqual([...repeatedNames([{ id: 1, name: "أبو علي" }, { id: 2, name: "ابو علي" }, { id: 3, name: "زيد" }, { id: 4, name: "" }])], [1, 2]);
});

test("pairs keep both orders and lose nothing, for thousands of random pages", () => {
  let seed = 3; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let k = 0; k < 3000; k++) {
    const truth = Array.from({ length: 1 + rnd(12) }, (_, i) => `اسم${i}زبون${rnd(1000)}`);
    const pick = () => truth.map((name, i) => ({ name, amount: String(100 + i * 7 + (rnd(5) === 0 ? 1 : 0)), i })).filter(() => rnd(6) !== 0);
    const a = pick(), b = pick();
    const pairs = pairUp(a, b, (x, y) => (alike(x.name, y.name) === 1 ? 2 : 0));
    assert.deepEqual(pairs.flatMap(([x]) => (x ? [x] : [])), a); assert.deepEqual(pairs.flatMap(([, y]) => (y ? [y] : [])), b);
    for (const [x, y] of pairs) if (x && y) assert.equal(x.name, y.name);
    const merged = mergePage([page(...a.map((r) => row(r.name, r.amount, 50 + r.i * 60))), page(...b.map((r) => row(r.name, r.amount, 50 + r.i * 60)))]);
    for (const m of merged.rows) if (m.amount) assert.ok(a.some((r) => r.name === m.name && r.amount === m.amount) && b.some((r) => r.name === m.name && r.amount === m.amount), "an amount only one reading saw was kept");
  }
});

const items = [{ id: "s", name: "سكر 1 كغ" }, { id: "t5", name: "شاي 500 غ" }, { id: "tk", name: "شاي كيلو" }, { id: "r", name: "رز فرط" }];
const folk = [{ id: "m", name: "أبو محمد" }, { id: "a", name: "أبو علي" }];
const said = (o: object = {}) => ({ heard: "أبو محمد أخد 2 سكر وكيلو شاي بالدين", intent: "sale", customer: "أبو محمد", payment: "credit", paid: "",
  items: [{ said: "سكر", product_name: "سكر 1 كغ", qty: "2", unit_price: "" }, { said: "شاي", product_name: "شاي كيلو", qty: "1", unit_price: "" }], ...o });

test("a sale both readings agree on is filled in whole, with no price made up", () => {
  const s = mergeSpoken([said(), said({ customer: "ابو محمد" })], items, folk);
  assert.equal(s.isSale, true); assert.equal(s.customerId, "m"); assert.equal(s.credit, true); assert.equal(s.paid, "");
  assert.deepEqual(s.lines.map((l) => [l.productId, l.qty, l.price]), [["s", "2", ""], ["tk", "1", ""]]);
});

test("whatever the readings differ on is left to the shopkeeper", () => {
  const s = mergeSpoken([said({ paid: "500", items: [{ said: "سكر", product_name: "سكر 1 كغ", qty: "2", unit_price: "250" }, { said: "شاي", product_name: "شاي كيلو", qty: "1", unit_price: "" }] }),
    said({ customer: "أبو علي", payment: "cash", paid: "", items: [{ said: "سكر", product_name: "سكر 1 كغ", qty: "12", unit_price: "" }, { said: "شاي", product_name: "شاي 500 غ", qty: "1", unit_price: "" }] })], items, folk);
  assert.equal(s.customerId, null); assert.equal(s.customer, ""); assert.deepEqual(s.customerHints, ["أبو محمد", "أبو علي"]);
  assert.equal(s.credit, null); assert.equal(s.paid, ""); assert.deepEqual(s.paidHints, ["500"]);
  assert.equal(s.lines[0].qty, ""); assert.deepEqual(s.lines[0].qtyHints, ["2", "12"]); assert.equal(s.lines[0].price, ""); assert.deepEqual(s.lines[0].priceHints, ["250"]);
  assert.equal(s.lines[1].productId, null); assert.deepEqual(s.lines[1].options.slice(0, 2).sort(), ["t5", "tk"]);
});

test("«took two and paid 500» is never taken as paid in full", () => {
  for (const [p, q] of [["500", "500"], ["500", ""], ["", "500"]]) {
    const s = mergeSpoken([said({ payment: "cash", paid: p }), said({ payment: "cash", paid: q })], items, folk);
    assert.equal(s.credit, null); assert.equal(s.customerId, "m");
  }
  assert.equal(mergeSpoken([said({ payment: "cash" }), said({ payment: "cash" })], items, folk).credit, false);
});

test("an item the shop does not have is never matched by itself; a name shared by two is asked about", () => {
  const s = mergeSpoken([said({ items: [{ said: "بسكويت", product_name: "بسكويت", qty: "1", unit_price: "" }] }), said({ items: [{ said: "بسكويت", product_name: "", qty: "1", unit_price: "" }] })], items, [...folk, { id: "m2", name: "ابو محمد" }]);
  assert.equal(s.lines[0].productId, null); assert.equal(s.customerId, null); assert.equal(s.customer, ""); assert.deepEqual(s.customerHints, ["أبو محمد"]);
  assert.equal(mergeSpoken([said({ intent: "other" }), said()], items, folk).isSale, false);
  assert.equal(mergeSpoken([said({ customer: "سامر" }), said({ customer: "سامر" })], items, folk).customer, "سامر");
  for (const bad of [null, [], [null, null], [{ items: 5 }, { items: [null] }]]) assert.equal(mergeSpoken(bad, items, folk).isSale, false);
  assert.ok(nearItems("السكر", items).includes("s")); assert.deepEqual(nearItems("مازوت", items), []);
});

test("the recording is a correct WAV, and silence is not sent", () => {
  const w = encodeWav(new Float32Array([0, 1, -1, 2]));
  const v = new DataView(w.buffer);
  assert.equal(w.length, 52); assert.equal(new TextDecoder().decode(w.subarray(0, 4)), "RIFF"); assert.equal(v.getUint32(24, true), 16000); assert.equal(v.getUint32(40, true), 8);
  assert.deepEqual([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true), v.getInt16(50, true)], [0, 32767, -32767, 32767]);
  assert.equal(toBase64(new Uint8Array([1, 2, 3])), "AQID");
  assert.equal(hasSound(new Float32Array(32000)), false); assert.equal(hasSound(new Float32Array(32000).fill(0.2)), true);
});
