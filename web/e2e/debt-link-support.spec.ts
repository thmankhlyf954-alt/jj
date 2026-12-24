import { expect, test, type Page } from "@playwright/test";
import { mockBackend, ORG } from "./mock";

const T = "0123456789abcdef0123456789abcdef";
const PAGE = {
  shop: "بقالة سما", name: "أبو محمد", at: "2026-12-22T11:00:00Z", more: false,
  accounts: [{ currency: "SYP", decimals: 2, total: "4860000", paid: "1500000", left: "3360000", opening: "500000", returned: "15000", by_rate: false }],
  invoices: [
    { number: "S2026-000041", date: "2026-12-18", currency: "SYP", total: "3075000", paid: "500000", returned: "15000", items: [
      { name: "صابون غار حلبي", qty: "10000", price: "15000", discount_bp: 0, tax_bp: 0, returned: "1000" },
      { name: "زيت زيتون بلدي عبوة كبيرة باسم طويل حتى يلتف على سطرين", qty: "2500", price: "1170000", discount_bp: 0, tax_bp: 0, returned: "0" }] },
    { number: "S2026-000033", date: "2026-12-10", currency: "SYP", total: "1300000", paid: "0", returned: "0", items: [{ name: "سكر 50 كغ", qty: "2000", price: "650000", discount_bp: 0, tax_bp: 0, returned: "0" }] }],
  payments: [{ date: "2026-12-20", currency: "SYP", amount: "1000000", cancelled: false }, { date: "2026-12-18", currency: "SYP", amount: "500000", cancelled: false }, { date: "2026-12-15", currency: "SYP", amount: "200000", cancelled: true }],
};
const rpc = (page: Page, fn: string, json: unknown) => page.route(`https://mock.supabase.co/rest/v1/rpc/${fn}`, (r) => r.fulfill({ json: typeof json === "function" ? json(r.request().postDataJSON()) : json }));
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
const openEntry = async (page: Page, name: string) => {
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText(name, { exact: true }).click();
};

for (const theme of ["light", "dark"]) {
  test(`a customer opens the link without an account and checks the debt (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.addInitScript((t) => localStorage.setItem("sama-appearance", t), theme);
    let asked: unknown;
    await rpc(page, "debt_page", (b: unknown) => { asked = b; return PAGE; });
    await page.goto(`/debt/#${T}`);
    await expect(page.locator("[data-left]")).toContainText("33,600.00");
    await expect(page.getByRole("banner").first().getByRole("img", { name: "Sama Business" })).toContainText("Business"); // the app's own logo and name
    await expect(page.locator("[data-total]")).toHaveText("48,600.00");
    await expect(page.locator("[data-paid]")).toHaveText("15,000.00");
    const inv = page.locator('[data-invoice="S2026-000041"]');
    await expect(inv).toContainText("سعر القطعة");
    await expect(inv).toContainText("11,700.00"); // the price of one piece
    await expect(page.getByText("29,250.00")).toHaveCount(0); // not the line's total
    await expect(page.getByText("أُلغيت")).toHaveCount(1);
    expect(asked).toEqual({ p_token: T });
    const own = page.getByRole("link", { name: /عندك محل؟/ });
    expect(new URL(await own.evaluate((l: HTMLAnchorElement) => l.href)).hash).toBe(""); // the customer's own link is not passed on
    await expect(own).toHaveAttribute("href", /^https?:\/\/[^/]+(\/jj)?\/$/);
    await fits(page);
    await page.screenshot({ path: `test-results/debt-${theme}.png`, fullPage: true });
  });
}

test("a stopped or broken link says so, and a lost connection is not shown as a clear account", async ({ page }) => {
  await rpc(page, "debt_page", null);
  await page.goto(`/debt/#${T}`);
  await expect(page.getByText("الرابط لا يعمل")).toBeVisible();
  await page.unroute("https://mock.supabase.co/rest/v1/rpc/debt_page");
  await page.route("https://mock.supabase.co/rest/v1/rpc/debt_page", (r) => r.abort("internetdisconnected"));
  await page.reload();
  await expect(page.getByText("تعذر تحميل الديون")).toBeVisible();
  await page.goto("/debt/");
  await expect(page.getByText("الرابط لا يعمل")).toBeVisible();
});

