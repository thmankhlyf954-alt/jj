import { expect, test } from "@playwright/test";
import { fakeScanner, mockBackend, ORG } from "./mock";

test("the app opens on the shop's dashboard", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await expect(page.locator("h1", { hasText: "بقالة سما" })).toBeVisible();
  await expect(page.locator(".p-fab")).toBeVisible();
});

test("scan & sell: half-screen sheet with price and stock, one tap records the sale", async ({ page }) => {
  const calls = await mockBackend(page);
  await fakeScanner(page, "6281001");
  await page.goto("/");
  await page.locator(".p-fab").click();
  const sheet = page.getByRole("dialog", { name: "مياه معدنية 500 مل" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText("في المخزون")).toBeVisible();
  await sheet.getByRole("button", { name: "زيادة" }).click();
  await sheet.getByRole("button", { name: /^بيع/ }).click();
  await expect(sheet.getByText("تم البيع")).toBeVisible();
  const trade = calls.find((c) => c.fn === "record_shop_trade");
  expect(trade?.args.p_kind).toBe("sales");
  expect(trade?.args.p_lines).toEqual([{ product_id: "p1", qty_milli: "2000", unit_minor: "75" }]);
  expect(trade?.args.p_paid_minor).toBe("150");
});

test("offline: the sale is kept on the phone and sent when the internet returns", async ({ page, context }) => {
  const calls = await mockBackend(page);
  await fakeScanner(page, "6281001");
  await page.goto("/");
  await expect(page.locator("h1", { hasText: "بقالة سما" })).toBeVisible();
  await page.locator(".p-fab").click();
  const sheet = page.getByRole("dialog", { name: "مياه معدنية 500 مل" });
  await expect(sheet.getByRole("button", { name: /^بيع/ })).toBeEnabled();
  await context.setOffline(true);
  await sheet.getByRole("button", { name: /^بيع/ }).click();
  await expect(sheet.getByText("حُفظ البيع على الجهاز")).toBeVisible();
  expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(0);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length, { timeout: 15_000 }).toBe(1);
});

test("inventory and purchases are one section; a carton purchase is sent as exact piece lines", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await expect(page.getByRole("dialog").getByText("المشتريات", { exact: true })).toHaveCount(0);
  await page.getByRole("dialog").getByText("المخزون والمشتريات").click();
  await page.getByRole("tab", { name: "شراء بضاعة" }).click();
  await page.getByText("مياه معدنية 500 مل").first().click();
  await page.getByText("متابعة الشراء").click();
  const price = page.getByPlaceholder("سعر الشراء");
  await price.fill("10");
  await page.getByRole("button", { name: "إتمام الشراء" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  const trade = calls.find((c) => c.fn === "record_shop_trade")!;
  // 1 carton of 24 at 10.00: 1000 / 24 = 41 r 16 -> 8 pieces at 41 + 16 at 42 = 1000 exactly.
  expect(trade.args.p_lines).toEqual([
    { product_id: "p1", qty_milli: "8000", unit_minor: "41" },
    { product_id: "p1", qty_milli: "16000", unit_minor: "42" },
  ]);
  expect(trade.args.p_paid_minor).toBe("1000");
});

test("Back closes the open sheet, then returns to the dashboard instead of leaving the app", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await expect(page.locator("h1", { hasText: "بقالة سما" })).toBeVisible();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون والمشتريات").click();
  await expect(page.getByRole("tab", { name: "شراء بضاعة" })).toBeVisible();
  await page.getByText("مياه معدنية 500 مل").first().click(); // opens the item sheet
  await expect(page.getByRole("dialog", { name: "تعديل صنف" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("dialog", { name: "تعديل صنف" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "شراء بضاعة" })).toBeVisible(); // still in the section
  await page.goBack();
  await expect(page.locator("h1", { hasText: "بقالة سما" })).toBeVisible(); // dashboard, app still open
  expect(page.url()).toContain("127.0.0.1");
});

test("errors and confirmations show at the top, on screen, above any sheet", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون والمشتريات").click();
  await page.getByRole("button", { name: "صنف جديد" }).click();
  await page.getByPlaceholder("اسم الصنف").fill("شاي");
  await page.getByRole("textbox", { name: /الكمية الموجودة/ }).fill("5").catch(async () => {
    await page.getByText("الكمية الموجودة الآن").locator("..").locator("input").fill("5");
  });
  await page.getByRole("button", { name: "حفظ" }).click(); // no cost price -> refused
  const alert = page.locator(".sama-toast");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("لم تتم العملية");
  const box = await alert.boundingBox();
  expect(box && box.y >= 0 && box.y < 120).toBeTruthy();
  // Readable in any theme: white text on a solid dark red.
  await expect(alert).toHaveCSS("background-color", "rgb(185, 28, 28)");
  await expect(alert).toHaveCSS("color", "rgb(255, 255, 255)");
});

test("notifications stay readable in dark mode", async ({ page }) => {
  await mockBackend(page);
  await page.addInitScript(() => localStorage.setItem("sama-appearance", "dark"));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون والمشتريات").click();
  await page.getByRole("button", { name: "صنف جديد" }).click();
  await page.getByPlaceholder("اسم الصنف").fill("شاي");
  await page.getByRole("button", { name: "حفظ" }).click();
  const message = page.locator(".sama-toast span.text-white").last();
  await expect(message).toBeVisible();
  await expect(message).toHaveCSS("color", "rgb(255, 255, 255)");
});

test("the journal, warehouses and company screens are gone; «سجل العمليات» takes their place", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  const more = page.getByRole("dialog");
  await expect(more.getByText("القيود ودليل الحسابات")).toHaveCount(0);
  await more.getByText("سجل العمليات").click();
  await expect(page.locator("main h1", { hasText: "سجل العمليات" })).toBeVisible();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون والمشتريات").click();
  await expect(page.getByRole("tab", { name: "شراء بضاعة" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "المستودعات والتحويل" })).toHaveCount(0);
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الإعدادات", { exact: true }).click();
  await expect(page.getByText("إصلاح التطبيق").first()).toBeVisible();
  await expect(page.getByText("الشركة والعملات والإقفال")).toHaveCount(0);
});

