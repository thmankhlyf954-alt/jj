import { expect, test } from "@playwright/test";
import { mockBackend } from "./mock";

const BASE = "https://mock.supabase.co/rest/v1";

// Minor units with two decimals. أبو خالد: booked 12.50, worth 20.00 today. سامر: nothing booked, 3.00 still owed.
test("dollar-linked debts show today's value, never the booked one", async ({ page }) => {
  await mockBackend(page);
  await page.route(`${BASE}/v_contact_balances*`, (r) => r.fulfill({ json: [
    { contact_id: "c1", name: "أبو خالد", phone: null, account_side: "receivable", currency: "SYP", balance_minor: "1250" },
    { contact_id: "c2", name: "سامر", phone: null, account_side: "receivable", currency: "SYP", balance_minor: "0" },
  ] }));
  await page.route(`${BASE}/rpc/list_linked_debts`, (r) => r.fulfill({ json: [
    { contact_id: "c1", link_currency: "USD", currency: "SYP", linked_minor: "20", rate: "10000", book_minor: "1250", due_minor: "2000" },
    { contact_id: "c2", link_currency: "USD", currency: "SYP", linked_minor: "3", rate: "10000", book_minor: "0", due_minor: "300" },
  ] }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("العملاء والديون").click();
  await expect(page.getByRole("button", { name: /أبو خالد/ })).toContainText("20.00");
  await expect(page.getByRole("button", { name: /سامر/ })).toContainText("3.00");
  await expect(page.getByText("23.00").first()).toBeVisible();
  await expect(page.getByText("12.50")).toHaveCount(0);
  // The statement: the card on top and the closing line both say today's value.
  await page.route(`${BASE}/rpc/get_linked_debt`, (r) => r.fulfill({ json: { contact_id: "c1", link_currency: "USD", currency: "SYP", linked_minor: "20", rate: "10000", book_minor: "1250", due_minor: "2000" } }));
  await page.getByRole("button", { name: /أبو خالد/ }).click();
  await page.getByRole("button", { name: "كشف الحساب والفواتير" }).click();
  const paper = page.locator(".stmt-print");
  await expect(paper.getByText("الباقي عليه").locator("..")).toContainText("20.00");
  await expect(paper.getByText("الرصيد المتبقي عليه").locator("..")).toContainText("20.00");
});

test("a payment from the saved copy asks for the link first and goes through the revaluing call", async ({ page }) => {
  const calls = await mockBackend(page);
  const one = { contact_id: "c1", link_currency: "USD", currency: "SYP", linked_minor: "8", rate: "10000", book_minor: "1250", due_minor: "800" };
  await page.route(`${BASE}/v_contact_balances*`, (r) => r.fulfill({ json: [
    { contact_id: "c1", name: "أبو خالد", phone: null, account_side: "receivable", currency: "SYP", balance_minor: "1250" },
  ] }));
  await page.route(`${BASE}/rpc/list_linked_debts`, (r) => r.fulfill({ json: [one] }));
  await page.route(`${BASE}/rpc/get_linked_debt`, (r) => r.fulfill({ json: one }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  const openDebts = async () => {
    await page.getByRole("button", { name: "المزيد" }).click();
    await page.getByRole("dialog").getByText("العملاء والديون").click();
  };
  await openDebts();
  await expect(page.getByRole("button", { name: /أبو خالد/ })).toContainText("8.00");
  // Next visit: the list cannot be refreshed, so only the saved copy is on screen.
  await page.route(`${BASE}/rpc/list_linked_debts`, (r) => r.fulfill({ status: 500, json: { message: "boom" } }));
  await page.reload();
  await page.locator(".p-fab").waitFor();
  await openDebts();
  await page.getByRole("button", { name: /أبو خالد/ }).click();
  const paid = page.waitForRequest(/rpc\/(receive_linked_payment|post_contact_payment)/);
  await page.getByRole("button", { name: "قبضت" }).click();
  expect((await paid).url()).toContain("receive_linked_payment");
  expect(calls.some((c) => c.fn === "post_contact_payment")).toBe(false);
});

test("when the dollar links cannot be read the booked value is not passed off as today's", async ({ page }) => {
  await mockBackend(page);
  await page.route(`${BASE}/v_contact_balances*`, (r) => r.fulfill({ json: [
    { contact_id: "c1", name: "أبو خالد", phone: null, account_side: "receivable", currency: "SYP", balance_minor: "1250" },
  ] }));
  await page.route(`${BASE}/rpc/list_linked_debts`, (r) => r.fulfill({ status: 500, json: { message: "boom" } }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("العملاء والديون").click();
  await expect(page.getByText(/تعذر تحميل الديون المربوطة بالدولار/).first()).toBeVisible();
  await expect(page.getByText("12.50")).toHaveCount(0);
});