test("the shop makes the link from the statement: a barcode that reads as the link, then stops it", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockBackend(page);
  const actions: string[] = [];
  await rpc(page, "contact_debt_link", (b: { p_action: string }) => { actions.push(b.p_action); return { token: b.p_action === "stop" ? null : T }; });
  await page.route("https://mock.supabase.co/rest/v1/v_contact_balances*", (r) => r.fulfill({ json: [{ contact_id: "c1", name: "أبو محمد", phone: "0944000000", side: "receivable", account_side: "receivable", currency: "SYP", balance_minor: "50000", kind: "customer", org_id: ORG }] }));
  await page.goto("/");
  await openEntry(page, "العملاء والديون");
  await page.getByRole("button", { name: /أبو محمد/ }).click();
  await page.getByRole("button", { name: "كشف الحساب والفواتير" }).click();
  await page.getByRole("button", { name: "رابط الديون والباركود للزبون" }).click();
  const sheet = page.getByRole("dialog", { name: /رابط ديون/ });
  await expect(sheet.getByRole("img", { name: "باركود صفحة الديون" })).toBeVisible();
  await fits(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/debt-sheet.png" });
  await sheet.getByRole("button", { name: "إيقاف الرابط" }).click();
  await sheet.getByRole("button", { name: "نعم" }).click();
  await expect(sheet.getByText("رابط هذا الزبون متوقف")).toBeVisible();
  expect(actions.filter((a) => a !== "open")).toEqual(["stop"]);
});

test("the home shortcut lists who owes; one tap on a name shows the link and barcode", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockBackend(page);
  await rpc(page, "contact_debt_link", { token: T });
  await page.route("https://mock.supabase.co/rest/v1/v_contact_balances*", (r) => r.fulfill({ json: [
    { contact_id: "c1", name: "أبو محمد", phone: "0944000000", account_side: "receivable", currency: "SYP", balance_minor: "50000" },
    { contact_id: "c2", name: "جابر", phone: null, account_side: "receivable", currency: "SYP", balance_minor: "80000" },
    { contact_id: "s1", name: "مستودع الشام", phone: null, account_side: "payable", currency: "SYP", balance_minor: "90000" }] }));
  await page.goto("/");
  await page.getByRole("region", { name: "اختصاراتك الذكية" }).getByRole("button", { name: /رابط ديون الزبون/ }).click();
  const list = page.getByRole("dialog", { name: "رابط ديون زبون" });
  await expect(list.getByRole("listitem")).toHaveCount(2); // no supplier
  await fits(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/debt-picker.png" });
  await list.getByPlaceholder("ابحث بالاسم أو الهاتف").fill("جابر");
  await list.getByRole("button", { name: /جابر/ }).click();
  await expect(page.getByRole("dialog", { name: "رابط ديون جابر" }).getByRole("img", { name: "باركود صفحة الديون" })).toBeVisible();
});

test("support: a user writes, a lost reply is retried as the same message, and an answer shows on the bell", async ({ page }) => {
  await mockBackend(page);
  let mine = 1;
  const stored: Array<{ id: string; from_support: boolean; body: string; at: string }> = [{ id: "1", from_support: true, body: "تم إصلاح الخطأ", at: "2026-12-22T09:00:00Z" }];
  await rpc(page, "support_unread", () => ({ mine, inbox: 0 }));
  await rpc(page, "support_thread", () => { mine = 0; return stored; });
  let alerts = 0;
  await page.route("https://mock.supabase.co/functions/v1/support-notify", (r) => { if (r.request().method() === "POST") alerts++; return r.fulfill({ json: { ok: true }, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } }); });
  const keys: string[] = [];
  await page.route("https://mock.supabase.co/rest/v1/rpc/support_send", (r) => {
    const b = r.request().postDataJSON() as { p_key: string; p_body: string };
    keys.push(b.p_key);
    if (keys.length === 1) return r.abort("connectionreset");
    stored.push({ id: "2", from_support: false, body: b.p_body, at: new Date().toISOString() });
    return r.fulfill({ json: 2 });
  });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "الإشعارات" }).click();
  await page.getByText("وصلك رد من الدعم الفني").click();
  await expect(page.getByText("تم إصلاح الخطأ")).toBeVisible();
  await page.getByLabel("رسالتك للدعم").fill("لا تفتح شاشة المخزون");
  await page.getByRole("button", { name: "إرسال" }).click();
  await expect(page.getByText(/لم تُرسل الرسالة/)).toBeVisible();
  await page.getByRole("button", { name: "إرسال" }).click();
  await expect(page.getByLabel("رسالتك للدعم")).toHaveValue("");
  await expect(page.getByText("لا تفتح شاشة المخزون")).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  await expect.poll(() => alerts).toBe(1);
  await page.screenshot({ path: "test-results/support-user.png" });
});

