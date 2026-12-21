import { test } from "node:test";
import assert from "node:assert/strict";
import { groupByCategory, shelfValue, sortItems, unitCost, unitProfit } from "../src/lib/inventory-view.ts";
import type { StockItem } from "../src/lib/shop.ts";

const item = (id: string, o: Partial<StockItem> = {}): StockItem => ({
  id, sku: `S${id}`, name: id, price_minor: "0", cost_minor: "0", track_stock: true, currency: "SYP",
  category: null, unit: "unit", min_qty_milli: null,
  qtyMilli: 0n, valueMinor: null, ownQtyMilli: 0n, ownValueMinor: null, ...o,
});

test("unit cost: recorded purchases first, then the card's price; unknown stays unknown", () => {
  assert.equal(unitCost(item("a", { ownQtyMilli: 3000n, ownValueMinor: 1000n, cost_minor: "500" })), 333n);
  assert.equal(unitCost(item("b", { cost_minor: "500" })), 500n);
  assert.equal(unitCost(item("c")), null);
  assert.equal(unitProfit(item("d", { price_minor: "700", cost_minor: "500" })), 200n);
  assert.equal(unitProfit(item("e", { price_minor: "400", cost_minor: "500" })), -100n);
  assert.equal(unitProfit(item("f", { price_minor: "700" })), null);
});

test("shelf value: recorded value, else quantity × card cost (exact), nothing for empty or uncounted", () => {
  assert.equal(shelfValue(item("a", { qtyMilli: 2500n, valueMinor: 9000n, cost_minor: "1" })), 9000n);
  assert.equal(shelfValue(item("b", { qtyMilli: 2500n, cost_minor: "1000" })), 2500n);
  assert.equal(shelfValue(item("c", { qtyMilli: 0n, valueMinor: 9000n })), 0n);
  assert.equal(shelfValue(item("d", { track_stock: false, qtyMilli: 5000n, cost_minor: "10" })), 0n);
});

test("sorting: name A→Z in Arabic; quantity, value, profit high→low; unknowns last; ties by name", () => {
  const xs = [
    item("1", { name: "سكر", qtyMilli: 5000n, price_minor: "150", cost_minor: "100" }),
    item("2", { name: "أرز", qtyMilli: 9000n, price_minor: "300", cost_minor: "100" }),
    item("3", { name: "خبز", track_stock: false, price_minor: "50" }),
    item("4", { name: "بن", qtyMilli: 5000n, price_minor: "900", cost_minor: "100" }),
  ];
  assert.deepEqual(sortItems(xs, "name").map((i) => i.name), ["أرز", "بن", "خبز", "سكر"]);
  assert.deepEqual(sortItems(xs, "qty").map((i) => i.name), ["أرز", "بن", "سكر", "خبز"]);
  assert.deepEqual(sortItems(xs, "value").map((i) => i.name), ["أرز", "بن", "سكر", "خبز"]);
  assert.deepEqual(sortItems(xs, "profit").map((i) => i.name), ["بن", "أرز", "سكر", "خبز"]);
  assert.deepEqual(xs.map((i) => i.id), ["1", "2", "3", "4"], "the original list is not reordered");
});

test("grouping: one group per category A→Z, uncategorised last, with in-stock count and exact value", () => {
  const xs = sortItems([
    item("1", { name: "حليب", category: "ألبان", qtyMilli: 2000n, cost_minor: "250" }),
    item("2", { name: "لبن", category: " ألبان ", qtyMilli: 0n, cost_minor: "100" }),
    item("3", { name: "صابون", category: null, qtyMilli: 1000n, valueMinor: 77n }),
    item("4", { name: "شاي", category: "مشروبات", qtyMilli: 3000n, valueMinor: 1234567890123456789n }),
  ], "name");
  const g = groupByCategory(xs);
  assert.deepEqual(g.map((x) => x.category), ["ألبان", "مشروبات", null]);
  assert.deepEqual(g.map((x) => x.items.map((i) => i.name)), [["حليب", "لبن"], ["شاي"], ["صابون"]]);
  assert.deepEqual(g.map((x) => x.inStock), [1, 1, 1]);
  assert.deepEqual(g.map((x) => x.valueMinor), [500n, 1234567890123456789n, 77n]);
  const total = g.reduce((t, x) => t + x.valueMinor, 0n);
  assert.equal(total, xs.reduce((t, i) => t + shelfValue(i), 0n), "groups add up to the whole list");
});

