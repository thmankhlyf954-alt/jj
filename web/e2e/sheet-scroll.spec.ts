import { expect, test } from "@playwright/test";
import { mockBackend } from "./mock";

// With a sheet open, the page behind it does not move; closed, it scrolls again from where it was.
test("the page behind an open sheet stays still", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  const y = () => page.evaluate(() => window.scrollY);
  const wheel = async (at: number) => { await page.mouse.move(180, at); await page.mouse.wheel(0, 400); await page.waitForTimeout(250); };
  await wheel(300);
  const start = await y();
  expect(start).toBeGreaterThan(50);
  for (const name of ["المزيد", "الإشعارات"]) {
    const at = await y();
    await page.getByRole("button", { name }).filter({ visible: true }).first().click();
    const sheet = page.getByRole("dialog");
    await expect(sheet).toBeVisible();
    const top = (await sheet.locator(".p-sheet").boundingBox())!.y;
    await wheel(Math.max(20, top / 2)); // the dark part above it
    await wheel(620); // the sheet itself, to its end
    await wheel(620);
    expect(await y()).toBe(at);
    await sheet.getByRole("button", { name: "إغلاق" }).last().click();
    await expect(sheet).toHaveCount(0);
    expect(await y()).toBe(at);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await wheel(300);
  expect(await y()).toBeGreaterThan(50);
});
