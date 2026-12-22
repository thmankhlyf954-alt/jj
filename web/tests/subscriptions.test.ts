import { test } from "node:test";
import assert from "node:assert/strict";
import { LIFETIME, bestValue, parsePrice, perMonthMinor, priceText, savingPercent, shopStatus, toPackage, whatsappLink } from "../src/lib/subscriptions.ts";

const pk = (code: string, months: number, price: string) => toPackage({ code, name_ar: code, name_en: code, plan_code: "shop", months, price_minor: price, currency: "USD" });
const all = [pk("monthly", 1, "300"), pk("half_year", 6, "1000"), pk("yearly", 12, "1700")];

test("monthly $3, 6 months $10, yearly $17: per month and savings", () => {
  assert.deepEqual(all.map(perMonthMinor), [300n, 167n, 142n]);
  assert.deepEqual(all.map((p) => savingPercent(p, all)), [0, 44, 53]);
  assert.equal(bestValue(all), "yearly");
  assert.equal(bestValue([all[0]]), null);
});

test("prices are typed in dollars and stored in cents exactly", () => {
  assert.equal(parsePrice("17"), 1700n);
  assert.equal(parsePrice("2.5"), 250n);
  assert.equal(parsePrice("1,000.99"), 100099n);
  assert.equal(parsePrice("-1"), null);
  assert.equal(parsePrice("1.234"), null);
  assert.equal(priceText(1700n), "17");
  assert.equal(priceText(250n), "2.50");
});

test("WhatsApp link and shop status", () => {
  assert.equal(whatsappLink("+963 944-123", "مرحبا"), "https://wa.me/963944123?text=%D9%85%D8%B1%D8%AD%D8%A8%D8%A7");
  assert.equal(whatsappLink(null, "x"), null);
  assert.equal(whatsappLink("00963935920224", "x"), "https://wa.me/963935920224?text=x");
  assert.equal(whatsappLink("+963935920224", "x"), "https://wa.me/963935920224?text=x");
  const now = Date.parse("2026-12-03T00:00:00Z");
  assert.equal(shopStatus({ planCode: "shop", periodEnd: null }, now), "unlimited");
  assert.equal(shopStatus({ planCode: "shop", periodEnd: "2026-12-01T00:00:00Z" }, now), "expired");
  assert.equal(shopStatus({ planCode: "shop", periodEnd: "2026-12-06T00:00:00Z" }, now), "expiring");
  assert.equal(shopStatus({ planCode: "free", periodEnd: "2026-12-20T00:00:00Z" }, now), "trial");
  assert.equal(shopStatus({ planCode: "shop", periodEnd: "2027-12-20T00:00:00Z" }, now), "active");
});

test("a lifetime package: no monthly price or saving, and its shop never ends", () => {
  const life = pk("life", LIFETIME, "1500");
  assert.equal(savingPercent(life, [...all, life]), 0);
  assert.equal(bestValue([...all, life]), "yearly");
  const now = Date.parse("2026-12-22T00:00:00Z");
  assert.equal(shopStatus({ planCode: "shop", periodEnd: "2126-12-22T00:00:00Z" }, now), "unlimited");
  assert.equal(shopStatus({ planCode: "shop", periodEnd: "2099-12-31T20:59:59Z" }, now), "unlimited"); // set by hand
  assert.equal(shopStatus({ planCode: "shop", periodEnd: "2098-01-01T00:00:00Z" }, now), "active");
});
