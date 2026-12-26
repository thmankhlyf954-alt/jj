import { expect, test, type Page } from "@playwright/test";
import { mockBackend, ORG, PRODUCTS } from "./mock";

const RPC = "https://mock.supabase.co/rest/v1/rpc/", REST = "https://mock.supabase.co/rest/v1/";
const nav = (page: Page, name: string) => page.getByRole("navigation", { name: "التنقل" }).getByRole("button", { name }).click();
const sell = async (page: Page) => { await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText("المبيعات والفواتير").click(); };
const bill = (page: Page) => page.getByRole("region", { name: "فاتورة البيع" });
const open = async (page: Page) => { await page.goto("/"); await page.locator(".p-fab").waitFor(); };

test("an invoice being built survives leaving the screen and closing the app; once sold it is gone", async ({ page }) => {
  const calls = await mockBackend(page);
  await open(page); await sell(page);
  await page.getByText("مياه معدنية 500 مل").first().click();
  await page.getByText("صابون غار حلبي").first().click();
  await nav(page, "المخزون");
  await sell(page);
  await expect(bill(page).getByText("صابون غار حلبي")).toBeVisible();
  await open(page); await sell(page);
  await expect(bill(page).getByText("مياه معدنية 500 مل")).toBeVisible();
  await bill(page).getByRole("button", { name: "بيع", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  await expect(bill(page)).toHaveCount(0);
  await open(page); await sell(page);
  await expect(page.getByText("صابون غار حلبي").first()).toBeVisible();
  await expect(bill(page)).toHaveCount(0);
  expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(1);
});

for (const recorded of [true, false]) test(`the app closed while a sale was on its way (${recorded ? "it arrived" : "it did not"})`, async ({ page, context }) => {
  await mockBackend(page);
  await page.route(RPC + "record_shop_trade", () => { /* no answer */ });
  await open(page); await sell(page);
  await page.getByText("صابون غار حلبي").first().click();
  const sent = page.waitForRequest(RPC + "record_shop_trade");
  await bill(page).getByRole("button", { name: "بيع", exact: true }).click();
  await sent;
  // The phone kills the app: nothing of the page runs any more, only what it stored is left.
  await page.close();
  page = await context.newPage();
  await mockBackend(page);
  // Half a minute later (a younger one may still be on its way).
  await page.addInitScript(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("sama-sent:")) localStorage.setItem(k, localStorage.getItem(k)!.replace(/"at":(\d+)/g, (_, n) => `"at":${Number(n) - 30_000}`)); });
  await page.route(RPC + "get_operation_result", (r) => r.fulfill({ json: recorded ? { number: "S2026-000099" } : null }));
  await open(page); await sell(page);
  await expect(page.getByText("مياه معدنية 500 مل").first()).toBeVisible();
  await page.waitForTimeout(700);
  await expect(bill(page)).toHaveCount(recorded ? 0 : 1);
});

test("a new rate moves the prices on the open invoice, but not a price typed by hand", async ({ page }) => {
  await page.addInitScript((org) => localStorage.setItem(`sama-fx:${org}`, JSON.stringify({ local: "SYP", rate: "153" })), ORG);
  await mockBackend(page);
  let up = 1n;
  await page.route(REST + "v_products_safe*", (r) => r.fulfill({ json: PRODUCTS.slice(0, 2).map((p) => ({ ...p, price_minor: String(BigInt(p.price_minor) * up) })) }));
  await open(page); await sell(page);
  await page.getByText("مياه معدنية 500 مل").first().click();
  await page.getByText("صابون غار حلبي").first().click();
  const price = bill(page).getByLabel("السعر (SYP)");
  await price.nth(1).fill("1.40");
  up = 2n;
  await page.evaluate(() => window.dispatchEvent(new Event("sama-rate-saved")));
  await expect(price.nth(0)).toHaveValue("1.50");
  await expect(price.nth(1)).toHaveValue("1.40");
  await expect(page.getByText(/تغيّرت أسعار محفوظة/)).toBeVisible();
});

