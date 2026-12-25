import { expect, test } from "@playwright/test";
import { mockBackend } from "./mock";

// A phone's bottom bar: debts and stock are one tap away; the bell stands in the top corner of every
// screen, and search moved into «المزيد».
for (const width of [320, 360]) test(`debts, stock, bell and search at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  const bar = page.getByRole("navigation", { name: "التنقل" });
  await expect(bar.getByRole("button", { name: "البحث" })).toHaveCount(0);

  const bell = page.getByRole("banner").getByRole("button", { name: "الإشعارات" });
  const box = (await bell.boundingBox())!;
  expect(box.x + box.width).toBeGreaterThan(width - 14);
  const logo = (await page.locator(".p-topbar .sama-logo-mark:visible").first().locator("..").boundingBox())!;
  const moon = (await page.getByRole("button", { name: "الوضع الليلي" }).boundingBox())!;
  expect(logo.x + logo.width).toBeLessThanOrEqual(box.x + 1);
  expect(logo.x).toBeGreaterThanOrEqual(moon.x + moon.width - 1);

  await bar.getByRole("button", { name: "الديون" }).click();
  await expect(bar.getByRole("button", { name: "الديون" })).toHaveAttribute("aria-current", "page");
  await bar.getByRole("button", { name: "المخزون" }).click();
  await expect(bar.getByRole("button", { name: "المخزون" })).toHaveAttribute("aria-current", "page");
  await bell.click();
  await expect(page.getByRole("dialog", { name: /الإشعارات/ })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "إغلاق" }).last().click();
  await bar.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "البحث" }).click();
  await expect(page.getByPlaceholder(/ابحث/).last()).toBeVisible();
});
