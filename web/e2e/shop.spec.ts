import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { fakeScanner, mockBackend, ORG } from "./mock";

/** The server refuses every trade (to see how a refusal is shown). */
async function refuseTrades(page: Page) {
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_shop_trade", (r) => r.fulfill({ status: 400, json: { message: "cashbox balance cannot become negative", code: "P0001" } }));
}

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

test("offline: an expense is kept on the phone and sent when the internet returns", async ({ page, context }) => {
  const calls = await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المصروفات").click();
  await page.locator("#exp-amount").fill("5");
  await context.setOffline(true);
  await page.getByRole("button", { name: "تسجيل المصروف" }).click();
  // The saved cash (0 in this shop) does not cover it: warned once, a second press keeps it.
  await expect(page.getByText(/اضغط الزر مرة ثانية للحفظ رغم ذلك/)).toBeVisible();
  await page.getByRole("button", { name: "تسجيل المصروف" }).click();
  await expect(page.getByText("حُفظ المصروف على الجهاز")).toBeVisible();
  await expect(page.getByText("1 عملية بانتظار الإرسال")).toBeVisible();
  expect(calls.filter((c) => c.fn === "post_smart_expense")).toHaveLength(0);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => calls.filter((c) => c.fn === "post_smart_expense").length, { timeout: 15_000 }).toBe(1);
  const sent = calls.find((c) => c.fn === "post_smart_expense")!;
  expect(sent.args.p_amount_minor).toBe("500");
  expect(String(sent.args.p_key)).toMatch(/^offline-exp-/);
  await expect(page.getByText("1 عملية بانتظار الإرسال")).toHaveCount(0);
});

test("offline: a debt payment uses the saved debts and is sent when the internet returns", async ({ page, context }) => {
  const calls = await mockBackend(page);
  // Mocked routes answer even when the browser is offline, so they fail on purpose while offline.
  let offline = false;
  let paid = false;
  await page.route("https://mock.supabase.co/rest/v1/v_contact_balances*", (r) => (offline ? r.abort("internetdisconnected") : r.fulfill({ json: paid ? [] : [
    { contact_id: "c1", name: "أبو خالد", phone: null, account_side: "receivable", currency: "SYP", balance_minor: "1250" },
  ] })));
  await page.route("https://mock.supabase.co/rest/v1/rpc/post_contact_payment", async (r) => {
    if (offline) return r.abort("internetdisconnected");
    calls.push({ fn: "post_contact_payment", args: JSON.parse(r.request().postData() || "{}") });
    paid = true;
    return r.fulfill({ json: "pay-1" });
  });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("العملاء والديون").click();
  const row = page.getByRole("button", { name: /أبو خالد/ });
  await expect(row).toBeVisible();
  await context.setOffline(true); offline = true;
  await row.click();
  await page.getByRole("button", { name: "قبضت" }).click();
  await expect(page.getByText("حُفظت الدفعة على الجهاز")).toBeVisible();
  // Fully paid on this device: it leaves the list until the server says otherwise.
  await expect(page.getByRole("button", { name: /أبو خالد/ })).toHaveCount(0);
  expect(calls.filter((c) => c.fn === "post_contact_payment")).toHaveLength(0);
  await context.setOffline(false); offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => calls.filter((c) => c.fn === "post_contact_payment").length, { timeout: 15_000 }).toBe(1);
  const sent = calls.find((c) => c.fn === "post_contact_payment")!;
  expect(sent.args).toMatchObject({ p_contact: "c1", p_side: "receivable", p_amount_minor: "1250" });
  expect(String(sent.args.p_key)).toMatch(/^offline-pay-/);
});

test("buying goods by hand: no camera needed, a new item is typed with its quantity and price", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/upsert_quick_product", async (r) => {
    calls.push({ fn: "upsert_quick_product", args: JSON.parse(r.request().postData() || "{}") });
    return r.fulfill({ json: { id: "p-new" } });
  });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "فاتورة مورد" }).click();
  // An empty line to fill in by hand.
  await page.getByRole("button", { name: "إضافة يدوية بدون كاميرا" }).click();
  await page.getByPlaceholder("اسم الصنف", { exact: true }).fill("سكر 1 كغ");
  await page.getByRole("textbox", { name: "العدد" }).fill("4");
  await page.getByPlaceholder("سعر الشراء").fill("2.50");
  // Typing a name and pressing Enter adds it too.
  const search = page.getByPlaceholder("اسم الصنف الذي اشتريته");
  await search.fill("رز 5 كغ");
  await search.press("Enter");
  await expect(page.locator('input[value="رز 5 كغ"]')).toHaveCount(1);
  await expect(search).toHaveValue("");
  await page.getByPlaceholder("سعر الشراء").nth(1).fill("7");
  await page.getByRole("button", { name: "شراء", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(calls.filter((c) => c.fn === "upsert_quick_product").map((c) => c.args.p_name)).toEqual(["سكر 1 كغ", "رز 5 كغ"]);
  const trade = calls.find((c) => c.fn === "record_shop_trade")!;
  expect(trade.args.p_kind).toBe("purchase");
  expect(trade.args.p_lines).toEqual([
    { product_id: "p-new", qty_milli: "4000", unit_minor: "250" },
    { product_id: "p-new", qty_milli: "1000", unit_minor: "700" },
  ]);
});

