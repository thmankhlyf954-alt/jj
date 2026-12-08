import { expect, test } from "@playwright/test";
import { mockBackend, ORG, USER } from "./mock";

// Every main screen fits a small and a large phone, in light and dark, with nothing wider than
// the screen (a sideways scroll on a phone is a bug), including the «بانتظار الإرسال» list.
const SCREENS: Array<[string, string | null]> = [
  ["الرئيسية", null], ["المبيعات والفواتير", "المبيعات والفواتير"], ["المخزون والمشتريات", "المخزون والمشتريات"],
  ["المصروفات", "المصروفات"], ["العملاء والديون", "العملاء والديون"], ["الصندوق", "الصندوق"], ["سجل العمليات", "سجل العمليات"],
];

for (const width of [360, 430]) {
  for (const mode of ["light", "dark"] as const) {
    test(`no sideways scroll at ${width}px in ${mode} mode`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockBackend(page);
      await page.route("https://mock.supabase.co/rest/v1/rpc/record_shop_trade", (r) => r.abort("internetdisconnected"));
      const waiting = {
        op: "trade", kind: "sales", key: "offline-sale-l1", orgId: ORG, branchId: "b1", currency: "USD", date: "2026-12-08", createdAt: 1,
        status: "pending", attempts: 0, contactId: null, cashboxId: "cb1",
        lines: [{ product_id: "p1", qty_milli: "1000", unit_minor: "75", name: "مياه معدنية باسم طويل جداً حتى يختبر قص النص على الهاتف الصغير" }], paidMinor: "75", totalMinor: "75",
      };
      await page.addInitScript(([key, items, m]) => {
        localStorage.setItem("sama-appearance", m as string);
        if (!localStorage.getItem(key as string)) localStorage.setItem(key as string, items as string);
      }, [`sama-outbox:${ORG}:${USER}`, JSON.stringify([waiting]), mode]);
      await page.goto("/");
      await page.locator(".p-fab").waitFor();
      for (const [name, entry] of SCREENS) {
        if (entry) {
          await page.getByRole("button", { name: "المزيد" }).click();
          await page.getByRole("dialog").getByText(entry, { exact: true }).click();
        }
        await page.waitForTimeout(300);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(wide, `${name} is wider than the screen by ${wide}px`).toBeLessThanOrEqual(1);
        await page.screenshot({ path: `test-results/layout/${width}-${mode}-${name}.png` });
      }
    });
  }
}
