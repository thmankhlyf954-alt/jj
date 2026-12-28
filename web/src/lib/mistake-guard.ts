// حارس الغلط: looks at what was typed just before it is saved and points out a number that is very
// likely a slip. It only reads: it never changes a number, never talks to the server, and when
// anything about it goes wrong it answers "nothing to say", so a sale is never held up by it.
// Every comparison is exact (bigint) and needs a saved figure to compare with; without one it is silent.

export type GuardProduct = {
  id: string; name: string; price_minor?: string | null; cost_minor?: string | null; pack_size?: number | null;
};
export type GuardLine = { productId: string | null; name: string; qtyMilli: bigint; unitMinor: bigint; pack?: number | null; costMinor?: bigint | null };
export type GuardRule = "price-high" | "price-low" | "below-cost" | "cost-high" | "cost-low" | "cost-above-price" | "margin" | "quantity" | "new-quantity" | "same-name" | "same-item";
export type GuardWarning = {
  rule: GuardRule;
  /** The same finding always has the same key, so an answer given once is remembered. */
  key: string;
  name: string;
  /** What was typed, and the saved figure it is far from (money in minor units). */
  typed: bigint; usual: bigint;
  /** Exactly how many times apart, when it is exactly 10 or 100 (a zero, or two). */
  zeros: 0 | 1 | 2;
  /** Pieces per carton when the carton and the piece may have been mixed up. */
  carton: number | null;
};

/** Five times apart is a slip far more often than a real price. */
export const FAR = 5n;
/** Typed margins of ten times the cost and more on a brand new item. */
export const MARGIN = 10n;
/** Ten pieces of an item sold for the first time: a digit typed beside the ready «1» gives 10 to 19. */
export const NEW_MANY_MILLI = 10_000n;
export const MANY_MILLI = 1_000_000n; // a thousand pieces in one sale line

const big = (v: string | null | undefined): bigint => {
  if (typeof v !== "string" || !/^-?\d+$/.test(v)) return 0n;
  return BigInt(v);
};

function zerosApart(a: bigint, b: bigint): 0 | 1 | 2 {
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return hi === lo * 10n ? 1 : hi === lo * 100n ? 2 : 0;
}

function far(typed: bigint, usual: bigint): "high" | "low" | null {
  if (typed <= 0n || usual <= 0n) return null;
  if (typed >= usual * FAR) return "high";
  if (typed * FAR <= usual) return "low";
  return null;
}

const warn = (rule: GuardRule, id: string, name: string, typed: bigint, usual: bigint, carton: number | null = null): GuardWarning =>
  ({ rule, key: rule === "quantity" ? `${rule}|${id}|${typed.toString().length}` : `${rule}|${id}|${typed}|${usual}`, name, typed, usual, zeros: rule === "quantity" || rule === "new-quantity" ? 0 : zerosApart(typed, usual), carton });

/** Never throws: a guard that fails says nothing. */
const quiet = (run: () => GuardWarning[]): GuardWarning[] => { try { return run(); } catch { return []; } };