test("by hand, safely: a typed saved name is that item, Enter never invents items in sales, a nameless line is refused", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/upsert_quick_product", async (r) => {
    calls.push({ fn: "upsert_quick_product", args: JSON.parse(r.request().postData() || "{}") });
    return r.fulfill({ json: { id: "p-new" } });
  });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "فاتورة مورد" }).click();
  // A blank manual line given the exact name of a saved item buys that item (no new item, price kept).
  await page.getByRole("button", { name: "إضافة يدوية بدون كاميرا" }).click();
  await page.getByPlaceholder("اسم الصنف", { exact: true }).fill("صابون غار حلبي");
  await page.getByPlaceholder("سعر الشراء").fill("0.80");
  // A second line with a quantity but no name: refused, never silently dropped.
  await page.getByRole("button", { name: "إضافة يدوية بدون كاميرا" }).click();
  await page.getByPlaceholder("سعر الشراء").nth(1).fill("2");
  await page.getByRole("button", { name: "شراء", exact: true }).click();
  await expect(page.getByText("اكتب اسم كل صنف جديد")).toBeVisible();
  expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(0);
  await page.getByRole("button", { name: /^حذف/ }).nth(1).click();
  await page.getByRole("button", { name: "شراء", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(calls.filter((c) => c.fn === "upsert_quick_product")).toHaveLength(0);
  expect(calls.find((c) => c.fn === "record_shop_trade")!.args.p_lines).toEqual([{ product_id: "p2", qty_milli: "1000", unit_minor: "80" }]);
});

test("selling: Enter on a partial search adds nothing; on an exact name it adds that item", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  const search = page.getByPlaceholder("ابحث عن صنف أو اكتب اسماً جديداً");
  await search.fill("صابون");
  await search.press("Enter");
  await expect(page.getByRole("region", { name: "فاتورة البيع" })).toHaveCount(0);
  await search.fill("صابون غار حلبي");
  await search.press("Enter");
  await expect(page.getByRole("region", { name: "فاتورة البيع" }).getByText("صابون غار حلبي")).toBeVisible();
});

test("a new cash box starts at zero; cash counted in it is the owner's money, not profit", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_cash_shift", (r) => r.fulfill({ json: {
    cashbox_id: "cb1", cashbox_name: "صندوق الفرع 2 USD", currency: "SYP", since: null, opening_minor: "0", expected_minor: "0",
    groups: {}, sales_count: 0, last_count: null } }));
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_cash_count", async (r) => {
    calls.push({ fn: "record_cash_count", args: JSON.parse(r.request().postData() || "{}") });
    return r.fulfill({ json: { count_id: "cc1", expected_minor: "0", counted_minor: "12000", difference_minor: "12000", owner: true, replayed: false } });
  });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الصندوق", { exact: true }).click();
  await page.getByRole("button", { name: "عدّ الصندوق" }).click();
  await expect(page.getByRole("textbox", { name: /رصيد البداية/ })).toHaveCount(0);
  await page.getByRole("textbox", { name: "المبلغ المعدود" }).fill("120");
  await expect(page.getByRole("button", { name: "من مالي" })).toHaveAttribute("aria-pressed", "true"); // the default for a new box
  await page.getByRole("button", { name: "إغلاق الصندوق" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_cash_count").length).toBe(1);
  expect(calls.find((c) => c.fn === "record_cash_count")!.args).toMatchObject({ p_counted_minor: "12000", p_owner: true });
  await expect(page.getByText(/من مالك الخاص، وليس ربحاً/).first()).toBeVisible();
});

test("the four boxes on the home screen add up, with their dollar value, and open their screens", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sama-fx:11111111-1111-1111-1111-111111111111", JSON.stringify({ local: "SYP", rate: "153" })));
  await mockBackend(page);
  await page.goto("/");
  const card = page.getByTestId("shop-boxes");
  await expect(card.locator("[data-box=cash]")).toContainText("150.00");
  await expect(card.locator("[data-box=cash]")).toContainText("0.98"); // its dollar value at 153
  await expect(card.locator("[data-box=stock]")).toContainText("3,200.00");
  await expect(card.locator("[data-box=stock]")).toContainText("20.92"); // ≈ in dollars at 153
  await expect(card.locator("[data-box=collected]")).toContainText("610.00");
  await expect(card.locator("[data-box=collected]")).toContainText("95%");
  await expect(card.locator("[data-box=pending]")).toContainText("30.00");
  await expect(card.locator("[data-box=general]")).toContainText("3,305.00");
  await expect(card.getByText("عليك للموردين")).toHaveCount(0);
  await card.locator("[data-box=general]").click(); // opens what it is made of
  await expect(card.getByText("عليك للموردين")).toBeVisible();
  // The boxes come first on the home screen, then the quick shortcuts.
  const boxesTop = (await card.boundingBox())!.y;
  const shortcutsTop = (await page.getByRole("region", { name: "اختصاراتك الذكية" }).boundingBox())!.y;
  expect(boxesTop).toBeLessThan(shortcutsTop);
  await card.locator("[data-box=stock]").click();
  await expect(page.getByRole("button", { name: "صنف جديد" })).toBeVisible();
});