test("saving an item without touching its price sends no price", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route(RPC + "save_product", (r) => { calls.push({ fn: "save_product", args: r.request().postDataJSON() }); return r.fulfill({ json: "p1" }); });
  await open(page); await nav(page, "المخزون");
  const edit = page.getByRole("dialog", { name: "تعديل صنف" });
  const save = async (price?: string) => {
    await page.getByRole("button", { name: /مياه معدنية 500 مل.*بيع/ }).first().click();
    if (price) await edit.getByLabel("سعر البيع (SYP)").fill(price);
    await edit.getByRole("button", { name: /^حفظ/ }).click();
    await expect(edit).toHaveCount(0);
  };
  await save(); await save("0.80");
  expect(calls.filter((c) => c.fn === "save_product").map((c) => c.args.p_price_minor)).toEqual([null, "80"]);
});

test("a new item with a saved name is asked about", async ({ page }) => {
  await mockBackend(page);
  await open(page); await nav(page, "المخزون");
  await page.getByRole("button", { name: "صنف جديد" }).click();
  await page.getByLabel("اسم الصنف").fill("صابون غار حلبي");
  await page.getByLabel("سعر البيع (SYP)").fill("2");
  await page.getByRole("dialog").getByRole("button", { name: /^(إضافة|حفظ|أضف)/ }).last().click();
  await expect(page.getByRole("alertdialog").getByText(/هذا الصنف مسجّل عندك/)).toBeVisible();
});

test("the sale screen left while it saves, and opened again: one sale, and nothing comes back", async ({ page }) => {
  const calls = await mockBackend(page);
  let answer = () => {};
  const held = new Promise<void>((ok) => { answer = ok; });
  await page.route(RPC + "record_shop_trade", async (r) => { calls.push({ fn: "record_shop_trade", args: r.request().postDataJSON() }); await held; return r.fulfill({ json: { invoice_id: "inv-x", number: "S2026-000010", replayed: false } }); });
  await open(page); await sell(page);
  await page.getByText("صابون غار حلبي").first().click();
  await bill(page).getByRole("button", { name: "بيع", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  await nav(page, "المخزون"); await sell(page);
  await expect(page.getByText("مياه معدنية 500 مل").first()).toBeVisible();
  await expect(bill(page)).toHaveCount(0);
  answer();
  await page.waitForTimeout(1000);
  await expect(bill(page)).toHaveCount(0);
  expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(1);
});

for (const recorded of [true, false]) test(`goods bought with the owner's own money, the answer lost (${recorded ? "recorded" : "not recorded"})`, async ({ page }) => {
  test.setTimeout(90_000);
  const calls = await mockBackend(page);
  await page.route(RPC + "record_owner_funded_purchase", (r) => { calls.push({ fn: "own", args: r.request().postDataJSON() }); return r.abort(); });
  await page.route(RPC + "get_operation_result", (r) => r.fulfill({ json: recorded ? { number: "P2026-000099" } : null }));
  await open(page); await nav(page, "المخزون");
  await page.getByRole("button", { name: "فاتورة مورد" }).click();
  await page.getByText("صابون غار حلبي").first().click();
  await page.getByText("من مالي").first().click();
  await page.getByRole("button", { name: "شراء", exact: true }).click();
  await expect(page.getByText(/لا تُعد كتابة الفاتورة/)).toBeVisible();
  const line = page.getByPlaceholder("سعر الشراء");
  await expect(line).toHaveCount(0);
  if (recorded) { await expect(page.getByText(/سُجّلت برقم P2026-000099/)).toBeVisible({ timeout: 40_000 }); await expect(line).toHaveCount(0); }
  else await expect(line).toHaveCount(1, { timeout: 40_000 });
  expect(calls.filter((c) => c.fn === "own")).toHaveLength(1);
});
