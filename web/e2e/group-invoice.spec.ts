import { expect, test } from "@playwright/test";
import { mockBackend } from "./mock";

// Several items on one invoice: «أضف غرضاً آخر» shows the items again; the red X empties it, asking first.
for (const dark of [false, true]) test(`one invoice for several items (${dark ? "dark" : "light"})`, async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  if (dark) await page.addInitScript(() => localStorage.setItem("sama-appearance", "dark"));
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: /^بيع/ }).filter({ hasText: "فاتورة مبيعات" }).first().click();
  const invoice = page.getByRole("region", { name: "فاتورة البيع" });
  const items = page.getByRole("button", { name: /صابون غار حلبي/ });
  await items.first().click();
  await expect(invoice).toBeVisible();
  // One item: the X empties at once.
  await invoice.getByRole("button", { name: "تفريغ الفاتورة" }).click();
  await expect(invoice).toHaveCount(0);

  await items.first().click();
  await invoice.getByRole("button", { name: "أضف غرضاً آخر للفاتورة" }).click();
  await expect(invoice.getByRole("button", { name: "أضف غرضاً آخر للفاتورة" })).toHaveCount(0); // folded
  const search = page.getByPlaceholder(/ابحث عن صنف/);
  await expect(search).toBeInViewport();
  await page.getByRole("button", { name: /مياه معدنية/ }).first().click();
  await expect(invoice.getByRole("button", { name: "فتح الفاتورة" })).toContainText("2"); // stays folded for the next one
  await page.screenshot({ path: `/tmp/group-folded-${dark ? "dark" : "light"}.png` });
  await invoice.getByRole("button", { name: "فتح الفاتورة" }).click();
  await expect(invoice.getByLabel("العدد")).toHaveCount(2);
  await page.screenshot({ path: `/tmp/group-${dark ? "dark" : "light"}.png` });
  const x = invoice.getByRole("button", { name: "تفريغ الفاتورة" });
  const box = (await x.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  await x.click();
  await expect(invoice.getByLabel("العدد")).toHaveCount(2); // asks first
  await page.screenshot({ path: `/tmp/group-sure-${dark ? "dark" : "light"}.png` });
  await invoice.getByRole("button", { name: "تأكيد حذف كل الأصناف" }).click();
  await expect(invoice).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});