test("support: the platform owner reads, answers, and turns on phone alerts", async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await mockBackend(page);
  await rpc(page, "is_platform_owner", true);
  await rpc(page, "support_unread", { mine: 0, inbox: 1 });
  await rpc(page, "support_inbox", [{ id: "aaaaaaaa-0000-0000-0000-000000000001", shop: "محل الشام", email: "sham@example.com", role: "owner", last_at: "2026-12-22T09:00:00Z", text: "الباركود لا يعمل", from_support: false, unread: 2 }, { id: "aaaaaaaa-0000-0000-0000-000000000002", shop: "سوبرماركت النور", email: "noor@example.com", role: "cashier", last_at: "2026-12-21T09:00:00Z", text: "أريد إضافة صنف بالوزن", from_support: true, unread: 0 }]);
  const stored = [{ id: "5", from_support: false, body: "الباركود لا يعمل", at: "2026-12-22T09:00:00Z", build: "1.0.97" }];
  await rpc(page, "support_thread", () => stored);
  await rpc(page, "support_alert_state", 0);
  await rpc(page, "support_alert_code", T);
  await rpc(page, "support_reply", (b: { p_body: string }) => { stored.push({ id: "6", from_support: true, body: b.p_body, at: new Date().toISOString(), build: "" }); return 6; });
  await page.goto("/");
  await openEntry(page, "الدعم");
  await expect(page.getByRole("button", { name: "تفعيل إشعارات الهاتف" })).toBeVisible();
  await fits(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: "test-results/support-inbox.png" });
  const [tab] = await Promise.all([context.waitForEvent("page"), page.getByRole("button", { name: "تفعيل إشعارات الهاتف" }).click()]);
  await tab.waitForURL(/\/alerts\/#/);
  await expect(tab.getByRole("button", { name: "تفعيل الإشعارات" })).toBeVisible();
  await tab.screenshot({ path: "test-results/alerts.png" });
  await tab.close();
  await page.getByText("محل الشام").click();
  await page.getByLabel("ردك").fill("حدّث التطبيق ثم أعد المحاولة");
  await page.getByRole("button", { name: "إرسال" }).click();
  await expect(page.getByText("حدّث التطبيق ثم أعد المحاولة")).toBeVisible();
  await page.screenshot({ path: "test-results/support-owner.png" });
});

for (const theme of ["light", "dark"]) {
  test(`the Instagram and Facebook links show at sign-in and in «Contact us» (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await mockBackend(page);
    await rpc(page, "support_thread", []);
    await page.addInitScript((t) => localStorage.setItem("sama-appearance", t), theme);
    const check = async () => {
      const nav = page.getByRole("navigation", { name: "صفحاتنا" });
      await expect(nav.getByRole("link", { name: "إنستغرام" })).toHaveAttribute("href", "https://www.instagram.com/llmhasbt566/");
      await expect(nav.getByRole("link", { name: "فيسبوك" })).toHaveAttribute("href", "https://www.facebook.com/122104669593586989");
      await fits(page);
    };
    await page.goto("/");
    await openEntry(page, "الدعم");
    await check();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `test-results/social-help-${theme}.png` });
    await page.addInitScript(() => localStorage.setItem("sb-mock-auth-token", "null"));
    await page.goto("/");
    await expect(page.getByRole("button", { name: "الدخول بحساب جوجل" })).toBeVisible();
    await expect(page.getByRole("link", { name: "نزّل تطبيق أندرويد" })).toHaveAttribute("href", "https://github.com/thmankhlyf954-alt/jj/releases/latest/download/sama.apk");
    await check();
    await page.getByRole("navigation", { name: "صفحاتنا" }).scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `test-results/social-login-${theme}.png` });
  });
}

test("the download is not offered on an iPhone, where the file cannot be installed", async ({ browser }) => {
  const ctx = await browser.newContext({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1", viewport: { width: 390, height: 800 } });
  const page = await ctx.newPage();
  await mockBackend(page);
  await page.addInitScript(() => localStorage.setItem("sb-mock-auth-token", "null"));
  await page.goto("/");
  await expect(page.getByRole("link", { name: "إنستغرام" })).toBeVisible();
  await expect(page.getByRole("link", { name: "نزّل تطبيق أندرويد" })).toHaveCount(0);
  await ctx.close();
});
