// The app without internet, as on the phone: every screen opened once online, then the connection
// is cut (the app files stay on the phone, as in the Android app) and every screen must open from
// the saved copies, with no red error. Then the app is restarted offline.
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mockBackend } from "./mock";

const ROUTES: Array<[string, string | null]> = [
  ["المبيعات والفواتير", null], ["المبيعات والفواتير", "سجل الفواتير"],
  ["المخزون", null], ["المخزون", "فاتورة مورد"],
  ["المصروفات", null],
  ["العملاء والديون", null], ["العملاء والديون", "الأسماء"],
  ["الصندوق", null], ["سجل العمليات", null],
];

async function open(page: Page, entry: string, tab: string | null) {
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText(entry, { exact: true }).first().click();
  if (tab) await page.getByRole(tab === "فاتورة مورد" ? "button" : "tab", { name: tab }).click();
  await page.waitForTimeout(1200);
}

test("offline: every screen opens from the saved copies, and the app restarts offline", async ({ page }) => {
  let offline = false;
  await mockBackend(page);
  await page.route("https://mock.supabase.co/**", (r) => (offline ? r.abort("internetdisconnected") : r.fallback()));
  await page.addInitScript(() => {
    if (sessionStorage.getItem("test-offline") === "1") Object.defineProperty(navigator, "onLine", { get: () => false });
  });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  for (const [e, t] of ROUTES) await open(page, e, t);

  offline = true;
  await page.evaluate(() => { Object.defineProperty(navigator, "onLine", { get: () => false, configurable: true }); window.dispatchEvent(new Event("offline")); });
  const red = page.getByText(/تعذر|لم تتم العملية/);
  for (const [e, t] of ROUTES) {
    await open(page, e, t);
    await expect(red, `${e}${t ? ` / ${t}` : ""}`).toHaveCount(0);
  }

  // Restart without internet: the shop opens from this device.
  await page.evaluate(() => sessionStorage.setItem("test-offline", "1"));
  await page.reload();
  await expect(page.locator("h1", { hasText: "بقالة سما" })).toBeVisible({ timeout: 15_000 });
  await expect(red).toHaveCount(0);
});
