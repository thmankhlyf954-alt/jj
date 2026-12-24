import test from "node:test";
import assert from "node:assert/strict";
import { alike, pairUp, readAmount, readQuantity } from "../src/lib/two-readings.ts";
import { rowMinor, thousands } from "../src/lib/notebook.ts";
import { isPlain, mergeSpoken, nearItems } from "../src/lib/spoken-sale.ts";
import { numbersSaid } from "../src/lib/spoken-numbers.ts";
import { dropDraft, readDraft, saveDraft, settleRow } from "../src/lib/notebook-draft.ts";
import { writeOutbox } from "../src/lib/outbox.ts";
import { isShareCancel } from "../src/lib/share.ts";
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

test("the old lira is divided by 100 exactly, or refused", () => {
  assert.equal(rowMinor("12500", false, 2), 1250000n);
  assert.equal(rowMinor("12500", true, 2), 12500n); // 125.00
  assert.equal(rowMinor("1,250,050", true, 2), 1250050n);
  assert.equal(rowMinor("12.5", true, 2), null);
  for (const t of ["", "0", "abc", "1.500"]) { assert.equal(rowMinor(t, false, 2), null); assert.equal(rowMinor(t, true, 2), null); }
  assert.equal(thousands("560"), "560000"); assert.equal(thousands("٥٦٠"), "560000");
  for (const t of ["", "1.5", "abc", "1234567890"]) assert.equal(thousands(t), null);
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
  }
});

test("the numbers of a sentence are worked out here, in the dialect", () => {
  const T: Array<[string, number[]]> = [["أبو محمد أخذ الاثنين سكر وكيلو شاي", [2]], ["بيع خمس كولا بخمس عشر ألف", [5, 15000]], ["بيع خمس كولا بخمستعشر ألف", [5, 15000]], ["ياسر عليه سبعة آلاف وخمسمية", [7500]],
    ["كيلو ونص سكر وربع كيلو قهوة", [1.5, 0.25]], ["كيلوين ونص رز", [2.5]], ["سكرتين وشاي", [2]], ["خمسة وعشرين بيضة ومية وخمسين كيس", [25, 150]], ["2 سكر و 3 شاي ب 15,000", [2, 3, 15000]], ["٣ شاي", [3]],
    ["مية وخمسة وعشرين ألف", [125000]], ["مليون وخمسمية وثمانين ألف", [1580000]], ["بألفين", [2000]], ["بالدين وعلى الحساب", []], ["كيلو إلا ربع لحمة", [0.75]], ["كيلوين إلا ربع", [1.75]], ["تلاتة كيلو ونص", [3.5]], ["خمستالاف", [5000]], ["عشرتلاف", [10000]], ["نص كيلو", [0.5]], ["اتنين ونص", [2.5]], ["تلات سكر وأربع شاي", [3, 4]], ["", []]];
  for (const [t, n] of T) assert.deepEqual(numbersSaid(t), n, t);
});

const items = [{ id: "s", name: "سكر 1 كغ" }, { id: "t5", name: "شاي 500 غ" }, { id: "tk", name: "شاي كيلو" }, { id: "r", name: "رز فرط" }, { id: "b", name: "صابون غار" }, { id: "k", name: "كولا" }];
const folk = [{ id: "m", name: "أبو محمد" }, { id: "a", name: "أبو علي" }];
const said = (o: object = {}) => ({ heard: "أبو محمد أخد 2 سكر وشاي كيلو بالدين", intent: "sale", customer: "أبو محمد", payment: "credit", paid: "",
  items: [{ said: "سكر", qty: "2", unit_price: "", line_total: "" }, { said: "شاي كيلو", qty: "1", unit_price: "", line_total: "" }], ...o });
const one = (name: string, qty: string, o: object = {}) => ({ said: name, qty, unit_price: "", line_total: "", ...o });

test("a sale both readings agree on is filled in whole, with no price made up", () => {
  const s = mergeSpoken([said(), said({ customer: "ابو محمد" })], items, folk);
  assert.equal(s.isSale, true); assert.equal(s.customerId, "m"); assert.equal(s.credit, true); assert.equal(s.paid, ""); assert.deepEqual(s.missed, []);
  assert.deepEqual(s.lines.map((l) => [l.productId, l.qty]), [["s", "2"], ["tk", "1"]]);
});

