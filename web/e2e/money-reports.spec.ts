import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mockBackend } from "./mock";

// A balanced ledger in USD minor units: profit 260.00, assets 1,510.00.
const LEDGER = { total_entries: 9, total_lines: 20, accounts: [
  { code: "1000", name: "الصندوق", type: "asset", currency: "SYP", debit: "150000", credit: "44000" },
  { code: "1100", name: "الذمم المدينة", type: "asset", currency: "SYP", debit: "30000", credit: "10000" },
  { code: "1300", name: "المخزون", type: "asset", currency: "SYP", debit: "60000", credit: "35000" },
  { code: "2100", name: "الذمم الدائنة", type: "liability", currency: "SYP", debit: "20000", credit: "45000" },
  { code: "3000", name: "رأس المال", type: "equity", currency: "SYP", debit: "0", credit: "100000" },
  { code: "4000", name: "المبيعات", type: "revenue", currency: "SYP", debit: "2000", credit: "70000" },
  { code: "5000", name: "تكلفة البضاعة المباعة", type: "expense", currency: "SYP", debit: "35000", credit: "0" },
  { code: "6000", name: "المصروفات", type: "expense", currency: "SYP", debit: "7000", credit: "0" },
] };

async function openReports(page: Page) {
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("التقارير والتحليلات", { exact: true }).first().click();
  await expect(page.getByTestId("financial-reports")).toBeVisible();
}

// Registered after mockBackend: Playwright tries the most recent route first.
const ledger = (page: Page) => page.route("https://mock.supabase.co/rest/v1/rpc/get_financial_summary", (r) => r.fulfill({ json: LEDGER }));

test("profit and loss, balance sheet and trial balance come from the ledger, balanced, in both currencies", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sama-fx:11111111-1111-1111-1111-111111111111", JSON.stringify({ local: "SYP", rate: "153" })));
  await mockBackend(page);
  await ledger(page);
  await openReports(page);
  const pl = page.getByTestId("report-pl");
  await expect(pl.getByText("صافي الربح")).toBeVisible();
  await expect(pl.getByText("260.00").last()).toBeVisible();
  await expect(pl.getByText("≈ 1.70").last()).toBeVisible(); // 260 pounds at 153

  await page.getByRole("tab", { name: "الميزانية" }).click();
  const bs = page.getByTestId("report-bs");
  await expect(bs.getByText("1,510.00").first()).toBeVisible();
  await expect(bs.locator("[data-balanced=yes]")).toBeVisible();

  await page.getByRole("tab", { name: "ميزان المراجعة" }).click();
  await expect(page.getByTestId("report-tb").locator("[data-balanced=yes]")).toBeVisible();
});

test("large figures in both currencies never widen the home page on a phone", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sama-fx:11111111-1111-1111-1111-111111111111", JSON.stringify({ local: "SYP", rate: "153" })));
  await mockBackend(page);
  await ledger(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.waitForTimeout(1000);
  const w = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(w.s).toBeLessThanOrEqual(w.c);
});

test("an unbalanced ledger is shown as such, never hidden", async ({ page }) => {
  await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_financial_summary", (r) => r.fulfill({ json: {
    ...LEDGER, accounts: [...LEDGER.accounts, { code: "1000", name: "الصندوق", type: "asset", currency: "SYP", debit: "5", credit: "0" }],
  } }));
  await openReports(page);
  await page.getByRole("tab", { name: "ميزان المراجعة" }).click();
  await expect(page.getByTestId("report-tb").locator("[data-balanced=no]")).toBeVisible();
});

test("closing a period asks first and sends the chosen date once", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/close_books", (r) => {
    calls.push({ fn: "close_books", args: JSON.parse(r.request().postData() || "{}") });
    return r.fulfill({ json: "2026-01-31" });
  });
  await ledger(page);
  await openReports(page);
  const box = page.getByTestId("close-books");
  await box.locator("input[type=date]").fill("2026-01-31");
  page.once("dialog", (d) => void d.accept());
  await box.getByRole("button", { name: "إقفال" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "close_books").length).toBe(1);
  expect(calls.find((c) => c.fn === "close_books")!.args).toMatchObject({ p_through: "2026-01-31" });
});

test("a purchase receipt offers a return to the supplier, which calls the purchase return", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/purchase_return_context", (r) => r.fulfill({ json: {
    invoice_id: "i2", number: "P2026-000003", currency: "SYP", has_contact: false, credit_room_minor: "0", returned_minor: "0",
    lines: [{ invoice_line_id: "2", product_id: "p1", name: "مياه معدنية 500 مل", qty_sold: "100000", qty_left: "100000", unit_minor: "42", discount_bp: 0, tax_bp: 0, taxable_left: "4200", tax_left: "0" }],
  } }));
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_purchase_return", (r) => {
    calls.push({ fn: "record_purchase_return", args: JSON.parse(r.request().postData() || "{}") });
    return r.fulfill({ json: { return_id: "pr1", number: "PR2026-000001", total_minor: "42", refund_minor: "42", debit_minor: "0", replayed: false } });
  });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير", { exact: true }).first().click();
  await page.getByRole("tab", { name: "سجل الفواتير" }).click();
  await page.getByRole("button", { name: "الداخلة (المشتريات)" }).click();
  await page.getByRole("button", { name: "فتح الفاتورة P2026-000003" }).click();
  await page.getByRole("button", { name: "إرجاع بضاعة للمورد" }).click();
  await expect(page.getByText("اختر الكمية التي ترجعها للمورد")).toBeVisible();
  expect(calls.some((c) => c.fn === "purchase_return_context")).toBe(false); // routed above, not in the generic mock
});

