import { expect, test } from "@playwright/test";
import { mockBackend, ORG, USER } from "./mock";

// Cash of a sale still on the phone is in the drawer but not in the books: a count now would book it as an
// overage, and the sale would add it once more when it is sent.
test("the till is not closed while a cash sale waits on this phone", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_cash_shift", (r) => r.fulfill({ json: {
    cashbox_id: "44444444-4444-4444-4444-444444444444", cashbox_name: "الصندوق", currency: "SYP", since: null, opening_minor: "0", expected_minor: "5000", cash_in_minor: "5000", cash_out_minor: "0", movements: 0, groups: {}, sales_count: 0, last_count: null } }));
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_cash_count", (r) => { calls.push({ fn: "count", args: r.request().postDataJSON() }); return r.fulfill({ json: { expected_minor: "5000", counted_minor: "14000", difference_minor: "9000", replayed: false } }); });
  await page.addInitScript(([org, user]) => localStorage.setItem(`sama-outbox:${org}:${user}`, JSON.stringify([{
    op: "trade", kind: "sales", key: "shop-sale-waiting-1", orgId: org, branchId: "33333333-3333-3333-3333-333333333333", currency: "SYP", date: "2026-12-26", createdAt: Date.now(),
    status: "failed", error: "نفد المخزون", attempts: 1, contactId: null, cashboxId: "44444444-4444-4444-4444-444444444444",
    lines: [{ product_id: "p1", qty_milli: "1000", unit_minor: "9000", name: "مياه" }], paidMinor: "9000", totalMinor: "9000" }])), [ORG, USER]);
  await page.goto("/"); await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الصندوق", { exact: true }).first().click();
  await page.getByRole("button", { name: "عدّ الصندوق" }).click();
  const till = page.getByRole("dialog", { name: "إغلاق الصندوق" });
  await till.getByRole("textbox", { name: "المبلغ المعدود" }).fill("140");
  await till.getByRole("button", { name: "إغلاق الصندوق" }).last().click();
  await expect(page.getByText(/عمليات نقدية لم تُرسل بعد/)).toBeVisible();
  expect(calls.filter((c) => c.fn === "count")).toHaveLength(0);
});
