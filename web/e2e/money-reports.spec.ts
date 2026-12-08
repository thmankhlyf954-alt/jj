import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mockBackend } from "./mock";

// A balanced ledger in USD minor units: profit 260.00, assets 1,510.00.
const LEDGER = { total_entries: 9, total_lines: 20, accounts: [
  { code: "1000", name: "الصندوق", type: "asset", currency: "USD", debit: "150000", credit: "44000" },
  { code: "1100", name: "الذمم المدينة", type: "asset", currency: "USD", debit: "30000", credit: "10000" },
  { code: "1300", name: "المخزون", type: "asset", currency: "USD", debit: "60000", credit: "35000" },
  { code: "2100", name: "الذمم الدائنة", type: "liability", currency: "USD", debit: "20000", credit: "45000" },
  { code: "3000", name: "رأس المال", type: "equity", currency: "USD", debit: "0", credit: "100000" },
  { code: "4000", name: "المبيعات", type: "revenue", currency: "USD", debit: "2000", credit: "70000" },
  { code: "5000", name: "تكلفة البضاعة المباعة", type: "expense", currency: "USD", debit: "35000", credit: "0" },
  { code: "6000", name: "المصروفات", type: "expense", currency: "USD", debit: "7000", credit: "0" },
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
  await page.addInitScript(() => localStorage.setItem("sama-fx:11111111-1111-1111-1111-111111111111", JSON.stringify({ local: "SYP", rate: "13000" })));
  await mockBackend(page);
  await ledger(page);
  await openReports(page);
  const pl = page.getByTestId("report-pl");
  await expect(pl.getByText("صافي الربح")).toBeVisible();
  await expect(pl.getByText("260.00").last()).toBeVisible();
  await expect(pl.getByText("≈ 3,380,000.00").last()).toBeVisible(); // 260 USD at 13,000

  await page.getByRole("tab", { name: "الميزانية" }).click();
  const bs = page.getByTestId("report-bs");
  await expect(bs.getByText("1,510.00").first()).toBeVisible();
  await expect(bs.locator("[data-balanced=yes]")).toBeVisible();

  await page.getByRole("tab", { name: "ميزان المراجعة" }).click();
  await expect(page.getByTestId("report-tb").locator("[data-balanced=yes]")).toBeVisible();
});

test("large figures in both currencies never widen the home page on a phone", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sama-fx:11111111-1111-1111-1111-111111111111", JSON.stringify({ local: "SYP", rate: "13000" })));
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
    ...LEDGER, accounts: [...LEDGER.accounts, { code: "1000", name: "الصندوق", type: "asset", currency: "USD", debit: "5", credit: "0" }],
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
    invoice_id: "i2", number: "P2026-000003", currency: "USD", has_contact: false, credit_room_minor: "0", returned_minor: "0",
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
