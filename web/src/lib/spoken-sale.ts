// «احكِ وهو يكتب»: turns two readings of one recording into a sale for the shopkeeper to check.
// It only fills the invoice; prices come from the saved items, and «بيع» is still pressed by hand.
import { plainName } from "./mistake-guard.ts";
import { numbersSaid, numberSpans, numberWord, spokenWords } from "./spoken-numbers.ts";
import { alike, pairUp, readAmount, readQuantity } from "./two-readings.ts";

export type Named = { id: string; name: string };
export type SpokenLine = {
  id: number; said: string;
  /** The saved item, when both readings name exactly it (or the only good one does, and then the quantity is asked). */
  productId: string | null;
  /** Saved items that may be meant, nearest first. */
  options: string[];
  qty: string; qtyHints: string[];
  /** A price that was mentioned: shown, never used. The saved price stays until it is changed by hand. */
  priceHints: string[];
};
export type SpokenSale = {
  heard: string; isSale: boolean; lines: SpokenLine[];
  /** A saved customer both readings name, or the name to add; "" when none was agreed. */
  customerId: string | null; customer: string; customerHints: string[];
  credit: boolean | null; paid: string; paidHints: string[];
  /** Either reading heard that it is on credit. */
  saidCredit: boolean;
  /** Words that ended up nowhere: perhaps an item that is missing. */
  missed: string[];
};

type RawItem = { said: string; qty: string; price: string; total: string };
const text = (v: unknown, max = 120) => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim().slice(0, max) : "");

