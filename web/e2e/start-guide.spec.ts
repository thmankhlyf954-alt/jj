import { expect, test, type Page } from "@playwright/test";
import { mockBackend, PRODUCTS } from "./mock";

const empty = async (page: Page, items: unknown[] = []) => {
  await page.route("https://mock.supabase.co/rest/v1/v_invoices_safe*", (r) => r.fulfill({ json: [] }));
  await page.route("https://mock.supabase.co/rest/v1/v_products_safe*", (r) => r.fulfill({ json: items }));
};
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
const guide = (page: Page) => page.getByRole("region", { name: "ابدأ من هنا" });

for (const theme of ["light", "dark"]) {
  test(`a new shop sees three steps, each with its video (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await mockBackend(page);
    await empty(page);
    await page.addInitScript((t) => localStorage.setItem("sama-appearance", t), theme);
    await page.goto("/");
    await expect(guide(page).getByRole("listitem")).toHaveCount(3);
    await fits(page);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `test-results/guide-home-${theme}.png` });
    await guide(page).getByRole("button", { name: /شاهد الفيديو: كيف تضيف/ }).click();
    const sheet = page.getByRole("dialog", { name: "كيف تضيف أول صنف" });
    await expect(sheet.locator("video")).toBeInViewport({ ratio: 0.99 });
    const src = await sheet.locator("video").getAttribute("src");
    expect((await page.request.get(src!)).status()).toBe(200);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `test-results/guide-video-${theme}.png` });
    await sheet.getByRole("button", { name: "جرّب الآن" }).click();
    await expect(page.getByRole("button", { name: "صنف جديد" })).toBeVisible();
  });
}

test("a finished step is ticked, the next one opens the sale, and hiding the guide lasts", async ({ page }) => {
  await mockBackend(page);
  await empty(page, PRODUCTS);
  await page.goto("/");
  await expect(guide(page).getByLabel("تم", { exact: true })).toHaveCount(1);
  await guide(page).getByRole("button", { name: /اختر الصنف واضغط/ }).click();
  await expect(page.getByPlaceholder("ابحث عن صنف أو اكتب اسماً جديداً")).toBeVisible();
  await page.goto("/");
  await guide(page).getByRole("button", { name: "إخفاء الدليل" }).click();
  await expect(guide(page)).toHaveCount(0);
  await page.goto("/");
  await expect(page.getByRole("region", { name: "اختصاراتك الذكية" })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(guide(page)).toHaveCount(0);
});

test("an unreadable answer shows no guide", async ({ page }) => {
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/v_products_safe*", (r) => (new URL(r.request().url()).searchParams.get("select") === "id" ? r.fulfill({ status: 500, json: { message: "x" } }) : r.fulfill({ json: [] })));
  await page.goto("/");
  await expect(page.getByRole("region", { name: "اختصاراتك الذكية" })).toBeVisible();
  await page.waitForTimeout(700);
  await expect(guide(page)).toHaveCount(0);
});

test("the three lessons are under Support", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/support_thread", (r) => r.fulfill({ json: [] }));
  await page.goto("/");
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الدعم", { exact: false }).first().click();
  const list = page.getByRole("region", { name: "فيديوهات قصيرة تشرح التطبيق" });
  await expect(list.getByRole("button")).toHaveCount(3);
  await fits(page);
  await page.waitForTimeout(500);
  await page.screenshot({ path: "test-results/guide-support.png" });
  await list.getByRole("button", { name: /سجّل ديناً/ }).click();
  await expect(page.getByRole("dialog", { name: "سجّل ديناً وأرسل رابطه" }).locator("video")).toBeVisible();
});