test("figures that do not add up are never shown as boxes", async ({ page }) => {
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_shop_boxes", (r) => r.fulfill({ json: { currency: "SYP", cash_minor: "1", other_cash: [], stock_minor: "0",
    receivable_minor: "0", payable_minor: "0", profit_minor: "5", collected_profit_minor: "1", pending_profit_minor: "1", expenses_minor: "0", worth_minor: "1", other_minor: "0" } }));
  await page.goto("/");
  const card = page.getByTestId("shop-boxes");
  await expect(card).toBeVisible();
  await expect(card.getByText(/لا تتطابق، فلم تُعرض/)).toBeVisible();
  await expect(card.locator("[data-box]")).toHaveCount(0);
});

test("receiving with «من مالي»: one owner-funded purchase, the cash box is not used", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "استلام بضاعة: صابون غار حلبي" }).click();
  const sheet = page.getByRole("dialog", { name: /استلام بضاعة/ });
  await sheet.getByRole("textbox").first().fill("10");
  await sheet.getByRole("textbox").nth(1).fill("0.50");
  await sheet.getByRole("button", { name: "من مالي" }).click();
  await expect(sheet.getByText(/لا يُخصم من الصندوق/)).toBeVisible();
  await sheet.getByRole("button", { name: "استلام وتحديث المخزون" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_owner_funded_purchase").length).toBe(1);
  expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(0);
  expect(calls.find((c) => c.fn === "record_owner_funded_purchase")!.args).toMatchObject({
    p_lines: [{ product_id: "p2", qty_milli: "10000", unit_minor: "50" }], p_contact: null,
  });
});

test("the supplier invoice also offers «من مالي», with no cash inputs", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "فاتورة مورد" }).click();
  await page.getByText("صابون غار حلبي").first().click();
  await page.getByPlaceholder("سعر الشراء").fill("0.80");
  await page.getByRole("button", { name: "من مالي" }).click();
  await page.getByRole("button", { name: "شراء", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_owner_funded_purchase").length).toBe(1);
  expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(0);
});

test("inventory and purchases are one section; a carton purchase is sent as exact piece lines", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await expect(page.getByRole("dialog").getByText("المشتريات", { exact: true })).toHaveCount(0);
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "فاتورة مورد" }).click();
  await page.getByText("مياه معدنية 500 مل").first().click();
  const price = page.getByPlaceholder("سعر الشراء");
  await price.fill("10");
  await page.getByRole("button", { name: "شراء", exact: true }).click();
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
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await expect(page.getByRole("button", { name: "فاتورة مورد" })).toBeVisible();
  await page.getByText("مياه معدنية 500 مل").first().click(); // opens the item sheet
  await expect(page.getByRole("dialog", { name: "تعديل صنف" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("dialog", { name: "تعديل صنف" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "فاتورة مورد" })).toBeVisible(); // still in the section
  await page.goBack();
  await expect(page.locator("h1", { hasText: "بقالة سما" })).toBeVisible(); // dashboard, app still open
  expect(page.url()).toContain("127.0.0.1");
});

test("errors and confirmations show at the top, on screen, above any sheet", async ({ page }) => {
  await mockBackend(page);
  await refuseTrades(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "فاتورة مورد" }).click();
  await page.getByText("مياه معدنية 500 مل").first().click();
  await page.getByPlaceholder("سعر الشراء").fill("10");
  await page.getByRole("button", { name: "شراء", exact: true }).click(); // the server refuses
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
  await refuseTrades(page);
  await page.addInitScript(() => localStorage.setItem("sama-appearance", "dark"));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "فاتورة مورد" }).click();
  await page.getByText("مياه معدنية 500 مل").first().click();
  await page.getByPlaceholder("سعر الشراء").fill("10");
  await page.getByRole("button", { name: "شراء", exact: true }).click();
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
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await expect(page.getByRole("button", { name: "فاتورة مورد" })).toBeVisible();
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