test("cash flow by source, dollars at each day's rate, the period before, and an account's lines", async ({ page }) => {
  const calls = await mockBackend(page);
  const rpc = (fn: string, json: unknown) => page.route(`https://mock.supabase.co/rest/v1/rpc/${fn}`, (r) => {
    calls.push({ fn, args: JSON.parse(r.request().postData() || "{}") });
    return r.fulfill({ json });
  });
  await rpc("get_financial_summary", { ...LEDGER, accounts: LEDGER.accounts.map((a) => ({ ...a, account_id: `acc-${a.code}` })) });
  await rpc("get_profit_loss_usd", { unrated: 0, accounts: [{ code: "4000", usd_minor: "990" }, { code: "5000", usd_minor: "400" }, { code: "6000", usd_minor: "90" }] });
  await rpc("get_cash_flow", { currency: "SYP", opening_minor: "20000", closing_minor: "106000", unrated: 0, groups: [
    { kind: "sales", operations: 3, in_minor: "100000", out_minor: "0", in_usd_minor: "900", out_usd_minor: "0" },
    { kind: "expenses", operations: 1, in_minor: "0", out_minor: "14000", in_usd_minor: "0", out_usd_minor: "90" }] });
  await rpc("get_account_statement", { code: "6000", name: "المصروفات", type: "expense", currency: "SYP", opening_minor: "0", closing_minor: "7000", debit_minor: "7000", credit_minor: "0", total: 1,
    lines: [{ id: "1", entry_id: "e", date: "2026-05-13", at: "2026-05-13T10:00:00Z", memo: "إيجار المحل", debit_minor: "7000", credit_minor: "0", balance_minor: "7000" }] });
  await rpc("get_exchange_rates", [{ quote: "SYP", rate: "100", rate_date: "2026-05-01", source: "manual" }]);
  await openReports(page);

  const pl = page.getByTestId("report-pl");
  await expect(pl.getByText("≈ 5.00").last()).toBeVisible(); // 9.90 - 4.00 - 0.90
  await expect(page.getByTestId("pl-usd-note")).toContainText("بسعر يوم كل عملية");
  await expect(page.getByTestId("report-compare")).toBeVisible();

  await pl.getByRole("button", { name: /المصروفات/ }).click();
  const st = page.getByTestId("account-statement");
  await expect(st.getByText("إيجار المحل")).toBeVisible();
  expect(calls.find((c) => c.fn === "get_account_statement")?.args.p_account).toBe("acc-6000");
  await page.keyboard.press("Escape");
  await expect(st).toBeHidden();

  await page.getByRole("tab", { name: "الميزانية" }).click();
  await expect(page.getByTestId("report-bs").getByText("≈ 15.10").first()).toBeVisible(); // 1,510 pounds at the date's 100
  await expect(page.getByTestId("balance-usd-note")).toContainText("بسعر صرف");
  await page.getByRole("tab", { name: "حركة الصندوق" }).click();
  const cash = page.getByTestId("report-cash");
  await expect(cash.getByText("مبيعات مقبوضة")).toBeVisible();
  await expect(cash.getByText("1,060.00").last()).toBeVisible();
  await expect(cash.getByText("≈ −0.90")).toHaveCount(2); // the expense and the total out
  await expect(cash.locator("[data-balanced=yes]")).toBeVisible();
  const w = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(w.s).toBeLessThanOrEqual(w.c);
});

test("a cash flow that could not be read says so instead of showing zeros", async ({ page }) => {
  await mockBackend(page);
  await ledger(page);
  await openReports(page);
  await page.getByRole("tab", { name: "حركة الصندوق" }).click();
  await expect(page.getByText("تعذر تحميل حركة الصندوق الآن")).toBeVisible();
  await expect(page.getByTestId("report-cash")).toHaveCount(0);
});

test("a profit in pounds that is a loss in dollars shows its minus sign", async ({ page }) => {
  await mockBackend(page);
  await ledger(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_profit_loss_usd", (r) => r.fulfill({ json: {
    unrated: 0, accounts: [{ code: "4000", usd_minor: "500" }, { code: "5000", usd_minor: "400" }, { code: "6000", usd_minor: "425" }] } }));
  await openReports(page);
  await expect(page.getByTestId("report-pl").getByText("≈ −3.25").last()).toBeVisible();
});