function rawItems(read: unknown): RawItem[] {
  const items = (read as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items.slice(0, 30).flatMap((i) => {
    if (!i || typeof i !== "object") return [];
    const x = i as Record<string, unknown>, said = text(x.said);
    return said ? [{ said, qty: text(x.qty, 20), price: text(x.unit_price, 20), total: text(x.line_total, 20) }] : [];
  });
}

const bare = (w: string) => w.replace(/^ال/, "").replace(/(.{2,})تين$/, "$1").replace(/(.{3,})ات$/, "$1");
const GRAM = /^(غرام|غرامات|غ|غم|جرام)$/, KG = /^(كيلو|كيل|كيلوغرام|كيلوات|كيلوهات|كغ|كيلوين|كيلويين)$/;
const UNIT = /^(علبه|علب|ربطه|ربطات|حبه|حبات|قطعه|قطع|كيس|اكياس|كياس|باكيت|باكيتات|باكيتين|قنينه|قناني|قنينتين|لتر|ليتر|ليترات|لترات|راس)$/;
/** Units that are not the piece or kilo an item is priced by: the count is asked, unless the item is saved by that unit. */
const PACK = /^(كرتونه|كرتون|كراتين|كرتونين|كرتونتين|دزينه|درزن|دزينتين|وقيه|اوقيه|وقيتين|صندوق|صناديق|صندوقين|طرد|طرود|شوال|شوالين|شده|شدتين|رزمه|جمله|طن)$/;
/** A word without its «و» only when the word itself is not a unit: «وقية» stays. */
const unitForm = (w: string) => { const f = w.replace(/^ال/, ""); return PACK.test(f) || GRAM.test(f) || KG.test(f) || UNIT.test(f) ? f : f.replace(/^و(ال)?/, ""); };
const isUnit = (w: string) => { const f = unitForm(w); return PACK.test(f) || GRAM.test(f) || KG.test(f) || UNIT.test(f); };
/** One thing under the names shops give it: «رز» is «ارز», «تلفون» is «هاتف». Not «جوال» (also a sack) nor «موبيل» (also an oil). */
const SAME = new Map(([["ارز", "رز"], ["هاتف", "تلفون تليفون تلفونات موبايل هواتف"], ["بسكويت", "بسكوت بسكوته بسكويته بسكوتات"], ["سماعه", "سماع"], ["بطاريه", "بطاري"], ["شاحن", "شواحن"]] as const)
  .flatMap(([one, others]) => others.split(" ").map((w) => [plainName(w), one] as const)));
const canon = (w: string) => (GRAM.test(w) ? "غرام" : KG.test(w) ? "كيلو" : bare(w));
const oneName = (w: string) => { const c = canon(w); return SAME.get(c) ?? c; };
const itemWords = (s: string, form = canon) => spokenWords(s).map(form).filter((w) => w.length > 1 || /\d/.test(w));

/**
 * The one saved item this can be: the same name, or the only one that has every word that was said.
 * Another word for it counts only when it is the whole name: «رز» is «ارز», but «تلفون» is not «كفر موبايل».
 */
function theItem(said: string, products: Named[]): Named | null {
  const same = products.filter((p) => plainName(p.name) === plainName(said));
  if (same.length) return same.length === 1 ? same[0] : null;
  for (const words of [itemWords(said), itemWords(said).filter((w) => !isUnit(w))]) {
    if (!words.some((w) => !/^\d/.test(w))) continue;
    const has = products.filter((p) => { const n = itemWords(p.name); return words.every((w) => n.includes(w)); });
    const other = products.filter((p) => { const n = itemWords(p.name, oneName); return words.every((w) => n.includes(SAME.get(w) ?? w)); });
    if (has.length) return has.length === 1 && other.length === 1 ? has[0] : null;
    if (other.length) return other.length === 1 && itemWords(other[0].name, oneName).filter((w) => !isUnit(w)).length === words.filter((w) => !isUnit(w)).length ? other[0] : null;
  }
  return null;
}

const PAID = /^و?(دفع|دفعت|دفعلي|دافع|عطاني|عطى|عطي|اعطاني|اعطي|انطاني|نطاني|انطى|انطي|سلمني|قبضت)$/;
const NOT_PAID = /^و?(ما|لم|مو|باقي|الباقي|بقي|ضل|ظل|لسا)$/;
const EACH = /^(ال|لل|عال)?(وحده|واحده)$/;
const strip = (w: string) => [w, w.replace(/^و/, ""), w.replace(/^و?(بال|ال|لل|ب|ل)/, "")].map(bare);
const isWord = (heard: string, said: string) => strip(heard).some((f) => f.length > 1 && (f === said || alike(f, said) >= 0.75 || (Math.min(f.length, said.length) >= 3 && (f.startsWith(said) || said.startsWith(f)))));

type Checked = {
  /** Every number of the sentence has its place in the reading, and every quantity stands beside its item. */
  sure: boolean;
  qty: Array<string | null>; paid: string | null;
  /** A price is only shown: «ب ألفين» may be for one piece, for the line or for the whole sale. */
  priceHints: string[][]; paidHint: string | null;
  /** The count was said in grams, cartons, or kilos of an item sold in packs of another size. */
  unit: boolean[];
};

/** Works the quantities and the payment out from the sentence itself, and holds the reading against them. */
function check(read: Record<string, unknown> | undefined, products: Named[]): Checked {
  const items = rawItems(read), words = spokenWords(text(read?.heard, 800));
  const found = items.map((it) => theItem(it.said, products));
  // «تمن» is rice in Iraq and «مية» is water: a word that is the item's own name is not a number.
  const names = new Set(items.flatMap((it, i) => (found[i] ? spokenWords(it.said).map((w) => w.replace(/^ال/, "")) : [])).filter((w) => !/\d|تين$/.test(w)));
  const spans = numberSpans(words.map((w) => (names.has(w.replace(/^و?(ال)?/, "")) || names.has(w) ? "_" : w)));
  const used = new Set<number>();
  let from = 0, sure = items.length > 0;
  const placed = items.map((it) => {
    const all = spokenWords(it.said).filter((w) => w.length > 1).map((w) => (isUnit(w) ? w : bare(w)));
    const core = all.filter((w) => !isUnit(w) && !/^\d/.test(w)), own = core.length ? core : all;
    const at = own.length ? words.findIndex((w, i) => i >= from && isWord(w, own[0])) : -1;
    if (at < 0) { sure = false; return null; }
    let end = at;
    while (end + 1 < words.length && own.slice(1).some((n) => isWord(words[end + 1], n))) end++;
    const start = from; from = end + 1;
    return { start, at, end, first: own[0], mine: -1 };
  });
  /** «سكر 2 وصابون»: the «و» starts a new item, so the number before it belongs to the last one. */
  const opens = (i: number, own: string) => words[i].startsWith("و") && !own.startsWith("و") && !(isUnit(words[i]) && unitForm(words[i]) === words[i]);
  const joined = (w: string) => w === "من" || isUnit(w);
  const units = items.map(() => [] as string[]);
  // «سكر 2 شاي 3 صابون 4»: every item is followed by its number and nothing stands before the first.
  const following = (p: { end: number }) => { let i = p.end + 1; while (i < words.length && joined(words[i]) && !spans.some((s) => s.from === i)) i++; return spans.findIndex((s) => s.from === i && !s.by && !s.and); };
  const allAfter = placed.every((p) => p && following(p) >= 0) && !spans.some((s) => s.to < (placed[0]?.at ?? 0));
  placed.forEach((p, i) => {
    if (!p) return;
    if (allAfter) { p.mine = following(p); used.add(p.mine); }
    else {
      let j = p.at - 1;
      if (opens(p.at, p.first)) j = -1;
      for (; j >= p.start; j--) {
        const k = spans.findIndex((s, x) => !used.has(x) && s.to === j);
        if (isUnit(words[j])) units[i].push(unitForm(words[j]));
        if (k >= 0) {
          if (!spans[k].by) {
            p.mine = k; used.add(k);
            // «سكر 2 شاي»: the two may be the sugar's or the tea's.
            const before = placed[i - 1];
            if (before && before.mine < 0 && !spans[k].and && spans[k].from === before.end + 1) sure = false;
          }
          break;
        }
        if (!joined(words[j]) || opens(j, "")) break;
      }
      if (p.mine < 0) { const k = spans.findIndex((s, x) => !used.has(x) && s.from <= p.at && s.to >= p.at); if (k >= 0) { p.mine = k; used.add(k); } } // «سكرتين»
    }
  });
  const unit = items.map(() => false);
  const qty = items.map((it, i) => {
    const p = placed[i], product = found[i], q = readQuantity(it.qty);
    if (!p) return null;
    const saved = product ? spokenWords(product.name) : [], savedUnits = saved.filter(isUnit).map((w) => canon(unitForm(w)));
    // Units after the item: «قهوة 200 غرام», «كولا كرتونة».
    for (let j = p.end + 1; j <= p.end + 3 && j < words.length; j++) {
      const number = spans.some((s) => s.from <= j && s.to >= j && !s.by && !s.and);
      if (isUnit(words[j]) && !opens(j, "")) units[i].push(unitForm(words[j])); else if (!number) break;
    }
    units[i].push(...spokenWords(it.said).filter(isUnit).map(unitForm));
    // A number of the item's own name: «شاي 500 غرام», «بيبسي 2 لتر».
    let named = false;
    const size = product ? numbersSaid(product.name) : [];
    for (const n of size) {
      const k = spans.findIndex((s, x) => s.n === n && !s.by && !s.and && isUnit(words[s.to + 1] ?? "") && (x === p.mine || !used.has(x)) && s.from >= p.start && s.from <= p.end + 2);
      if (k >= 0) { named = true; if (p.mine === k) p.mine = -1; used.add(k); }
    }
    if (named && p.mine < 0) { const k = spans.findIndex((s, x) => !used.has(x) && !s.by && s.from >= p.start && s.to < p.at); if (k >= 0) { p.mine = k; used.add(k); } } // «تلاتة بيبسي 1 لتر»
    if (p.mine < 0 && !named) { const k = spans.findIndex((s, x) => !used.has(x) && s.from === p.end + 1 && !s.by && !s.and); if (k >= 0) { p.mine = k; used.add(k); } } // «سكر 2»
    unit[i] = units[i].some((u) => (PACK.test(u) ? !savedUnits.includes(canon(u)) : GRAM.test(u) ? !named
      : KG.test(u) && !named && size.length > 0 && savedUnits.some((x) => x === "غرام" || x === "كيلو") && !(size.includes(1) && savedUnits.includes("كيلو"))));
    // «شاحنين»: perhaps two chargers, perhaps an item's own name (طحين).
    const pair = strip(words[p.at]).some((w) => /[^ت]ين$/.test(w)) && !products.some((x) => spokenWords(x.name).some((o) => /ين$/.test(o) && strip(words[p.at]).includes(bare(o))));
    const said = p.mine >= 0 ? spans[p.mine].n : 1;
    if (q === null || Number(q) !== said || pair) { sure = false; return null; }
    return unit[i] ? null : q;
  });
  // «الوحدة» beside a price is a word, not a one.
  const rest = spans.map((_, k) => k).filter((k) => !used.has(k) && !(spans[k].n === 1 && EACH.test(words[spans[k].from])));
  const money = [...items.flatMap((i) => [i.price, i.total]), text(read?.paid, 20)].filter(Boolean).map(readAmount);
  const sorted = (l: number[]) => [...l].sort((a, b) => a - b).join("|");
  if (money.includes(null) || sorted(money.map(Number)) !== sorted(rest.map((k) => spans[k].n))) sure = false;
  // «دفع 500», «دفع منهم 500»; never «ما دفع 500» or «دفع والباقي 3000».
  const paidAt = rest.filter((k) => [1, 2].some((d) => { const i = spans[k].from - d; return PAID.test(words[i] ?? "") && !NOT_PAID.test(words[i - 1] ?? "") && !(d === 2 && NOT_PAID.test(words[i + 1] ?? "")); }));
  const paid = readAmount(text(read?.paid, 20));
  if (paidAt.length > 1 || (paidAt.length === 1) !== (paid !== null) || (paid !== null && spans[paidAt[0]]?.n !== Number(paid))) sure = false;
  return {
    sure, qty: sure ? qty : qty.map(() => null), paid: sure ? paid : null, unit,
    priceHints: items.map((it) => [it.price, it.total].map((v) => (v ? readAmount(v) : null)).filter((v): v is string => v !== null)),
    paidHint: paidAt.length ? String(spans[paidAt[0]].n) : null,
  };
}

const FILLER = new Set(spokenWords("اخذ اخد اخذت اخدت اخدو اخذو خد خذ بعت بعد بعته بعتو بعتله بعتلو بعتلك باعت باعو بيع باع بعنا اشترى شرى شرا اعطيت عطيت عطيتو اعطي عطي سجل سجلي سجلها اكتب على عليه عليها عند عندي من عن الى مع في هو هي هاد هذا هاي دين حساب نقد نقدي نقدا كاش غرام غرامات كرتونه كرتون دزينه وقيه دفع دفعت باقي سعر وحده واحده بس كمان يعني طيب ليره ليرات سوري سوريه اجمالي مجموع كل كلها"));
/** Words of the sentence that no item, customer or number took. */
function leftOver(read: Record<string, unknown> | undefined): string[] {
  const used = [...rawItems(read).flatMap((i) => spokenWords(i.said)), ...spokenWords(text(read?.customer))].map(bare);
  return spokenWords(text(read?.heard, 800)).filter((w) => {
    const forms = [w, w.replace(/^و/, ""), w.replace(/^و?(بال|ال|لل|عال|ب|ل)/, "")].map(bare);
    return !numberWord(w) && !forms.some((f) => f.length < 2 || FILLER.has(f) || isUnit(f) || f === "_" || used.some((u) => u === f || alike(u, f) >= 0.75));
  });
}

const agree = (a: string | null, b: string | null) => (a !== null && a === b ? a : null);
const seen = (...v: Array<string | null>) => [...new Set(v.filter((x): x is string => x !== null))];

/** Saved items close to what was said: whole words first, then similar spelling. */
export function nearItems(said: string, products: Named[], max = 4): string[] {
  const words = plainName(said).split(" ").map((w) => oneName(w)).filter((w) => w.length > 1);
  return products.map((p) => {
    const parts = plainName(p.name).split(" ").map((w) => oneName(w));
    const hits = words.filter((w) => parts.some((x) => x === w || (w.length > 2 && alike(x, w) >= (w.length > 4 ? 0.6 : 0.75)))).length;
    return { id: p.id, s: (words.length ? hits / words.length : 0) + alike(said, p.name) / 2 };
  }).filter((x) => x.s >= 0.45).sort((a, b) => b.s - a.s).slice(0, max).map((x) => x.id);
}

export function mergeSpoken(reads: unknown, products: Named[], people: Named[]): SpokenSale {
  const [a, b] = (Array.isArray(reads) ? reads : []) as Array<Record<string, unknown> | undefined>;
  // Harakat in the text are the mark of a sentence the listener made up.
  const good = [a, b].map((r) => r?.intent === "sale" && rawItems(r).length > 0 && (text(r.heard, 800).match(/[\u064B-\u0652]/g) ?? []).length < 3);
  // One good listening is enough to ask about, never enough to fill in: every number is left to be chosen.
  const checked = [check(a, products), check(b, products)], both = good[0] && good[1], sure = checked[0].sure && checked[1].sure && both;
  // When a reading lost a number, what was really said is shown instead of what it wrote.
  // Not from a listening that was set aside, and not what was named as money.
  const money = new Set([a, b].flatMap((r, i) => [text(r?.paid, 20), checked[i].paidHint, ...rawItems(r).flatMap((x) => [x.price, x.total])]).filter(Boolean).map(Number));
  const numbersHeard = [...new Set([a, b].flatMap((r, i) => (good[i] || !(good[0] || good[1]) ? numbersSaid(text(r?.heard, 800)) : [])))].filter((n) => !money.has(n)).filter((n) => n < 1000).map(String).slice(0, 4);
  const byName = (list: Named[], name: string) => { const n = plainName(name); return n ? list.filter((p) => plainName(p.name) === n) : []; };
  const indexed = (r: unknown) => rawItems(r).map((i, at) => ({ ...i, at }));
  const lines = pairUp(good[1] && !good[0] ? [] : indexed(a), good[0] && !good[1] ? [] : indexed(b), (x, y) => { const near = alike(x.said, y.said); return near >= 0.5 ? 1 + near : 0; })
    .map(([x, y], id): SpokenLine => {
      const one = (x ?? y)!;
      const px = x ? theItem(x.said, products) : null, py = y ? theItem(y.said, products) : null;
      const saved = px && py ? (px.id === py.id ? px.id : null) : !both ? (px ?? py)?.id ?? null : null;
      const qx = x ? checked[0].qty[x.at] : null, qy = y ? checked[1].qty[y.at] : null;
      const otherUnit = (x && checked[0].unit[x.at]) || (y && checked[1].unit[y.at]);
      const qty = sure ? agree(qx, qy) : null;
      return {
        id, said: one.said, productId: saved,
        options: [...new Set([px, py].flatMap((p) => (p ? [p.id] : [])).concat(nearItems(one.said, products)))].slice(0, 5),
        qty: qty ?? "", qtyHints: qty ? [] : otherUnit ? [] : sure ? seen(qx, qy) : [...new Set([...seen(qx, qy), ...numbersHeard])],
        priceHints: seen(...(x ? checked[0].priceHints[x.at] : []), ...(y ? checked[1].priceHints[y.at] : [])),
      };
    });
  const names = [text(a?.customer), text(b?.customer)];
  const same = both && !!names[0] && plainName(names[0]) === plainName(names[1]);
  const known = same ? byName(people, names[0]) : [];
  const pay = [a?.payment, b?.payment];
  const agreedPaid = both ? agree(checked[0].paid, checked[1].paid) : null;
  // "He took two and paid 500": a payment was named, so whether the rest is a debt is asked, never assumed.
  const part = !sure || [a?.paid, b?.paid].some((v) => text(v, 20) !== "") || checked.some((c) => c.paidHint !== null);
  return {
    heard: text((good[1] && !good[0] ? b : a)?.heard, 400) || text(b?.heard, 400),
    isSale: (good[0] || good[1]) && lines.length > 0,
    lines,
    customerId: known.length === 1 ? known[0].id : null,
    customer: same && !known.length ? names[0] : "",
    customerHints: same ? (known.length > 1 ? [names[0]] : []) : [...new Set(names.filter(Boolean))],
    credit: !both || pay[0] !== pay[1] ? null : pay[0] === "credit" ? true : pay[0] === "cash" && !part ? false : null,
    paid: agreedPaid ?? "", paidHints: agreedPaid ? [] : seen(checked[0].paidHint, checked[1].paidHint),
    saidCredit: pay.includes("credit"),
    missed: [...new Set([...leftOver(a), ...leftOver(b)])].slice(0, 6),
  };
}

/**
 * Whether the sale can go straight onto the invoice: every item, quantity and name was placed and there
 * is nothing to ask. «بيع» is still pressed by hand on the invoice, where all of it is in view.
 */
export function isPlain(s: SpokenSale, onInvoice: (id: string) => boolean): boolean {
  const named = !!s.customerId || !!s.customer || s.customerHints.length > 0;
  return s.isSale && !s.missed.length && !s.paidHints.length
    && s.lines.every((l) => l.productId !== null && l.qty !== "" && !l.priceHints.length && !onInvoice(l.productId))
    && new Set(s.lines.map((l) => l.productId)).size === s.lines.length
    && (s.credit === true ? !!s.customerId : s.credit === false ? !named || !!s.customerId : !s.saidCredit && !named && !s.paid);
}