test("the same slip in both readings is caught by the sentence itself (measured: «الاثنين سكر» came back as 1, twice)", () => {
  const slip = said({ heard: "أبو محمد أخذ الاثنين سكر وكيل الشاي بالدين", items: [one("سكر", "1"), one("شاي", "1")] });
  const s = mergeSpoken([slip, slip], items, folk);
  assert.deepEqual(s.lines.map((l) => [l.qty, l.qtyHints]), [["", ["2"]], ["", ["2"]]]);
  const soap = said({ heard: "بعد ثلاث الصابون وكيل رزنقدي", customer: "", payment: "cash", items: [one("صابون", "1")] });
  const t = mergeSpoken([soap, soap], items, folk);
  assert.equal(t.lines[0].productId, "b"); assert.equal(t.lines[0].qty, ""); assert.equal(t.credit, null); assert.ok(t.missed.includes("رزنقدي"));
  const price = said({ heard: "قطعتين صابون بألفين الوحدة", customer: "", items: [one("صابون", "2", { unit_price: "1000" })] });
  const u = mergeSpoken([price, price], items, folk);
  assert.equal(u.lines[0].qty, ""); assert.deepEqual(u.lines[0].priceHints, ["1000"]);
});

test("a quantity counts only beside its own item, and a price only as what it was said for", () => {
  const more = [...items, { id: "q", name: "قهوة" }, { id: "p1", name: "بيبسي 1 لتر" }, { id: "g", name: "شاحن" }, { id: "kc", name: "كرتونة بيض" }];
  const twice = (h: string, list: unknown[], o: object = {}) => { const r = said({ heard: h, customer: "", payment: "unknown", items: list, ...o }); return mergeSpoken([r, r], more, folk); };
  const q = (h: string, list: unknown[], o: object = {}) => twice(h, list, o).lines.map((l) => l.qty);
  // Right as said.
  assert.deepEqual(q("كيلو سكر واتنين صابون", [one("سكر", "1"), one("صابون", "2")]), ["1", "2"]);
  assert.deepEqual(q("سكر 2 وصابون 3", [one("سكر", "2"), one("صابون", "3")]), ["2", "3"]);
  assert.deepEqual(q("سكرتين وصابون", [one("سكرتين", "2"), one("صابون", "1")]), ["2", "1"]);
  assert.deepEqual(q("كيلو إلا ربع سكر", [one("سكر", "0.75")]), ["0.75"]);
  assert.deepEqual(q("تلاتة كيلو ونص سكر", [one("سكر", "3.5")]), ["3.5"]);
  assert.deepEqual(q("عشر بيضات", [one("بيض", "10")]), ["10"]);
  assert.deepEqual(q("نص كيلو سكر وكرتونة بيض", [one("سكر", "0.5"), one("كرتونة بيض", "1")]), ["0.5", "1"]); // saved by the carton
  // Swapped, lost or invented.
  assert.deepEqual(q("كيلو سكر واتنين صابون", [one("سكر", "2"), one("صابون", "1")]), ["", ""]);
  assert.deepEqual(q("تلاتة سكر وخمسة صابون", [one("صابون", "3"), one("سكر", "5")]), ["", ""]);
  assert.deepEqual(q("3 كولا ب 5", [one("كولا", "5", { unit_price: "3" })]), [""]);
  assert.deepEqual(q("2 سكر", [one("2 سكر", "1")]), [""]);
  assert.deepEqual(q("كيلو إلا ربع سكر", [one("سكر", "0.25")]), [""]);
  assert.deepEqual(q("شاحنين", [one("شاحن", "1")]), [""]);
  assert.deepEqual(q("كيلو سكر", [one("سكر", "2")]), [""]);
  // Grams and cartons are not pieces.
  assert.deepEqual(q("200 غرام قهوة", [one("قهوة", "200")]), [""]);
  assert.deepEqual(q("كرتونة كولا", [one("كولا", "1")]), [""]);
  assert.deepEqual(q("كرتونتين كولا", [one("كولا", "2")]), [""]);
  // Another size is not the item.
  assert.equal(twice("بيبسي 2 لتر", [one("بيبسي 2 لتر", "1")]).lines[0].productId, null);
  const own = twice("تلاتة بيبسي 1 لتر", [one("بيبسي 1 لتر", "3")]).lines[0]; assert.deepEqual([own.productId, own.qty], ["p1", "3"]);
  // A price is shown and never used; it does not take the quantity away.
  for (const [h, x] of [["خمس كولا بخمستعشر ألف", { line_total: "15000" }], ["خمس كولا بألفين الوحدة", { unit_price: "2000" }], ["خمس كولا كل واحدة بألفين", { unit_price: "2000" }], ["خمس كولا بألفين ليرة الوحدة", { unit_price: "2000" }]] as const)
    { const l = twice(h, [one("كولا", "5", x)]).lines[0]; assert.deepEqual([l.qty, l.priceHints], ["5", [Object.values(x)[0]]], h); }
  // Units after the item, across «من», and packs of another size.
  for (const [h, n, v] of [["قهوة 200 غرام", "قهوة", "200"], ["وقية قهوة", "قهوة", "1"], ["وقيتين قهوة", "قهوة", "2"], ["كولا كرتونة", "كولا", "1"], ["كرتونة من الكولا", "كولا", "1"], ["صابون دزينة", "صابون", "1"], ["كولا كرتونتين", "كولا", "2"]])
    assert.deepEqual(q(h, [one(n, v)]), [""], h);
  const sizes = [{ id: "t", name: "شاي 500 غ" }, { id: "s5", name: "سكر 5 كغ" }, { id: "rz", name: "تمن" }, { id: "w", name: "مية" }, { id: "f1", name: "طحين زيرو" }, { id: "f2", name: "طحين أسمر" }, { id: "eg", name: "بيض" }, { id: "oil", name: "زيت" }];
  const z = (h: string, list: unknown[], o: object = {}) => { const r = said({ heard: h, customer: "", payment: "unknown", items: list, ...o }); return mergeSpoken([r, r], sizes, folk).lines.map((l) => [l.productId, l.qty]); };
  assert.deepEqual(z("كيلو شاي", [one("شاي", "1")]), [["t", ""]]);
  assert.deepEqual(z("2 كيلو سكر", [one("سكر", "2")]), [["s5", ""]]);
  assert.deepEqual(z("200 غرام شاي", [one("شاي", "200")]), [["t", ""]]);
  assert.deepEqual(z("شاي 500 غرام", [one("شاي 500 غرام", "1")]), [["t", "1"]]);
  assert.deepEqual(z("تلاتة شاي 500 غرام", [one("شاي 500 غرام", "3")]), [["t", "3"]]);
  assert.deepEqual(z("كيلو تمن", [one("تمن", "1")]), [["rz", "1"]]);
  assert.deepEqual(z("تلات قناني مية", [one("مية", "3")]), [["w", "3"]]);
  assert.deepEqual(z("كيلو طحين وتلات بيضات", [one("طحين", "1"), one("بيضات", "3")]), [[null, "1"], ["eg", "3"]]);
  assert.deepEqual(z("خمس ليترات زيت", [one("زيت", "5")]), [["oil", "5"]]);
  // Numbers after their items, and the ones nobody can place.
  assert.deepEqual(q("سكر 2، شاي 3، صابون 4", [one("سكر", "2"), one("شاي", "3"), one("صابون", "4")]), ["2", "3", "4"]);
  assert.deepEqual(q("سكر 2 صابون", [one("سكر", "1"), one("صابون", "2")]), ["", ""]);
  assert.deepEqual(q("كولا ب 5 سكر", [one("كولا", "1"), one("سكر", "5")]), ["", ""]);
  assert.deepEqual(q("كيلو و نص سكر", [one("سكر", "0.5")]), [""]);
  assert.deepEqual(q("2 كيلو من السكر", [one("سكر", "2")]), ["2"]);
  // Paid.
  const pay = (h: string) => twice(h, [one("سكر", "1")], { customer: "أبو علي", payment: "credit", paid: "3000" }).paid;
  assert.equal(pay("أبو علي أخد سكر ودفع 3000"), "3000"); assert.equal(pay("أبو علي أخد سكر وانطاني 3000"), "3000");
  assert.equal(pay("أبو علي أخد سكر دفع وباقي 3000"), ""); assert.equal(pay("أبو علي أخد سكر ما دفع 3000"), "");
  assert.deepEqual(twice("الست أم علي أخدت كيلو سكر بالدين", [one("سكر", "1")], { customer: "الست أم علي" }).lines[0].qty, "1");
  const debt = twice("أبو علي أخد سكر بخمسمية بالدين", [one("سكر", "1")], { customer: "أبو علي", payment: "credit", paid: "500" }); assert.equal(debt.paid, ""); assert.deepEqual(debt.paidHints, []);
  const part = twice("أبو علي أخد تلات سكر ودفع خمسة آلاف والباقي دين", [one("سكر", "3")], { customer: "أبو علي", payment: "credit", paid: "5000" }); assert.deepEqual([part.paid, part.credit, part.lines[0].qty], ["5000", true, "3"]);
});

