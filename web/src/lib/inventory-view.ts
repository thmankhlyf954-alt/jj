// How the inventory list is arranged: sorted by one key and, if asked, grouped under each
// category with its own count and value. Reads the items only; nothing here changes stock.
import { averageCost, type StockItem } from "./shop.ts";

export type InvSort = "name" | "qty" | "value" | "profit";
export const INV_SORTS: readonly InvSort[] = ["name", "qty", "value", "profit"];

/** Value on the shelf: the recorded purchases (as the dashboard), else quantity × card cost. */
export function shelfValue(i: StockItem): bigint {
  if (!i.track_stock || i.qtyMilli <= 0n) return 0n;
  return i.valueMinor ?? (i.qtyMilli * BigInt(i.cost_minor)) / 1000n;
}

/** Cost of one unit: the average of recorded purchases, else the card's purchase price; null when unknown. */
export function unitCost(i: StockItem): bigint | null {
  const avg = averageCost(i);
  if (avg !== null && avg > 0n) return avg;
  const card = BigInt(i.cost_minor);
  return card > 0n ? card : null;
}

/** Profit on one unit at today's sale price; null when the cost is unknown. */
export function unitProfit(i: StockItem): bigint | null {
  const c = unitCost(i);
  return c === null ? null : BigInt(i.price_minor) - c;
}

const cmpBig = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a: StockItem, b: StockItem) => a.name.localeCompare(b.name, "ar") || a.id.localeCompare(b.id);
// Items without a counted quantity (services) come after counted ones when sorting by quantity.
const qtyKey = (i: StockItem) => (i.track_stock ? i.qtyMilli : null);

/** A new sorted array: name A→Z; quantity, value and profit high→low; ties by name. */
export function sortItems(items: readonly StockItem[], key: InvSort): StockItem[] {
  const out = [...items];
  out.sort((a, b) => {
    if (key === "name") return byName(a, b);
    let ka: bigint | null, kb: bigint | null;
    if (key === "qty") { ka = qtyKey(a); kb = qtyKey(b); }
    else if (key === "value") { ka = shelfValue(a); kb = shelfValue(b); }
    else { ka = unitProfit(a); kb = unitProfit(b); }
    if (ka === null && kb === null) return byName(a, b);
    if (ka === null) return 1;
    if (kb === null) return -1;
    return cmpBig(kb, ka) || byName(a, b);
  });
  return out;
}

export type InvGroup = { category: string | null; items: StockItem[]; inStock: number; valueMinor: bigint };

/** Groups (already sorted) items by category, named categories A→Z, items without one last. */
export function groupByCategory(items: readonly StockItem[]): InvGroup[] {
  const map = new Map<string | null, StockItem[]>();
  for (const i of items) {
    const k = i.category?.trim() || null;
    const list = map.get(k);
    if (list) list.push(i); else map.set(k, [i]);
  }
  const keys = [...map.keys()].sort((a, b) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b, "ar")));
  return keys.map((k) => {
    const list = map.get(k)!;
    return {
      category: k,
      items: list,
      inStock: list.filter((i) => i.track_stock && i.qtyMilli > 0n).length,
      valueMinor: list.reduce((t, i) => t + shelfValue(i), 0n),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Smart alerts: what needs the owner's attention in the stock. Each item may carry several.
export type InvAlert = "out" | "low" | "loss" | "noPrice" | "stale";
export const INV_ALERTS: readonly InvAlert[] = ["out", "low", "loss", "noPrice", "stale"];
/** Days without a sale and without a restock (with stock on the shelf) that make an item stagnant. */
export const STALE_DAYS = 30;

export type SalesActivity = { lastSoldAt: number | null; lastInAt: number | null };

export function alertsOf(i: StockItem, act: SalesActivity | undefined, now: number): InvAlert[] {
  const out: InvAlert[] = [];
  const counted = i.track_stock;
  if (counted && i.qtyMilli <= 0n) out.push("out");
  else if (counted && i.min_qty_milli !== null && i.qtyMilli <= BigInt(i.min_qty_milli)) out.push("low");
  const price = BigInt(i.price_minor);
  if (price <= 0n) out.push("noPrice");
  else {
    const c = unitCost(i);
    if (c !== null && price < c) out.push("loss");
  }
  // Stagnant only when the sales history is known (act given) and the stock is not new.
  if (act && counted && i.qtyMilli > 0n) {
    const limit = now - STALE_DAYS * 86_400_000;
    const oldStock = act.lastInAt !== null && act.lastInAt <= limit;
    const noRecentSale = act.lastSoldAt === null || act.lastSoldAt <= limit;
    if (oldStock && noRecentSale) out.push("stale");
  }
  return out;
}

/** How many items carry each alert. */
export function countAlerts(items: readonly StockItem[], acts: ReadonlyMap<string, SalesActivity> | null, now: number): Record<InvAlert, number> {
  const n: Record<InvAlert, number> = { out: 0, low: 0, loss: 0, noPrice: 0, stale: 0 };
  for (const i of items) for (const a of alertsOf(i, acts ? acts.get(i.id) ?? { lastSoldAt: null, lastInAt: null } : undefined, now)) n[a]++;
  return n;
}

/** Whole days since a moment, for «لم يُبع منذ N يوماً». */
export function daysSince(at: number, now: number): number {
  return Math.max(0, Math.floor((now - at) / 86_400_000));
}