import { alertsOf, countAlerts, daysSince } from "../src/lib/inventory-view.ts";
const NOW = Date.UTC(2026, 11, 21);
const DAY = 86_400_000;

test("alerts: out of stock, low by its minimum, sold at a loss, without a price", () => {
  assert.deepEqual(alertsOf(item("a", { qtyMilli: 0n, price_minor: "100", cost_minor: "50" }), undefined, NOW), ["out"]);
  assert.deepEqual(alertsOf(item("b", { qtyMilli: -2000n, price_minor: "100" }), undefined, NOW), ["out"]);
  assert.deepEqual(alertsOf(item("c", { qtyMilli: 3000n, min_qty_milli: "3000", price_minor: "100" }), undefined, NOW), ["low"]);
  assert.deepEqual(alertsOf(item("d", { qtyMilli: 4000n, min_qty_milli: "3000", price_minor: "100" }), undefined, NOW), []);
  assert.deepEqual(alertsOf(item("e", { qtyMilli: 4000n, price_minor: "90", cost_minor: "100" }), undefined, NOW), ["loss"]);
  assert.deepEqual(alertsOf(item("f", { qtyMilli: 4000n, price_minor: "100", cost_minor: "100" }), undefined, NOW), [], "selling at cost is not a loss");
  assert.deepEqual(alertsOf(item("g", { qtyMilli: 4000n, price_minor: "0", cost_minor: "100" }), undefined, NOW), ["noPrice"]);
  assert.deepEqual(alertsOf(item("h", { track_stock: false, qtyMilli: 0n, price_minor: "100" }), undefined, NOW), [], "a service is never out of stock");
  // The average of recorded purchases decides the loss, not the card price.
  assert.deepEqual(alertsOf(item("i", { qtyMilli: 2000n, price_minor: "120", cost_minor: "100", ownQtyMilli: 2000n, ownValueMinor: 300n }), undefined, NOW), ["loss"]);
});

test("alerts: stagnant = no restock and no sale in 30 days; unknown history never alerts", () => {
  const s = item("s", { qtyMilli: 5000n, price_minor: "100" });
  assert.deepEqual(alertsOf(s, { lastSoldAt: null, lastInAt: NOW - 40 * DAY }, NOW), ["stale"]);
  assert.deepEqual(alertsOf(s, { lastSoldAt: NOW - 31 * DAY, lastInAt: NOW - 90 * DAY }, NOW), ["stale"]);
  assert.deepEqual(alertsOf(s, { lastSoldAt: NOW - 5 * DAY, lastInAt: NOW - 90 * DAY }, NOW), [], "sold recently");
  assert.deepEqual(alertsOf(s, { lastSoldAt: null, lastInAt: NOW - 10 * DAY }, NOW), [], "received recently");
  assert.deepEqual(alertsOf(s, { lastSoldAt: NOW - 60 * DAY, lastInAt: NOW - 1 * DAY }, NOW), [], "restocked yesterday after a long gap: not stagnant yet");
  assert.deepEqual(alertsOf(s, { lastSoldAt: null, lastInAt: null }, NOW), [], "no movement known");
  assert.deepEqual(alertsOf(s, undefined, NOW), [], "history not loaded");
  assert.deepEqual(alertsOf(item("z", { qtyMilli: 0n, price_minor: "100" }), { lastSoldAt: null, lastInAt: NOW - 90 * DAY }, NOW), ["out"], "nothing on the shelf is not stagnant");
});

test("alerts: counted per kind; days since", () => {
  const xs = [item("1", { qtyMilli: 0n, price_minor: "0" }), item("2", { qtyMilli: 9000n, price_minor: "100" }), item("3", { qtyMilli: 9000n, price_minor: "50", cost_minor: "60" })];
  const acts = new Map([["2", { lastSoldAt: null, lastInAt: NOW - 60 * DAY }]]);
  assert.deepEqual(countAlerts(xs, acts, NOW), { out: 1, low: 0, loss: 1, noPrice: 1, stale: 1 });
  assert.deepEqual(countAlerts(xs, null, NOW), { out: 1, low: 0, loss: 1, noPrice: 1, stale: 0 });
  assert.equal(daysSince(NOW - 45 * DAY - 5, NOW), 45);
  assert.equal(daysSince(NOW + 1000, NOW), 0);
});