test("twenty thousand random sales: a right reading is filled in, and no wrong quantity ever is", () => {
  let seed = 11; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const stock = ["سكر", "شاي", "صابون", "رز", "سمنة", "جبنة", "خبز", "كولا", "بندورة", "بطاطا", "زيت", "قهوة"].map((name, i) => ({ id: String(i), name }));
  const Q: Array<[string, string]> = [["", "1"], ["كيلو ", "1"], ["اتنين ", "2"], ["كيلوين ", "2"], ["تلاتة ", "3"], ["خمس ", "5"], ["12 ", "12"], ["نص كيلو ", "0.5"], ["كيلو ونص ", "1.5"], ["عشرين ", "20"], ["خمسة وعشرين ", "25"], ["علبتين ", "2"], ["ربع كيلو ", "0.25"], ["تلاتة كيلو ونص ", "3.5"]];
  let filled = 0;
  for (let t = 0; t < 20000; t++) {
    const chosen = Array.from({ length: 1 + rnd(4) }, () => ({ p: rnd(stock.length), q: Q[rnd(Q.length)] })).filter((x, i, l) => l.findIndex((y) => y.p === x.p) === i);
    const paid = rnd(4) === 0 ? "3000" : "";
    const h = `أبو محمد أخد ${chosen.map((c) => c.q[0] + stock[c.p].name).join(" و")}${paid ? " ودفع تلات تلاف" : ""} بالدين`;
    const right = said({ heard: h, paid, items: chosen.map((c) => one(stock[c.p].name, c.q[1])) });
    const good = mergeSpoken([right, right], stock, folk);
    if (good.lines.every((l, i) => l.qty === chosen[i].q[1] && l.productId === String(chosen[i].p)) && good.paid === paid && good.credit === true) filled++;
    else assert.ok(good.lines.every((l, i) => l.qty === "" || l.qty === chosen[i].q[1]), h);
    // One slip, the same in both readings: a quantity changed, two swapped, or an item dropped.
    const bad = chosen.map((c) => one(stock[c.p].name, c.q[1])), k = rnd(bad.length), kind = rnd(3);
    if (kind === 0) bad[k] = one(bad[k].said, bad[k].qty === "1" ? "2" : "1");
    else if (kind === 1 && bad.length > 1) { const o = (k + 1) % bad.length, v = bad[k].qty; if (v === bad[o].qty) continue; bad[k] = one(bad[k].said, bad[o].qty); bad[o] = one(bad[o].said, v); }
    else if (kind === 2 && bad.length > 1) bad.splice(k, 1); else continue;
    const slip = said({ heard: h, paid, items: bad }), s = mergeSpoken([slip, slip], stock, folk);
    const truth = new Map(chosen.map((c) => [String(c.p), c.q[1]]));
    for (const l of s.lines) if (l.qty) assert.equal(l.qty, truth.get(l.productId!), `${h} ${JSON.stringify(bad)}`);
    if (kind === 2) assert.ok(s.missed.length > 0 || s.lines.every((l) => l.qty === ""), `a dropped item goes unsaid: ${h}`);
  }
  assert.ok(filled > 19800, `only ${filled} right readings were filled in`);
});