/** The lines of a sale or a purchase. At most one finding on the price of each line. */
export function checkTrade(kind: "sales" | "purchase", lines: GuardLine[], products: GuardProduct[]): GuardWarning[] {
  return quiet(() => {
    const out: GuardWarning[] = [];
    for (const l of lines) {
      const p = l.productId ? products.find((x) => x.id === l.productId) : undefined;
      if (l.qtyMilli <= 0n || l.unitMinor <= 0n) continue;
      // The amount of the line is shown with it: the owner sees what the quantity makes of the price.
      if (kind === "sales" && !p && l.qtyMilli >= NEW_MANY_MILLI) {
        out.push(warn("new-quantity", `new:${l.name}`, l.name, l.qtyMilli, (l.qtyMilli * l.unitMinor) / 1000n));
      }
      const paid = kind === "sales" ? l.costMinor ?? 0n : 0n; // typed for goods not in the stock yet
      if (paid > 0n && l.unitMinor < paid) { out.push(warn("below-cost", p?.id ?? `new:${l.name}`, l.name, l.unitMinor, paid)); continue; }
      if (!p && paid > 0n && l.unitMinor >= paid * MARGIN) { out.push(warn("margin", `new:${l.name}`, l.name, l.unitMinor, paid)); continue; }
      if (!p) continue;
      const price = big(p.price_minor);
      const cost = big(p.cost_minor);
      if (kind === "sales") {
        if (l.qtyMilli >= MANY_MILLI) out.push(warn("quantity", p.id, p.name, l.qtyMilli, 0n));
        // The item's own price: nothing was typed over it, but a new exchange rate may have brought it under the cost.
        if (l.unitMinor === price) { if (cost > 0n && price < cost) out.push(warn("below-cost", p.id, p.name, price, cost)); continue; }
        const f = far(l.unitMinor, price);
        if (f) out.push(warn(f === "high" ? "price-high" : "price-low", p.id, p.name, l.unitMinor, price));
        else if (cost > 0n && l.unitMinor < cost) out.push(warn("below-cost", p.id, p.name, l.unitMinor, cost));
        continue;
      }
      const per = l.pack ? BigInt(l.pack) : 1n;
      const usual = cost * per;
      if (l.unitMinor === usual) continue;
      const f = far(l.unitMinor, usual);
      const size = l.pack || (p.pack_size && p.pack_size > 1 ? p.pack_size : null);
      // The other unit's price: the piece's in carton mode, the carton's in piece mode.
      const other = !size ? 0n : l.pack ? cost : cost * BigInt(size);
      const near = other > 0n && (l.unitMinor > other ? l.unitMinor - other : other - l.unitMinor) * 4n <= other;
      const mixed = other > 0n && (l.unitMinor === other || (f !== null && near && zerosApart(l.unitMinor, usual) === 0));
      if (mixed) out.push(warn(l.pack ? "cost-low" : "cost-high", p.id, p.name, l.unitMinor, usual, size));
      else if (f) out.push(warn(f === "high" ? "cost-high" : "cost-low", p.id, p.name, l.unitMinor, usual));
      else if (price > 0n && l.unitMinor > price * per) out.push(warn("cost-above-price", p.id, p.name, l.unitMinor, price * per));
    }
    return out;
  });
}

/** An item being saved: its new prices beside the saved ones, and beside each other. */
export function checkItem(item: GuardProduct | null, name: string, priceMinor: bigint, costMinor: bigint): GuardWarning[] {
  return quiet(() => {
    const out: GuardWarning[] = [];
    const id = item?.id ?? "new";
    const oldPrice = big(item?.price_minor), oldCost = big(item?.cost_minor);
    const priceMoved = priceMinor !== oldPrice, costMoved = costMinor !== oldCost;
    const p = priceMoved ? far(priceMinor, oldPrice) : null;
    const c = costMoved ? far(costMinor, oldCost) : null;
    if (p) out.push(warn(p === "high" ? "price-high" : "price-low", id, name, priceMinor, oldPrice));
    if (c) out.push(warn(c === "high" ? "cost-high" : "cost-low", id, name, costMinor, oldCost));
    if (!out.length && (priceMoved || costMoved) && priceMinor > 0n && costMinor > 0n) {
      if (priceMinor < costMinor) out.push(warn("below-cost", id, name, priceMinor, costMinor));
      else if (!item && priceMinor >= costMinor * MARGIN) out.push(warn("margin", id, name, priceMinor, costMinor));
    }
    return out;
  });
}

/** A new item whose name is already in the stock: its quantity would be split over two items. */
export function checkNewItem(typed: string, items: Array<{ id: string; name: string }>): GuardWarning[] {
  return checkNewName(typed, items).map((w) => ({ ...w, rule: "same-item", key: `same-item|${w.key}` }));
}

/** The same name however it is typed: hamza, taa marbuta, alef maqsura, marks and spaces. */
export function plainName(name: string): string {
  return name.normalize("NFKC").replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/\s+/g, " ").trim().toLowerCase();
}

/** A "new" customer or supplier who is already in the list: the debt would be split over two names. */
export function checkNewName(typed: string, people: Array<{ id: string; name: string }>): GuardWarning[] {
  return quiet(() => {
    const t = plainName(typed);
    const same = t ? people.find((p) => plainName(p.name) === t) : undefined;
    return same ? [{ rule: "same-name", key: `same-name|${same.id}|${t}`, name: same.name, typed: 0n, usual: 0n, zeros: 0, carton: null }] : [];
  });
}