test("paying in pounds: what is short, the change, and the debt are worked out with their dollar value", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.addInitScript((org) => localStorage.setItem(`sama-fx:${org}`, JSON.stringify({ local: "SYP", rate: "153" })), ORG);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "فاتورة مورد" }).click();
  await page.getByText("مياه معدنية 500 مل").first().click();
  await page.getByPlaceholder("سعر الشراء").fill("1530");
  const paid = page.getByLabel("دفعت للمورد (لحساب الباقي)");
  await paid.fill("1377");
  await expect(page.getByText(/ناقص/)).toContainText("153.00 SYP (≈ 1.00 $)");
  await paid.fill("2000");
  await expect(page.getByText(/الباقي لك/)).toContainText("470.00 SYP");
  await page.getByRole("button", { name: "دَين" }).click();
  await page.getByLabel("المورد").selectOption("s1");
  await page.getByLabel("دفعت له الآن (اختياري)").fill("530");
  await expect(page.getByText(/يبقى ديناً/)).toContainText("1,000.00 SYP");
  await page.getByRole("button", { name: "شراء", exact: true }).click();
  // Far above this item's saved cost: asked about once, then recorded exactly as typed.
  await page.getByRole("alertdialog").getByRole("button", { name: "الرقم صحيح، احفظ" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(calls.find((c) => c.fn === "record_shop_trade")!.args).toMatchObject({ p_currency: "SYP", p_paid_minor: "53000", p_lines: [{ qty_milli: "24000", unit_minor: "6375" }] }); // a carton of 24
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

test("selling: the invoice shows at once and one tap on «بيع» records the sale", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByText("صابون غار حلبي").first().click();
  const invoice = page.getByRole("region", { name: "فاتورة البيع" });
  await expect(invoice).toBeVisible();
  await expect(invoice.getByText("صابون غار حلبي")).toBeVisible();
  await expect(page.getByText("متابعة البيع")).toHaveCount(0);
  await page.getByRole("button", { name: "بيع", exact: true }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(calls.find((c) => c.fn === "record_shop_trade")!.args.p_lines).toEqual([{ product_id: "p2", qty_milli: "1000", unit_minor: "150" }]);
});

test("inventory is one screen: every item, a new item, and receiving goods from the item's row", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await expect(page.getByRole("tab")).toHaveCount(0); // no tabs in this section
  await expect(page.getByText("مياه معدنية 500 مل")).toBeVisible(); // 77 in stock
  await expect(page.getByText("صابون غار حلبي")).toBeVisible(); // none in stock, still listed
  await expect(page.getByRole("button", { name: "صنف جديد" })).toBeVisible();
  await page.getByRole("button", { name: "استلام بضاعة: صابون غار حلبي" }).click();
  const sheet = page.getByRole("dialog", { name: /استلام بضاعة/ });
  await sheet.getByRole("textbox").first().fill("10");
  await sheet.getByRole("textbox").nth(1).fill("0.50");
  await sheet.getByRole("button", { name: "استلام وتحديث المخزون" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length).toBe(1);
  expect(calls.find((c) => c.fn === "record_shop_trade")!.args).toMatchObject({
    p_kind: "purchase", p_lines: [{ product_id: "p2", qty_milli: "10000", unit_minor: "50" }], p_paid_minor: "500",
  });
});

test("history: the owner cancels an expense in two taps", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_activity_feed", (r) => r.fulfill({ json: [
    { id: "1d3c9599-2e19-484e-abe0-4009e7fb06fd", kind: "expense", ref: null, party: "كهرباء", amount_minor: "1200", paid_minor: null, currency: "SYP", at: "2026-12-07T10:00:00Z", voided: false },
    { id: "2d3c9599-2e19-484e-abe0-4009e7fb06fd", kind: "purchase", ref: "P2026-000003", party: "مستودع الشام", amount_minor: "4200", paid_minor: "4200", currency: "SYP", at: "2026-12-06T10:00:00Z", voided: false },
  ] }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("سجل العمليات").click();
  await expect(page.getByText("كهرباء")).toBeVisible();
  await expect(page.getByRole("button", { name: /^إلغاء/ })).toHaveCount(2);
  await page.getByRole("button", { name: /^إلغاء/ }).first().click();
  await page.getByRole("button", { name: "تأكيد الإلغاء" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "reverse_journal_entry").length).toBe(1);
  expect(calls.find((c) => c.fn === "reverse_journal_entry")!.args.p_entry).toBe("1d3c9599-2e19-484e-abe0-4009e7fb06fd");
});

test("history: a purchase and a payment are cancelled, each by its own server operation", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_activity_feed", (r) => r.fulfill({ json: [
    { id: "2d3c9599-2e19-484e-abe0-4009e7fb06fd", kind: "purchase", ref: "P2026-000003", party: "مستودع الشام", amount_minor: "4200", paid_minor: "4200", currency: "SYP", at: "2026-12-07T10:00:00Z", voided: false, fx_rate: null },
    { id: "3d3c9599-2e19-484e-abe0-4009e7fb06fd", kind: "received", ref: null, party: "أبو سمير", amount_minor: "900", paid_minor: null, currency: "SYP", at: "2026-12-06T10:00:00Z", voided: false, fx_rate: null },
  ] }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("سجل العمليات").click();
  await expect(page.getByText("مستودع الشام")).toBeVisible();
  await page.getByRole("button", { name: /^إلغاء/ }).first().click();
  await page.getByRole("button", { name: "تأكيد الإلغاء" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "cancel_purchase").length).toBe(1);
  expect(calls.find((c) => c.fn === "cancel_purchase")!.args.p_invoice).toBe("2d3c9599-2e19-484e-abe0-4009e7fb06fd");
  await page.getByRole("button", { name: /^إلغاء/ }).last().click();
  await page.getByRole("button", { name: "تأكيد الإلغاء" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "cancel_contact_payment").length).toBe(1);
  expect(calls.find((c) => c.fn === "cancel_contact_payment")!.args.p_transaction).toBe("3d3c9599-2e19-484e-abe0-4009e7fb06fd");
});