test("one listening heard «كيلوين», the other «كيلو»: neither is picked", () => {
  const s = mergeSpoken([said({ heard: "كيلوين سكر", items: [one("سكر", "2")] }), said({ heard: "كيلو سكر", items: [one("سكر", "1")] })], items, folk);
  assert.equal(s.lines[0].qty, ""); assert.deepEqual(s.lines[0].qtyHints, ["2", "1"]);
});

test("a sentence the listener made up, or was not a sale, fills nothing; a lost word is pointed out", () => {
  const junk = said({ heard: "بَعَدْتِ لَا تُصَابُونَ وَكِيلُ رَزْنَقْدِ", items: [one("رز", "1")] });
  assert.equal(mergeSpoken([junk, junk], items, folk).isSale, false);
  assert.equal(mergeSpoken([said({ intent: "other" }), said({ intent: "unclear" })], items, folk).isSale, false);
  const lost = said({ heard: "أبو محمد أخذ 2 سكر وكيل الشايب الدين", items: [one("سكر", "2")] });
  assert.deepEqual(mergeSpoken([lost, lost], items, folk).missed, ["الشايب"]);
});

test("whatever the readings differ on is left to the shopkeeper", () => {
  const s = mergeSpoken([said({ heard: "أبو محمد أخد 2 سكر ب 250 وشاي ودفع 500", paid: "500", items: [one("سكر", "2", { unit_price: "250" }), one("شاي", "1")] }),
    said({ heard: "أبو علي أخد 12 سكر وشاي نقدي", customer: "أبو علي", payment: "cash", items: [one("سكر", "12"), one("شاي", "1")] })], items, folk);
  assert.equal(s.customerId, null); assert.equal(s.customer, ""); assert.deepEqual(s.customerHints, ["أبو محمد", "أبو علي"]);
  assert.equal(s.credit, null); assert.equal(s.paid, ""); assert.deepEqual(s.paidHints, ["500"]);
  assert.equal(s.lines[0].qty, ""); assert.deepEqual(s.lines[0].qtyHints, ["2", "12"]); assert.deepEqual(s.lines[0].priceHints, ["250"]);
  assert.equal(s.lines[1].productId, null); assert.deepEqual(s.lines[1].options.slice(0, 2).sort(), ["t5", "tk"]); // two teas: asked, never picked
});

