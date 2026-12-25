import { expect, test } from "@playwright/test";
import { copyFileSync } from "node:fs";
import { mockBackend } from "./mock";

// The customer gets the invoice as a picture on white. With the app in the dark look its letters were pale
// on that white and could not be read; the paper keeps dark ink whatever the look.
for (const mode of ["light", "dark"]) test(`the invoice picture is readable in the ${mode} look`, async ({ page }) => {
  await mockBackend(page);
  await page.addInitScript((m) => {
    localStorage.setItem("sama-appearance", m);
    Object.defineProperty(navigator, "canShare", { value: undefined });
  }, mode);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByRole("tab", { name: "سجل الفواتير" }).click();
  await page.getByRole("button", { name: "فتح الفاتورة S2026-000007" }).click();
  const receipt = page.getByRole("dialog", { name: "إيصال البيع" });
  await expect(receipt.getByText("صابون غار حلبي")).toBeVisible();

  const faint = await receipt.locator(".paper").evaluate((paper) => {
    const light = (c: string) => {
      const [r, g, b] = c.match(/[\d.]+/g)!.map(Number).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return [...paper.querySelectorAll<HTMLElement>("*")]
      .filter((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()))
      .map((e) => ({ text: e.textContent!.trim().slice(0, 30), contrast: 1.05 / (light(getComputedStyle(e).color) + 0.05) }))
      .filter((x) => x.contrast < 4.5);
  });
  expect(faint).toEqual([]);

  const download = page.waitForEvent("download");
  await receipt.getByRole("button", { name: /إرسال الفاتورة كصورة/ }).click();
  copyFileSync((await (await download).path())!, `test-results/receipt-${mode}.png`);
});