test("cash box: today's box and the general box with their dollar value, and past days", async ({ page }) => {
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_cash_book", (r) => r.fulfill({ json: {
    currency: "SYP", decimals: 2, today: "2026-12-07", rate: "15000", rate_date: "2026-12-06",
    days: [
      { day: "2026-12-07", rate: "15000", in_minor: "1400000", out_minor: "300000", in_usd_minor: "100", out_usd_minor: "20", operations: 2, closing_minor: "3800000", closing_usd_minor: "253" },
      { day: "2026-12-06", rate: "13000", in_minor: "2600000", out_minor: "0", in_usd_minor: "200", out_usd_minor: "0", operations: 1, closing_minor: "2700000", closing_usd_minor: "208" },
    ],
  } }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الصندوق", { exact: true }).click();
  await expect(page.getByText("صندوق اليوم")).toBeVisible();
  await expect(page.getByText("الصندوق العام")).toBeVisible();
  await expect(page.getByText("11,000.00")).toBeVisible(); // today's box: 14,000 in − 3,000 out
  await expect(page.getByText("≈ $0.80")).toBeVisible();
  await expect(page.getByText("38,000.00")).toBeVisible();
  await expect(page.getByText("≈ $2.53")).toBeVisible();
  await expect(page.getByText("1$ = 13,000")).toBeVisible(); // yesterday keeps its own rate
  await expect(page.getByRole("button", { name: "اكتب سعر اليوم" })).toBeVisible(); // the saved rate is from yesterday
  await expect(page.getByText(/تحويل/)).toHaveCount(0);
});

