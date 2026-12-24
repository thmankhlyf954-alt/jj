import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mockBackend } from "./mock";

// The phone says it is connected and the server never answers (a very weak 2G line).
const STOCK = [{ product_id: "p1", branch_id: "b1", qty_milli: "50000" }, { product_id: "p2", branch_id: "b1", qty_milli: "50000" }];
const sell = (page: Page) => page.getByRole("button", { name: "بيع", exact: true }).last();
const soap = (page: Page) => page.getByRole("button", { name: /صابون غار حلبي/ }).first();

test("a line that does not answer: the sale is kept in seconds, and sent later once, under the same key", async ({ page }) => {
  test.setTimeout(150_000);
  await page.clock.install();
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/v_stock_on_hand*", (r) => r.fulfill({ json: STOCK }));
  const sent: Array<Record<string, unknown>> = []; const recorded = new Map<string, string>();
  let dead = false;
  await page.route("https://mock.supabase.co/**", (r) => (dead && !r.request().url().includes("record_shop_trade") ? undefined : r.fallback()));
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_shop_trade", (r) => {
    const a = JSON.parse(r.request().postData() || "{}") as Record<string, unknown>, key = String(a.p_key);
    sent.push(a);
    const replayed = recorded.has(key);
    if (!replayed) recorded.set(key, `S2026-${recorded.size + 1}`); // it did arrive; only the answer is lost
    if (dead) return;
    return r.fulfill({ json: { invoice_id: `inv-${key}`, number: recorded.get(key), replayed } });
  });
  await page.goto("/"); await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await soap(page).waitFor(); await page.waitForTimeout(500);
  dead = true;
  await soap(page).click(); await sell(page).click();
  await page.waitForTimeout(300);
  await page.clock.runFor(8_000); await expect(page.getByText("حُفظ البيع على الجهاز")).toHaveCount(0);
  await page.clock.runFor(2_500); await expect(page.getByText("حُفظ البيع على الجهاز").first()).toBeVisible();
  expect(sent).toHaveLength(1);
  // The next customer waits less, and the very same sale again is a sale of its own.
  await soap(page).click(); await sell(page).click();
  await page.waitForTimeout(300); await page.clock.runFor(4_500);
  await expect(page.getByText("2 عملية بانتظار الإرسال")).toBeVisible();
  expect(sent).toHaveLength(2);
  dead = false;
  for (let i = 0; i < 6 && sent.length < 4; i++) { await page.clock.runFor(61_000); await page.waitForTimeout(500); }
  await expect(page.getByText(/عملية بانتظار الإرسال/)).toHaveCount(0);
  expect(recorded.size).toBe(2); // two sales, sent twice each, recorded once each
  expect(new Set(sent.map((s) => s.p_key)).size).toBe(2);
  expect(sent.every((s) => JSON.stringify(s.p_lines) === JSON.stringify(sent[0].p_lines))).toBe(true);
});

test("a sale that did arrive is kept too when this phone thinks the stock is short", async ({ page }) => {
  await page.clock.install();
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/v_stock_on_hand*", (r) => r.fulfill({ json: [{ product_id: "p2", branch_id: "b1", qty_milli: "0" }] }));
  let dead = false; const keys: string[] = [];
  await page.route("https://mock.supabase.co/**", (r) => (dead && !r.request().url().includes("record_shop_trade") ? undefined : r.fallback()));
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_shop_trade", (r) => { keys.push(JSON.parse(r.request().postData() || "{}").p_key); if (!dead) return r.fulfill({ json: { invoice_id: "i1", number: "S2026-1", replayed: true } }); });
  await page.goto("/"); await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await soap(page).waitFor(); await page.waitForTimeout(500);
  dead = true;
  await soap(page).click(); await sell(page).click(); await page.waitForTimeout(300); await page.clock.runFor(10_500);
  await expect(page.getByText("حُفظ البيع على الجهاز").first()).toBeVisible();
  dead = false;
  for (let i = 0; i < 4 && keys.length < 2; i++) { await page.clock.runFor(61_000); await page.waitForTimeout(400); }
  expect(keys).toHaveLength(2); expect(keys[0]).toBe(keys[1]);
});
