import { expect, test } from "@playwright/test";
import { mockBackend, ORG } from "./mock";

test.beforeEach(async ({ page }) => {
  // A dollar shop with today's lira rate: every amount must also show its lira value.
  await page.addInitScript((org) => localStorage.setItem(`sama-fx:${org}`, JSON.stringify({ local: "SYP", rate: "13000" })), ORG);
});

test("the sale invoice rises from the bottom with its own «بيع»; a double tap records one sale", async ({ page }) => {
  const calls = await mockBackend(page);
  // A slow server: the second tap lands while the first sale is still being recorded.
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_shop_trade", async (r) => {
    calls.push({ fn: "record_shop_trade", args: JSON.parse(r.request().postData() || "{}") });
    await new Promise((ok) => setTimeout(ok, 800));
    return r.fulfill({ json: { invoice_id: "inv-x", number: "S2026-000010", replayed: false } });
  });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByText("مياه معدنية 500 مل").first().click();

  const sheet = page.getByRole("region", { name: "فاتورة البيع" });
  await expect(sheet).toBeVisible();
  const box = await sheet.boundingBox();
  const vh = page.viewportSize()!.height;
  expect(box!.y + box!.height).toBeGreaterThan(vh - 200); // it sits at the bottom of the screen
  const sell = sheet.getByRole("button", { name: "بيع", exact: true });
  await expect(sell).toBeVisible();
  await expect(sell).toContainText("SYP"); // the total shows its lira value on the button

  await sell.dblclick();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length, { timeout: 5000 }).toBe(1);
  await page.waitForTimeout(1200);
  expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(1);
});

test("the cash box shows the other currency in a small box under each figure", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الصندوق", { exact: true }).click();
  await expect(page.getByText("صندوق اليوم")).toBeVisible();
  // 1.50 USD at 13,000 = 19,500.00 SYP, for today's box and the general box.
  await expect(page.getByText("≈ 19,500.00 SYP")).toHaveCount(2);
});

test("home figures show both currencies", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await expect(page.locator("text=/≈ [0-9,.]+ ?SYP/").first()).toBeVisible();
});
