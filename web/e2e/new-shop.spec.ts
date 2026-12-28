import { expect, test } from "@playwright/test";
import { mockBackend, ORG } from "./mock";

const SHOP = { created_at: "2026-12-23T09:00:00Z", plan_code: "free", period_end: "2099-01-01T00:00:00Z", members: 1, entries: 0, paid_minor: "0", owner_email: "x@y.z" };

for (const theme of ["light", "dark"]) {
  test(`every shop is in the owner's list, marked real or test, and stays there when changed (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await mockBackend(page);
    let tests = ["t1", "t2"];
    const marked: unknown[] = [];
    const rpc = (fn: string, json: () => unknown) => page.route(`https://mock.supabase.co/rest/v1/rpc/${fn}`, (r) => r.fulfill({ json: json() }));
    await rpc("is_platform_owner", () => true);
    await rpc("owner_list_packages", () => ({ packages: [], plans: [], whatsapp: null, note: null, trial_days: 30, owner_emails: [] }));
    await rpc("owner_sales_summary", () => ({ month_minor: "0", year_minor: "0", total_minor: "0", trial: 1 }));
    await rpc("owner_subscriptions", () => [{ ...SHOP, org_id: "r1", org_name: "بقالة النور" }, { ...SHOP, org_id: "t1", org_name: "محل تجربة" }, { ...SHOP, org_id: "t2", org_name: "تجربة ثانية" }]);
    await rpc("owner_test_shops", () => tests);
    await page.route("https://mock.supabase.co/rest/v1/rpc/owner_mark_test", (r) => { marked.push(r.request().postDataJSON()); tests = r.request().postDataJSON().p_test ? [...tests, r.request().postDataJSON().p_org] : tests.filter((x) => x !== r.request().postDataJSON().p_org); return r.fulfill({ json: null }); });
    await page.addInitScript((t) => localStorage.setItem("sama-appearance", t), theme);
    await page.goto("/");
    await page.locator(".p-fab").waitFor();
    await page.getByRole("button", { name: "المزيد" }).click();
    await page.getByRole("dialog").getByText("لوحة مالك المنصة", { exact: true }).click();
    const real = page.getByRole("button", { name: /محلات حقيقية/ });
    await expect(real).toContainText("المحلات التجريبية (2)");
    await expect(real.locator(".num")).toHaveText("1");
    await page.waitForTimeout(400);
    await page.screenshot({ path: `test-results/owner-real-${theme}.png` });
    await real.click();
    await expect(page.getByRole("button", { name: /بقالة النور/ })).toBeVisible();
    await expect(page.getByRole("button", { name: /محل تجربة/ })).toContainText("تجريبي");
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `/tmp/shops-${theme}.png` });
    // Marked as a test: the sheet stays open on the new choice, and the shop is still in the list.
    await page.getByRole("button", { name: /بقالة النور/ }).click();
    const choice = page.getByRole("dialog").getByRole("group", { name: "نوع الحساب" });
    await expect(choice.getByRole("button", { name: "حقيقي" })).toHaveAttribute("aria-pressed", "true");
    await choice.getByRole("button", { name: "تجريبي" }).click();
    await expect(choice.getByRole("button", { name: "تجريبي" })).toHaveAttribute("aria-pressed", "true");
    await page.waitForTimeout(400);
    await page.screenshot({ path: `/tmp/shop-kind-${theme}.png` });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /بقالة النور/ })).toContainText("تجريبي");
    await expect(page.getByRole("button", { name: "الكل 3" })).toBeVisible();
    await page.getByRole("button", { name: "حقيقي 0" }).click();
    await expect(page.getByRole("button", { name: /بقالة النور/ })).toHaveCount(0);
    await page.getByRole("button", { name: "تجريبي 3" }).click();
    await page.getByRole("button", { name: /محل تجربة/ }).click();
    await choice.getByRole("button", { name: "حقيقي" }).click();
    await expect(choice.getByRole("button", { name: "حقيقي" })).toHaveAttribute("aria-pressed", "true");
    expect(marked).toEqual([{ p_org: "r1", p_test: true }, { p_org: "t1", p_test: false }]);
  });
}

test("a new shop is announced once it is made, and is made even when the alert fails", async ({ page }) => {
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/memberships*", (r) => r.fulfill({ json: [] }));
  await page.route("https://mock.supabase.co/rest/v1/rpc/create_organization", (r) => r.fulfill({ json: ORG }));
  const sent: unknown[] = [];
  await page.route("https://mock.supabase.co/functions/v1/support-notify", (r) => { sent.push(r.request().postDataJSON()); return sent.length === 1 ? r.fulfill({ status: 500, json: {} }) : r.fulfill({ json: { ok: true } }); });
  await page.goto("/");
  const start = page.getByRole("button", { name: /محل جديد|أنشئ|ابدأ/ }).first();
  await start.click();
  await page.getByRole("textbox").first().fill("بقالة النور");
  await page.getByRole("button", { name: /إنشاء|أنشئ|ابدأ/ }).last().click();
  await expect(page.getByText("جاهز. ابدأ بأول عملية بيع.")).toBeVisible();
  await expect.poll(() => sent).toEqual([{ action: "new_shop", org_id: ORG }]);
  // Asked again when the app opens, and no more once it got through.
  await page.unroute("https://mock.supabase.co/rest/v1/memberships*");
  await page.goto("/");
  await expect.poll(() => sent.length).toBe(2);
  await expect.poll(() => page.evaluate(() => localStorage.getItem("sama-new-shop"))).toBeNull();
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.waitForTimeout(800);
  expect(sent.length).toBe(2);
});
