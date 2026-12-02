import { expect, test } from "@playwright/test";
import { fakeScanner, mockBackend } from "./mock";

test("the app opens on the shop's dashboard", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await expect(page.locator("h1", { hasText: "بقالة سما" })).toBeVisible();
  await expect(page.locator(".p-fab")).toBeVisible();
});

test("scan & sell: half-screen sheet with price and stock, one tap records the sale", async ({ page }) => {
  const calls = await mockBackend(page);
  await fakeScanner(page, "6281001");
  await page.goto("/");
  await page.locator(".p-fab").click();
  const sheet = page.getByRole("dialog", { name: "مياه معدنية 500 مل" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("في المخزون")).toBeVisible();
  await sheet.getByRole("button", { name: "زيادة" }).click();
  await sheet.getByRole("button", { name: /^بيع/ }).click();
  await expect(sheet.getByText("تم البيع")).toBeVisible();
  const trade = calls.find((c) => c.fn === "record_shop_trade");
  expect(trade?.args.p_kind).toBe("sales");
  expect(trade?.args.p_lines).toEqual([{ product_id: "p1", qty_milli: "2000", unit_minor: "75" }]);
  expect(trade?.args.p_paid_minor).toBe("150");
});

test("offline: the sale is kept on the phone and sent when the internet returns", async ({ page, context }) => {
  const calls = await mockBackend(page);
  await fakeScanner(page, "6281001");
  await page.goto("/");
  await expect(page.locator("h1", { hasText: "بقالة سما" })).toBeVisible();
  await page.locator(".p-fab").click();
  const sheet = page.getByRole("dialog", { name: "مياه معدنية 500 مل" });
  await expect(sheet.getByRole("button", { name: /^بيع/ })).toBeEnabled();
  await context.setOffline(true);
  await sheet.getByRole("button", { name: /^بيع/ }).click();
  await expect(sheet.getByText("حُفظ البيع على الجهاز")).toBeVisible();
  expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(0);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length, { timeout: 15_000 }).toBe(1);
});

test("inventory and purchases are one section; a carton purchase is sent as exact piece lines", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await expect(page.getByRole("dialog").getByText("المشتريات", { exact: true })).toHaveCount(0);
  await page.getByRole("dialog").getByText("المخزون والمشتريات").click();
  await page.getByRole("tab", { name: "شراء بضاعة" }).click();
  await page.getByText("مياه معدنية 500 مل").first().click();
  await page.getByText("متابعة الشراء").click();
  const price = page.getByPlaceholder("سعر الشراء");
  await price.fill("10");
  await page.getByRole("button", { name: "إتمام الشراء" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  const trade = calls.find((c) => c.fn === "record_shop_trade")!;
  // 1 carton of 24 at 10.00: 1000 / 24 = 41 r 16 -> 8 pieces at 41 + 16 at 42 = 1000 exactly.
  expect(trade.args.p_lines).toEqual([
    { product_id: "p1", qty_milli: "8000", unit_minor: "41" },
    { product_id: "p1", qty_milli: "16000", unit_minor: "42" },
  ]);
  expect(trade.args.p_paid_minor).toBe("1000");
});