test("a price for the whole line is shown, never used; «ودفع 500» is never paid in full", () => {
  const cola = said({ heard: "بيع خمس كولا بخمس عشر ألف نقدي", customer: "", payment: "cash", items: [one("كولا", "5", { line_total: "15000" })] });
  const s = mergeSpoken([cola, cola], items, folk);
  assert.deepEqual([s.lines[0].productId, s.lines[0].qty, s.lines[0].priceHints], ["k", "5", ["15000"]]); assert.equal(s.credit, false);
  for (const [p, q] of [["500", "500"], ["500", ""], ["", "500"]]) {
    const v = (x: string) => said({ heard: `أبو محمد أخد 2 سكر${x ? " ودفع 500" : ""}`, payment: "cash", paid: x, items: [one("سكر", "2")] });
    const t = mergeSpoken([v(p), v(q)], items, folk);
    assert.equal(t.credit, null); assert.equal(t.customerId, "m");
  }
});

test("an item the shop does not have is never matched by itself; a name shared by two is asked about", () => {
  const x = said({ heard: "أبو محمد أخد بسكويت", items: [one("بسكويت", "1")] });
  const s = mergeSpoken([x, x], items, [...folk, { id: "m2", name: "ابو محمد" }]);
  assert.equal(s.lines[0].productId, null); assert.equal(s.customerId, null); assert.equal(s.customer, ""); assert.deepEqual(s.customerHints, ["أبو محمد"]);
  assert.equal(mergeSpoken([said({ customer: "سامر" }), said({ customer: "سامر" })], items, folk).customer, "سامر");
  for (const bad of [null, [], [null, null], [{ items: 5 }, { items: [null] }], [{ heard: 5, items: [{ said: "س", qty: {} }] }, {}]]) assert.equal(mergeSpoken(bad, items, folk).isSale, false);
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

test("only a sale without any doubt goes straight onto the invoice", () => {
  const go = (h: string, o: object, on: string[] = []) => { const r = said({ heard: h, customer: "", payment: "unknown", ...o }); const s = mergeSpoken([r, r], items, folk); return isPlain(s, (id) => on.includes(id)); };
  const sugar = [one("سكر", "2")];
  assert.equal(go("2 سكر", { items: sugar }), true);
  assert.equal(go("2 سكر نقدي", { items: sugar, payment: "cash" }), true);
  assert.equal(go("أبو محمد أخد 2 سكر بالدين", { items: sugar, customer: "أبو محمد", payment: "credit" }), true);
  assert.equal(go("أبو محمد أخد 2 سكر", { items: sugar, customer: "أبو محمد" }), false, "cash or credit?");
  assert.equal(go("2 سكر بالدين", { items: sugar, payment: "credit" }), false, "who owes it?");
  assert.equal(go("سامر أخد 2 سكر بالدين", { items: sugar, customer: "سامر", payment: "credit" }), false, "a new name");
  assert.equal(go("2 سكر", { items: sugar }, ["s"]), false, "already on the invoice");
  assert.equal(go("2 سكر", { items: [one("سكر", "1")] }), false); assert.equal(go("2 سكر ب 500", { items: [one("سكر", "2", { line_total: "500" })] }), false);
  assert.equal(go("شاي", { items: [one("شاي", "1")] }), false, "two teas"); assert.equal(go("2 سكر وزعتر", { items: sugar }), false, "a lost word");
  const a = said({ heard: "2 سكر", customer: "", payment: "unknown", items: sugar }), b = { ...a, payment: "credit" };
  assert.equal(isPlain(mergeSpoken([a, b], items, folk), () => false), false);
});

test("typed debts are kept exactly on the phone; damaged ones are not guessed", () => {
  const m = new Map<string, string>(), kv = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  const key = `notebook-${"a".repeat(32)}`, r = { id: 3, name: "أنور", amount: "560000", minor: 560000n, key, state: "sent" as const };
  saveDraft("o", "SYP", { oldLira: true, rows: [r] }, kv);
  assert.deepEqual(readDraft("o", "SYP", kv), { oldLira: true, rows: [r] }); assert.equal(readDraft("other", "SYP", kv), null);
  assert.ok([...m.keys()][0].startsWith("sama-cache:"), "removed at sign-out");
  for (const bad of ["{", "null", '{"oldLira":true,"rows":[{"id":1,"name":"x","amount":"1","minor":"-5","key":"k","state":"edit"}]}']) { m.set("sama-cache:notebook:o:SYP", bad); assert.equal(readDraft("o", "SYP", kv), null); }
  dropDraft("o", "SYP", kv); assert.equal(m.size, 0);
});

test("changing one's mind on the share sheet is not an error", () => {
  assert.equal(isShareCancel(new Error("Share canceled")), true); assert.equal(isShareCancel(Object.assign(new Error("x"), { name: "AbortError" })), true);
  assert.equal(isShareCancel(new Error("disk full")), false);
});

test("one good listening is enough to ask, never enough to fill in a number", () => {
  const ok = said({ heard: "2 سكر نقدي", customer: "", payment: "cash", items: [one("سكر", "2")] });
  const lost = { heard: "", intent: "unclear", items: [] };
  const made = said({ heard: "بَعَدْتِ لَا تُصَابُونَ وَكِيلُ", items: [one("صابون", "9")] });
  for (const bad of [lost, made, { ...ok, intent: "other" }]) for (const pair of [[ok, bad], [bad, ok]]) {
    const s = mergeSpoken(pair, items, folk);
    assert.equal(s.isSale, true); assert.equal(s.lines.length, 1); assert.equal(s.lines[0].productId, "s"); assert.equal(s.lines[0].qty, "");
    assert.ok(s.lines[0].qtyHints.includes("2")); assert.equal(s.credit === false, false); assert.equal(isPlain(s, () => false), false);
  }
  assert.equal(mergeSpoken([lost, lost], items, folk).isSale, false);
});

test("an item is found under the name people say; a near spelling is offered, never picked", () => {
  const shop = ["ارز", "بسكويت", "قطعه", "مسامير", "هاتف", "اختمار"].map((name) => ({ id: name, name }));
  const go = (h: string, s: string, list = shop) => { const r = said({ heard: h, customer: "", payment: "cash", items: [one(s, "2")] }); const m = mergeSpoken([r, r], list, []); return { line: m.lines[0], plain: isPlain(m, () => false) }; };
  for (const [h, s, id] of [["بعت 2 رز نقدا", "رز", "ارز"], ["بعت 2 الرز نقدا", "الرز", "ارز"], ["بعت 2 تلفون نقدا", "تلفون", "هاتف"], ["بعد اثنين موبايل نقداً", "موبايل", "هاتف"], ["بعت اثنين بسكوت نقدا", "بسكوت", "بسكويت"], ["بعت اثنين بسكويت نقداً", "بسكويت", "بسكويت"]]) {
    const g = go(h, s); assert.equal(g.line.productId, id, h); assert.equal(g.line.qty, "2", h); assert.equal(g.plain, true, h);
  }
  const near = go("بعت 2 مسامر نقدا", "مسامر");
  assert.equal(near.line.productId, null); assert.equal(near.line.options[0], "مسامير"); assert.equal(near.plain, false);
  // Two that carry the name: asked, never picked.
  const two = go("بعت 2 تلفون نقدا", "تلفون", [{ id: "a", name: "موبايل سامسونج" }, { id: "b", name: "هاتف ايفون" }]);
  assert.equal(two.line.productId, null); assert.deepEqual([...two.line.options].sort(), ["a", "b"]);
  // The very name wins over another word for it.
  assert.equal(go("بعت 2 موبايل نقدا", "موبايل", [{ id: "a", name: "موبايل" }, { id: "b", name: "هاتف" }]).line.productId, "a");
});

test("another word for an item never picks a different thing, and a set-aside listening decides nothing", () => {
  const go = (w: string, ...names: string[]) => { const r = said({ heard: `بعت 2 ${w} نقدا`, customer: "", payment: "cash", items: [one(w, "2")] }); return mergeSpoken([r, r], names.map((name) => ({ id: name, name })), []).lines[0]; };
  for (const [w, name] of [["تلفون", "جوال طحين"], ["هاتف", "جوال رز"], ["هاتف", "جوال"], ["موبايل", "زيت موبيل"], ["تلفون", "كفر موبايل"], ["تلفون", "موبايل كفر"], ["رز", "حليب ارز"]]) assert.equal(go(w, name).productId, null, `${w} / ${name}`);
  assert.ok(go("تلفون", "كفر موبايل").options.includes("كفر موبايل"));
  assert.equal(go("رز", "ارز", "رز بسمتي").productId, null);
  assert.equal(go("كيلو رز", "ارز").productId, "ارز");
  const ok = said({ heard: "أبو محمد أخد 2 سكر دين ودفع 500", paid: "500", items: [one("سكر", "2")] });
  for (const pair of [[ok, { ...ok, intent: "other" }], [{ ...ok, heard: "بِعتُ سَبعة 7 سُكَّر" }, ok]]) {
    const s = mergeSpoken(pair, items, folk);
    assert.deepEqual([s.isSale, s.credit, s.paid, s.customerId, s.lines[0].qty], [true, null, "", null, ""]);
    assert.deepEqual(s.lines[0].qtyHints, ["2"]); assert.deepEqual(s.paidHints, ["500"]); assert.deepEqual(s.customerHints, ["أبو محمد"]);
  }
});

test("a late answer changes only its own row; typed debts are not cleared to make room", () => {
  const m = new Map<string, string>(); let room = 1e9;
  const kv = { getItem: (k: string) => m.get(k) ?? null, removeItem: (k: string) => { m.delete(k); }, get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null,
    setItem: (k: string, v: string) => { let n = v.length; for (const [x, y] of m) if (x !== k) n += y.length; if (n > room) throw new Error("full"); m.set(k, v); } };
  const row = (id: number, state: "edit" | "sent") => ({ id, name: `ز${id}`, amount: "5", minor: 500n, key: `notebook-${String(id).padStart(32, "0")}`, state });
  saveDraft("o", "SYP", { oldLira: false, rows: [row(1, "sent"), row(2, "edit")] }, kv);
  settleRow("o", "SYP", { ...row(1, "sent"), state: "saved" }, kv);
  assert.deepEqual(readDraft("o", "SYP", kv)?.rows.map((r) => r.id), [2]);
  settleRow("o", "SYP", { ...row(7, "sent"), state: "saved" }, kv);
  assert.deepEqual(readDraft("o", "SYP", kv)?.rows.map((r) => r.id), [2]);
  kv.setItem("sama-cache:products:o:SYP", "x".repeat(500));
  room = 700;
  try { writeOutbox("sama-outbox:o:u", [{ note: "y".repeat(400) }] as never, kv as never); } catch { /* may not fit */ }
  assert.deepEqual(readDraft("o", "SYP", kv)?.rows.map((r) => r.id), [2]); assert.equal(m.has("sama-cache:products:o:SYP"), false);
});
