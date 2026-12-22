import { expect, test } from "@playwright/test";
import { mockBackend, ORG } from "./mock";

const P = { plan_code: "shop", currency: "USD", badge_ar: null, badge_en: null, active: true, max_branches: 3, max_members: 10 };
const PACKAGES = [
  { ...P, code: "monthly", name_ar: "شهري", name_en: "Monthly", months: 1, price_minor: "300", sort: 1 },
  { ...P, code: "yearly", name_ar: "دائم", name_en: "Permanent", months: 12, price_minor: "1500", sort: 3 },
];

test("the owner turns a package into «for life» in the edit window, and a shop into a lifetime one", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockBackend(page);
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const rpc = (fn: string, json: unknown) => page.route(`https://mock.supabase.co/rest/v1/rpc/${fn}`, (r) => { calls.push({ fn, args: r.request().postDataJSON() ?? {} }); return r.fulfill({ json }); });
  await rpc("is_platform_owner", true);
  await rpc("owner_list_packages", { packages: PACKAGES, plans: [{ code: "shop", name: "Shop", max_branches: 3, max_members: 10 }], whatsapp: null, note: null, trial_days: 30, owner_emails: [] });
  await rpc("owner_sales_summary", { month_minor: "0", year_minor: "0", total_minor: "0" });
  await rpc("owner_subscriptions", [
    { org_id: ORG, org_name: "بقالة النور", created_at: "2026-12-01T00:00:00Z", plan_code: "shop", period_end: "2027-12-16T00:00:00Z", members: 1, entries: 5, paid_minor: "2500" },
    { org_id: "o2", org_name: "محل الأمل", created_at: "2026-12-01T00:00:00Z", plan_code: "shop", period_end: "2126-12-16T00:00:00Z", members: 1, entries: 5, paid_minor: "1500" }]);
  await rpc("owner_save_package", null);
  await rpc("owner_set_subscription_end", null);
  page.on("dialog", (d) => void d.accept());
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("لوحة مالك المنصة", { exact: true }).click();
  await page.getByRole("tab", { name: "الباقات" }).click();
  await page.getByRole("button", { name: "تعديل", exact: true }).nth(1).click();
  const sheet = page.getByRole("dialog", { name: /تعديل «دائم»/ });
  await expect(sheet.getByText("المدة بالأشهر")).toBeVisible();
  await sheet.getByRole("button", { name: "مدى الحياة" }).click();
  await expect(sheet.getByText("المدة بالأشهر")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/lifetime-edit.png" });
  await sheet.getByRole("button", { name: "حفظ الباقة" }).click();
  await expect.poll(() => calls.find((c) => c.fn === "owner_save_package")?.args).toMatchObject({ p_code: "yearly", p_months: 1200, p_price_minor: "1500" });

  await page.getByRole("tab", { name: "المحلات" }).click();
  await expect(page.getByRole("button", { name: /محل الأمل/ })).toContainText("مدى الحياة");
  await page.getByRole("button", { name: /بقالة النور/ }).click();
  await page.getByRole("button", { name: "اجعله مدى الحياة" }).click();
  await expect.poll(() => String(calls.find((c) => c.fn === "owner_set_subscription_end")?.args.p_end)).toContain("2126-");
});

test("a shop sees the lifetime package as paid once", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_subscription_offer", (r) => r.fulfill({ json: { packages: PACKAGES.map((p) => (p.code === "yearly" ? { ...p, months: 1200 } : p)), whatsapp: "+963900000000", note: null } }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText(/الاشتراك/).first().click();
  const card = page.getByRole("button", { name: /دائم/ }).first();
  await expect(card).toContainText("تدفع مرة واحدة ولا ينتهي");
  await expect(card).toContainText("مدى الحياة");
  await expect(page.getByText(/1200/)).toHaveCount(0);
  await card.click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/lifetime-offer.png" });
});