test("support: a chat with typing, voice and camera", async ({ page }) => {
  await mockBackend(page);
  await page.route("https://mock.supabase.co/functions/v1/sama-ai-brain", (r) => r.fulfill({ json: { ok: true, model: "m", quota: {}, reply: "اذهب إلى العملاء والديون ثم اضغط كشف الحساب." } }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الدعم", { exact: true }).click();
  await page.getByRole("tab", { name: "المساعد الذكي" }).click(); // «تواصل معنا» comes first
  await expect(page.getByRole("button", { name: "تحدّث" })).toBeVisible();
  await expect(page.getByLabel("تصوير فاتورة")).toBeVisible();
  await page.getByLabel("سؤالك").fill("كيف أرسل كشف حساب؟");
  await page.getByRole("button", { name: "إرسال" }).click();
  await expect(page.getByText("اذهب إلى العملاء والديون")).toBeVisible();
});

test("login: one tap on «الدخول بحساب جوجل» goes to Google; the e-mail form is one link away", async ({ page }) => {
  await mockBackend(page);
  await page.addInitScript(() => localStorage.setItem("sb-mock-auth-token", "null"));
  let authorize = "";
  await page.route("https://mock.supabase.co/auth/v1/authorize**", (r) => { authorize = r.request().url(); return r.fulfill({ body: "google" }); });
  await page.goto("/");
  const googleBtn = page.getByRole("button", { name: "الدخول بحساب جوجل" });
  await expect(googleBtn).toBeVisible();
  // Readable in both modes: dark mode once turned the button navy under its black label.
  for (const mode of ["light", "dark"]) {
    await page.evaluate((m) => { document.documentElement.dataset.theme = m; }, mode);
    await expect(googleBtn).toHaveCSS("background-color", "rgb(255, 255, 255)");
    await expect(googleBtn).toHaveCSS("color", "rgb(31, 31, 31)");
  }
  await expect(page.getByPlaceholder("name@example.com")).toHaveCount(0);
  await page.getByRole("button", { name: "دخول الموظف، أو بالبريد وكلمة المرور" }).click();
  // Staff sign in with the name the owner gave them; it becomes the account's inner address.
  const tried: string[] = [];
  await page.route("https://mock.supabase.co/auth/v1/token**", (r) => { tried.push(String((r.request().postDataJSON() as { email?: string }).email)); return r.fulfill({ status: 400, json: { code: "invalid_credentials", message: "Invalid login credentials" } }); });
  await page.getByLabel("البريد أو اسم دخول الموظف").fill("Ahmad");
  await page.locator("#login-password").fill("k7mw-29pt");
  await page.getByRole("button", { name: "دخول", exact: true }).click();
  await expect.poll(() => tried[0]).toBe("ahmad@staff.sama.invalid");
  await expect(page.getByText("الاسم أو البريد أو كلمة المرور غير صحيحة.")).toBeVisible();
  await googleBtn.click();
  await expect.poll(() => authorize).toContain("provider=google");
});

test("inventory: items grouped under each category, sorted by profit, remembered after reopening", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  // Grouped by default: a heading per category, each with its own items.
  await expect(page.getByRole("region", { name: "مشروبات" }).getByText("مياه معدنية 500 مل")).toBeVisible();
  await expect(page.getByRole("region", { name: "منظفات" }).getByText("صابون غار حلبي")).toBeVisible();
  // One list sorted by profit per unit: soap (1.50 − 0.90) before water (0.75 − 0.45).
  await page.getByRole("button", { name: "حسب القسم" }).click();
  await expect(page.getByRole("region", { name: "مشروبات" })).toHaveCount(0);
  await page.getByRole("group", { name: "ترتيب المخزون" }).getByRole("button", { name: "الربح" }).click();
  const names = page.locator("li span.truncate.font-semibold");
  await expect(names).toHaveText(["صابون غار حلبي", "مياه معدنية 500 مل"]);
  await expect(page.getByText("ربح القطعة").first()).toBeVisible();
  // By quantity: the water (77 on the shelf) comes first.
  await page.getByRole("group", { name: "ترتيب المخزون" }).getByRole("button", { name: "الكمية" }).click();
  await expect(names).toHaveText(["مياه معدنية 500 مل", "صابون غار حلبي"]);
  // The choice stays on this device.
  await page.reload();
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await expect(page.getByRole("group", { name: "ترتيب المخزون" }).getByRole("button", { name: "الكمية" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "حسب القسم" })).toHaveAttribute("aria-pressed", "false");
});

test("boxes: asked in the shop's currency, cards turned by hand, with their dollar value", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sama-fx:11111111-1111-1111-1111-111111111111", JSON.stringify({ local: "SYP", rate: "153" })));
  await page.setViewportSize({ width: 360, height: 800 });
  await mockBackend(page);
  const asked: unknown[] = [];
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_shop_boxes", async (r) => {
    const body = r.request().postDataJSON() as Record<string, unknown>;
    asked.push(body);
    return r.fulfill({ json: { currency: "SYP", cash_minor: "1300000", other_cash: [], stock_minor: "0", receivable_minor: "0", payable_minor: "0",
      profit_minor: "0", collected_profit_minor: "0", pending_profit_minor: "0", expenses_minor: "0", worth_minor: "1300000", other_minor: "0" } });
  });
  await page.goto("/");
  const card = page.getByTestId("shop-boxes");
  await expect(card.locator("[data-box=cash]")).toContainText("13,000.00");
  await expect(card.locator("[data-box=cash]")).toContainText("84.97"); // its dollar value at 153
  expect(asked[0]).toMatchObject({ p_org: "11111111-1111-1111-1111-111111111111", p_currency: "SYP" });
  // Cards of one size turned by hand: one in front, the edge of the next one always showing.
  const sizes = await card.locator("[data-box]").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)}`; }));
  expect(sizes).toHaveLength(5);
  expect(new Set(sizes).size).toBe(1);
  const front = card.getByRole("group", { name: "اختر الصندوق" }).locator("[aria-pressed=true]");
  await expect(front).toHaveText("المحل");
  await expect(card.locator("[data-box=general]")).toBeInViewport({ ratio: 0.05 }); // the next card peeks in
  // A pull of the hand moves the row by one card, and it settles on it.
  const row = card.locator(".p-swipe");
  await row.evaluate((e) => e.scrollBy({ left: -300, behavior: "instant" }));
  await expect(front).toHaveText("العام");
  // Every box is one tap away in the row of names.
  await card.getByRole("button", { name: "ربح الديون" }).click();
  await expect(front).toHaveText("ربح الديون");
  await expect(card.locator("[data-box=pending]")).toBeInViewport({ ratio: 0.95 });
  // The 30-day performance block and the activity mix are not on the home screen any more.
  await expect(page.getByText(/أداء الأعمال|توزيع العمليات/)).toHaveCount(0);
  // The box in front shows its figure; the edge of a neighbour never shows half a figure.
  await expect(card.locator("[data-box=pending] > span").last()).toHaveCSS("opacity", "1");
  await expect(card.locator("[data-box=collected] > span").last()).toHaveCSS("opacity", "0");
  // The daily shortcuts come before the list of sections.
  expect((await page.getByRole("region", { name: "اختصاراتك الذكية" }).boundingBox())!.y).toBeLessThan((await page.getByRole("region", { name: "كل الأقسام" }).boundingBox())!.y);
  // The whole list of sections is on the home screen, with no empty place at its end.
  const tiles = page.getByRole("region", { name: "كل الأقسام" }).getByRole("button");
  await expect(tiles).toHaveCount(10);
  const last = (await tiles.last().boundingBox())!;
  expect(last.x).toBeLessThanOrEqual(9); // reaches the left edge
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test("boxes: a very large amount is shown whole inside its small box, never cut", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sama-fx:11111111-1111-1111-1111-111111111111", JSON.stringify({ local: "SYP", rate: "153" })));
  await page.setViewportSize({ width: 360, height: 800 });
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_shop_boxes", (r) => r.fulfill({ json: { currency: "SYP", cash_minor: "98765432112", other_cash: [{ currency: "USD", minor: "12500000000000" }],
    stock_minor: "1000000000", receivable_minor: "0", payable_minor: "0", profit_minor: "0", collected_profit_minor: "0", pending_profit_minor: "0", expenses_minor: "0",
    worth_minor: "99765432112", other_minor: "0" } }));
  await page.goto("/");
  const card = page.getByTestId("shop-boxes");
  await expect(card.locator("[data-box=cash]")).toContainText("987,654,321.12");
  await expect(card.locator("[data-box=cash-USD]")).toContainText("125,000,000,000.00");
  const cut = await card.locator("[data-box]").evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1).map((e) => e.getAttribute("data-box")));
  expect(cut).toEqual([]);
});

test("inventory alerts: out of stock and stagnant are flagged, counted, and filter the list", async ({ page }) => {
  await mockBackend(page);
  const day = 86_400_000;
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_product_sales_activity*", (r) => r.fulfill({ json: [
    { product_id: "p1", last_sold_at: new Date(Date.now() - 45 * day).toISOString(), last_in_at: new Date(Date.now() - 90 * day).toISOString() },
  ] }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  const alerts = page.getByRole("group", { name: "تنبيهات المخزون" });
  await expect(alerts.getByRole("button", { name: /نفد/ })).toContainText("1");
  await expect(alerts.getByRole("button", { name: /راكد/ })).toContainText("1");
  await expect(alerts.getByRole("button", { name: /بخسارة/ })).toHaveCount(0);
  await expect(page.locator("[data-alerts]").filter({ hasText: "لم يُبع منذ 45 يوماً" })).toHaveCount(1);
  // Only what is out of stock.
  await alerts.getByRole("button", { name: /نفد/ }).click();
  await expect(page.locator("li span.truncate.font-semibold")).toHaveText(["صابون غار حلبي"]);
  await alerts.getByRole("button", { name: /نفد/ }).click();
  await expect(page.locator("li span.truncate.font-semibold")).toHaveCount(2);
});

test("inventory alerts: without the sales history (older server) nothing is called stagnant", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  const alerts = page.getByRole("group", { name: "تنبيهات المخزون" });
  await expect(alerts.getByRole("button", { name: /نفد/ })).toBeVisible();
  await expect(alerts.getByRole("button", { name: /راكد/ })).toHaveCount(0);
});

test("staff: the owner makes an account with a name and a password, sees it once, and can renew the password", async ({ page }) => {
  await mockBackend(page);
  const sent: Array<Record<string, unknown>> = [];
  await page.route("https://mock.supabase.co/rest/v1/rpc/list_members", (r) => r.fulfill({ json: [
    { user_id: "u-owner", email: "owner@test.local", role: "owner", is_me: true },
    ...(sent.length ? [{ user_id: "u-ahmad", email: "ahmad@staff.sama.invalid", role: "cashier", is_me: false }] : []),
  ] }));
  await page.route(/rest\/v1\/staff_accounts/, (r) => r.fulfill({ json: sent.length ? [{ user_id: "u-ahmad", display_name: "أحمد" }] : [] }));
  await page.route("https://mock.supabase.co/functions/v1/staff-accounts", (r) => {
    if (r.request().method() === "OPTIONS") return r.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" } });
    const body = r.request().postDataJSON() as Record<string, unknown>;
    if (body.login === "taken") return r.fulfill({ status: 409, headers: { "access-control-allow-origin": "*" }, json: { error: "staff login is taken" } });
    sent.push(body);
    return r.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { ok: true } });
  });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الموظفون", { exact: true }).click();
  const sheet = page.getByRole("dialog", { name: "الموظفون" });
  await sheet.getByLabel("اسم الموظف").fill("أحمد");
  await sheet.getByLabel("اسم الدخول", { exact: true }).fill("taken");
  await sheet.getByRole("button", { name: "إنشاء الحساب" }).click();
  await expect(page.getByText(/اسم الدخول هذا مستخدم/)).toBeVisible();
  await sheet.getByLabel("اسم الدخول", { exact: true }).fill("Ahmad");
  const password = await sheet.getByLabel("كلمة المرور", { exact: true }).inputValue();
  expect(password).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}$/);
  await sheet.getByRole("button", { name: "إنشاء الحساب" }).click();
  await expect(sheet.getByRole("status")).toContainText(password);
  expect(sent[0]).toMatchObject({ action: "create", login: "ahmad", name: "أحمد", role: "cashier", password });
  await expect(page.getByText("sama.invalid")).toHaveCount(0); // the inner address is never shown
  await sheet.getByRole("button", { name: "تم", exact: true }).click();
  await expect(sheet.getByText(password)).toHaveCount(0);
  await sheet.getByRole("button", { name: "كلمة مرور جديدة لـ أحمد" }).click();
  await sheet.getByRole("button", { name: "أنشئ كلمة مرور جديدة" }).click();
  await expect(sheet.getByRole("status")).toContainText("ahmad");
  expect(sent[1]).toMatchObject({ action: "reset", user_id: "u-ahmad" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test("scan & sell: the same printed code read with a leading zero is the same item", async ({ page }) => {
  await fakeScanner(page, "0012345678905");
  await mockBackend(page);
  await page.route(/rest\/v1\/v_products_safe/, (r) => r.fulfill({ json: [{ id: "p9", org_id: ORG, sku: "012345678905", name: "شاحن سريع", price_minor: "153000", cost_minor: "100000", track_stock: false, currency: "SYP",
    category: null, unit: "unit", min_qty_milli: null, list_currency: null, list_price_minor: null, pack_size: null }] }));
  await page.goto("/");
  await page.locator(".p-fab").click();
  await expect(page.getByRole("dialog", { name: "شاحن سريع" })).toBeVisible();
});

test("a list that cannot be loaded says so and offers another try; it never looks like an empty shop", async ({ page }) => {
  await mockBackend(page);
  let broken = true;
  await page.route(/rest\/v1\/(v_products_safe|v_stock|rpc\/(list_contact_balances|get_contact_balances|list_balances))|v_contact/, (r) => (broken ? r.fulfill({ status: 500, json: { message: "internal error" } }) : r.fallback()));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (/^sama-(cache|copy|read)/.test(k)) localStorage.removeItem(k); });
  const open = async (name: string) => { await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText(name, { exact: true }).first().click(); };
  await open("المخزون");
  await expect(page.getByText("تعذر تحميل البيانات الآن")).toBeVisible();
  await expect(page.getByText(/لا أصناف بعد/)).toHaveCount(0);
  await expect(page.getByText(/الخادم مشغول الآن/).first()).toBeVisible(); // never raw English
  await open("المبيعات والفواتير");
  await expect(page.getByText("تعذر تحميل البيانات الآن")).toBeVisible();
  await expect(page.getByText(/لا أصناف بعد/)).toHaveCount(0);
  broken = false;
  await page.getByRole("button", { name: "أعد المحاولة" }).click();
  await expect(page.getByText("مياه معدنية 500 مل").first()).toBeVisible();
  await expect(page.getByText("تعذر تحميل البيانات الآن")).toHaveCount(0);
});

test("opened without internet after the sign-in token expired: the shop, not the sign-in screen", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem("sama-ctx"))).toBe(true);
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("sb-mock-auth-token")!) as { expires_at: number };
    s.expires_at = Math.floor(Date.now() / 1000) - 3600;
    localStorage.setItem("sb-mock-auth-token", JSON.stringify(s));
  });
  await page.route("https://mock.supabase.co/**", (r) => r.abort("internetdisconnected"));
  for (const online of [false, true]) { // no network at all, then «connected» to a dead one
    await page.addInitScript((on) => Object.defineProperty(navigator, "onLine", { get: () => on, configurable: true }), online);
    await page.reload();
    await page.locator(".p-fab").waitFor({ timeout: 6000 });
    await page.waitForTimeout(12_000);
    await expect(page.locator(".p-fab")).toBeVisible();
  }
  expect(await page.evaluate(() => !!localStorage.getItem("sb-mock-auth-token"))).toBe(true);
});

for (const typed of ["2.", "1,5"]) {
  test(`cart: the item is tapped again while its number reads «${typed}»: no white screen`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await mockBackend(page);
    await page.goto("/");
    await page.locator(".p-fab").waitFor();
    await page.getByRole("button", { name: "المزيد" }).click();
    await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
    const item = page.locator("button.tile", { hasText: "صابون غار حلبي" });
    await item.click();
    await page.getByRole("textbox", { name: "العدد" }).fill(typed);
    await item.dispatchEvent("click");
    await expect(page.getByRole("textbox", { name: "العدد" })).toHaveValue(typed);
    expect(errors).toEqual([]);
  });
}

test("a branches read that fails at start does not spoil the saved shop", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem("sama-ctx"))).toBe(true);
  const before = await page.evaluate(() => (JSON.parse(localStorage.getItem("sama-ctx")!) as { branchId: string }).branchId);
  await page.route("https://mock.supabase.co/rest/v1/branches**", (r) => r.abort("connectionreset"));
  await page.reload();
  await page.locator(".p-fab").waitFor();
  await page.waitForTimeout(12_000);
  expect(await page.evaluate(() => (JSON.parse(localStorage.getItem("sama-ctx")!) as { branchId: string }).branchId)).toBe(before);
  expect(before).toBeTruthy();
});

test("the «new password» link shows the new password screen, not the shop", async ({ page }) => {
  await mockBackend(page);
  const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIyMjIyMjIyMi0yMjIyLTIyMjItMjIyMi0yMjIyMjIyMjIyMjIiLCJleHAiOjQxMDI0NDQ4MDB9.c2ln";
  await page.goto(`/#access_token=${token}&refresh_token=r&expires_in=3600&expires_at=4102444800&token_type=bearer&type=recovery`);
  await expect(page.locator("input[type=password]").first()).toBeVisible();
  await page.waitForTimeout(3000);
  await expect(page.locator(".p-fab")).toHaveCount(0);
});

test("signing out without internet after the token expired shows the sign-in screen at once", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await expect.poll(() => page.evaluate(() => !!localStorage.getItem("sama-ctx"))).toBe(true);
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem("sb-mock-auth-token")!) as { expires_at: number };
    s.expires_at = Math.floor(Date.now() / 1000) - 3600;
    localStorage.setItem("sb-mock-auth-token", JSON.stringify(s));
  });
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false, configurable: true }));
  await page.route("https://mock.supabase.co/**", (r) => r.abort("internetdisconnected"));
  await page.reload();
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByText(/تسجيل الخروج|خروج/).first().click();
  const confirm = page.getByRole("button", { name: /نعم|تأكيد|اخرج/ });
  if (await confirm.count()) await confirm.first().click();
  await expect(page.getByText("الدخول بحساب جوجل")).toBeVisible({ timeout: 3000 });
  await expect.poll(() => page.evaluate(() => localStorage.getItem("sb-mock-auth-token")), { timeout: 40_000 }).toBeNull();
});
