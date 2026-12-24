// «احكِ وهو يكتب»: turns two readings of one recording into a sale for the shopkeeper to check.
// It only fills the invoice; prices come from the saved items, and «بيع» is still pressed by hand.
import { plainName } from "./mistake-guard.ts";
import { alike, pairUp, readAmount, readQuantity } from "./two-readings.ts";

export type Named = { id: string; name: string };
export type SpokenLine = {
  id: number; said: string;
  /** The saved item, only when both readings name exactly it; otherwise the shopkeeper chooses. */
  productId: string | null;
  /** Saved items that may be meant, nearest first. */
  options: string[];
  qty: string; qtyHints: string[];
  /** A price said out loud and heard the same twice; "" keeps the saved price. */
  price: string;
  /** A price that only one reading heard, or that the two heard differently: shown, never used. */
  priceHints: string[];
};
export type SpokenSale = {
  heard: string; isSale: boolean; lines: SpokenLine[];
  /** A saved customer both readings name, or the name to add; "" when none was agreed. */
  customerId: string | null; customer: string; customerHints: string[];
  credit: boolean | null; paid: string; paidHints: string[];
};

type RawItem = { said: string; product: string; qty: string; price: string };
const text = (v: unknown, max = 120) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

function rawItems(read: unknown): RawItem[] {
  const items = (read as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items.slice(0, 30).flatMap((i) => {
    if (!i || typeof i !== "object") return [];
    const x = i as Record<string, unknown>;
    const said = text(x.said), product = text(x.product_name);
    return said || product ? [{ said: said || product, product, qty: text(x.qty, 20), price: text(x.unit_price, 20) }] : [];
  });
}

const agree = (a: string | null, b: string | null) => (a !== null && a === b ? a : null);
const seen = (...v: Array<string | null>) => [...new Set(v.filter((x): x is string => x !== null))];

/** Saved items close to what was said: whole words first, then similar spelling. */
export function nearItems(said: string, products: Named[], max = 4): string[] {
  const words = plainName(said).split(" ").map((w) => w.replace(/^ال/, "")).filter((w) => w.length > 1);
  return products.map((p) => {
    const parts = plainName(p.name).split(" ").map((w) => w.replace(/^ال/, ""));
    const hits = words.filter((w) => parts.some((x) => x === w || (w.length > 2 && alike(x, w) >= 0.75))).length;
    return { id: p.id, s: (words.length ? hits / words.length : 0) + alike(said, p.name) / 2 };
  }).filter((x) => x.s >= 0.45).sort((a, b) => b.s - a.s).slice(0, max).map((x) => x.id);
}

export function mergeSpoken(reads: unknown, products: Named[], people: Named[]): SpokenSale {
  const [a, b] = (Array.isArray(reads) ? reads : []) as Array<Record<string, unknown> | undefined>;
  const byName = (list: Named[], name: string) => { const n = plainName(name); return n ? list.filter((p) => plainName(p.name) === n) : []; };
  const lines = pairUp(rawItems(a), rawItems(b), (x, y) => (x.product && x.product === y.product ? 2 : 0) + (alike(x.said, y.said) >= 0.5 ? 1 + alike(x.said, y.said) : 0))
    .map(([x, y], id): SpokenLine => {
      const one = (x ?? y)!;
      const px = x ? byName(products, x.product) : [], py = y ? byName(products, y.product) : [];
      const both = px.length === 1 && py.length === 1 && px[0].id === py[0].id ? px[0].id : null;
      const qx = x ? readQuantity(x.qty) : null, qy = y ? readQuantity(y.qty) : null;
      const qty = agree(qx, qy);
      const sx = x ? readAmount(x.price) : null, sy = y ? readAmount(y.price) : null;
      const price = agree(sx, sy);
      return {
        id, said: one.said, productId: both,
        options: [...new Set([...px, ...py].map((p) => p.id).concat(nearItems(one.said, products)))].slice(0, 5),
        qty: qty ?? "", qtyHints: qty ? [] : seen(qx, qy),
        price: price ?? "", priceHints: price ? [] : seen(sx, sy),
      };
    });
  const names = [text(a?.customer), text(b?.customer)];
  const same = !!names[0] && plainName(names[0]) === plainName(names[1]);
  const known = same ? byName(people, names[0]) : [];
  const pay = [a?.payment, b?.payment];
  const paid = [readAmount(text(a?.paid, 20)), readAmount(text(b?.paid, 20))];
  const agreedPaid = agree(paid[0], paid[1]);
  // "He took two and paid 500": a payment was named, so whether the rest is a debt is asked, never assumed.
  const part = paid.some((v) => v !== null);
  return {
    heard: text(a?.heard, 400) || text(b?.heard, 400),
    isSale: a?.intent === "sale" && b?.intent === "sale" && lines.length > 0,
    lines,
    customerId: known.length === 1 ? known[0].id : null,
    customer: same && !known.length ? names[0] : "",
    customerHints: same ? (known.length > 1 ? [names[0]] : []) : [...new Set(names.filter(Boolean))],
    credit: pay[0] !== pay[1] ? null : pay[0] === "credit" ? true : pay[0] === "cash" && !part ? false : null,
    paid: agreedPaid ?? "", paidHints: agreedPaid ? [] : seen(...paid),
  };
}