test("invoice history: outgoing and incoming only; a tap opens the receipt that can be sent as a picture", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByRole("tab", { name: "سجل الفواتير" }).click();
  const sale = page.getByRole("button", { name: "فتح الفاتورة S2026-000007" });
  await expect(sale).toBeVisible();
  await expect(sale).toContainText("أبو محمد");
  await expect(sale).toContainText("الباقي");
  await expect(page.getByRole("button", { name: "فتح الفاتورة P2026-000003" })).toHaveCount(0);
  await page.getByRole("button", { name: "الداخلة (المشتريات)" }).click();
  await expect(page.getByRole("button", { name: "فتح الفاتورة P2026-000003" })).toContainText("مدفوعة");
  await expect(page.getByRole("button", { name: "فتح الفاتورة S2026-000007" })).toHaveCount(0);
  await page.getByRole("button", { name: "الخارجة (المبيعات)" }).click();
  await page.getByRole("button", { name: "فتح الفاتورة S2026-000007" }).click();
  const receipt = page.getByRole("dialog", { name: "إيصال البيع" });
  await expect(receipt.getByText("صابون غار حلبي")).toBeVisible();
  await expect(receipt.getByText("الباقي دَين")).toBeVisible();
  await expect(receipt.getByRole("button", { name: /إرسال الفاتورة كصورة/ })).toBeVisible();
});

test("today's net profit shows in the blue header for the owner", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await expect(page.locator(".p-welcome").getByText("صافي ربح اليوم")).toBeVisible();
  await expect(page.locator(".p-welcome").getByText("مبيعات اليوم")).toBeVisible();
});

test("two currencies: pay part in dollars and part in pounds; the change and the debt are worked out", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.addInitScript((org) => localStorage.setItem(`sama-fx:${org}`, JSON.stringify({ local: "SYP", rate: "13000" })), ORG);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون والمشتريات").click();
  await page.getByRole("tab", { name: "شراء بضاعة" }).click();
  await page.getByText("مياه معدنية 500 مل").first().click();
  await page.getByText("متابعة الشراء").click();
  await page.getByPlaceholder("سعر الشراء").fill("10");
  // $10.00 total: $5 + 52,000 SYP (= $4) is $1 short; adding 26,000 SYP more leaves $1 change.
  await page.getByLabel("دفعت للمورد (USD)").fill("5");
  await page.getByLabel("دفعت للمورد (SYP)").fill("52000");
  await expect(page.getByText(/ناقص/)).toBeVisible();
  await page.getByLabel("دفعت للمورد (SYP)").fill("78000");
  await expect(page.getByText(/الباقي لك/)).toBeVisible();
  // On credit, 13,000 SYP paid now is recorded as exactly $1.00.
  await page.getByRole("button", { name: "دَين" }).click();
  await page.getByLabel("المورد").selectOption("s1");
  await page.getByLabel("دفعت له الآن (اختياري) (SYP)").fill("13000");
  await expect(page.getByText(/يبقى ديناً/)).toBeVisible();
  await page.getByRole("button", { name: "إتمام الشراء" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(calls.find((c) => c.fn === "record_shop_trade")!.args.p_paid_minor).toBe("100");
});

test("repair the app: checks every part, fixes a damaged saved copy, keeps offline sales", async ({ page }) => {
  await mockBackend(page);
  await page.addInitScript((org) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem(`sama-cache:customers:${org}:EUR`, "{damaged");
  }, ORG);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الإعدادات", { exact: true }).click();
  await page.getByText("إصلاح التطبيق").first().click();
  await page.getByRole("button", { name: "ابدأ الفحص والإصلاح" }).click();
  await expect(page.getByText(/^سليم \d+ · أُصلح/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/نسخة تالفة/)).toBeVisible();
  expect(await page.evaluate((org) => localStorage.getItem(`sama-cache:customers:${org}:EUR`), ORG)).toBeNull();
});

test("subscription plans: $3 monthly, $10 for 6 months, $17 yearly; subscribe opens WhatsApp with the plan", async ({ page }) => {
  await mockBackend(page);
  await page.addInitScript(() => { (window as unknown as { __opened: string[] }).__opened = []; window.open = ((u: string) => { (window as unknown as { __opened: string[] }).__opened.push(String(u)); return null; }) as typeof window.open; });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الإعدادات", { exact: true }).click();
  await page.getByText("الاشتراك والباقات").first().click();
  await expect(page.getByText("$17", { exact: true })).toBeVisible();
  await expect(page.getByText("$10", { exact: true })).toBeVisible();
  await expect(page.getByText("$3", { exact: true })).toBeVisible();
  await expect(page.getByText("وفّر 53%")).toBeVisible();
  await expect(page.getByText("وفّر 44%")).toBeVisible();
  // The yearly plan is preselected as the best value; pick 6 months and subscribe.
  await page.getByRole("button", { name: /6 أشهر/ }).click();
  await page.getByRole("button", { name: /اشترك في 6 أشهر/ }).click();
  const opened = await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened);
  expect(opened.join(" ")).toContain("wa.me/963944000000");
  expect(decodeURIComponent(opened.join(" "))).toContain("6 أشهر ($10)");
});
