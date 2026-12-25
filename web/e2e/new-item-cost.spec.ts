import { expect, test } from "@playwright/test";
import { mockBackend } from "./mock";

test("an item that is not in the stock: his cost beside the price, and the profit", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/upsert_quick_product", (r) => r.fulfill({ json: { id: "33333333-3333-3333-3333-333333333333" } }));
  let refuse = false;
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_shop_*", (r) => { calls.push({ fn: r.request().url().split("/").pop()!, args: JSON.parse(r.request().postData() || "{}") }); return refuse ? r.fulfill({ status: 400, json: { code: "23514", message: "insufficient stock" } }) : r.fulfill({ json: { invoice_id: "i1", number: "S1", replayed: false } }); });
  await page.goto("/"); await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByPlaceholder("ابحث عن صنف أو اكتب اسماً جديداً").fill("سماعة جديدة");
  await page.getByRole("button", { name: "إضافة يدوية بدون كاميرا" }).click();
  const bill = page.getByRole("region", { name: "فاتورة البيع" }), sell = page.getByRole("button", { name: "بيع", exact: true }).last();
  await expect(bill.locator("[data-new-cost]")).toContainText("اكتب بكم اشتريت القطعة");
  await bill.getByLabel("السعر (SYP)", { exact: true }).fill("100");
  await bill.getByLabel("سعر الجملة (SYP)").fill("60");
  await bill.getByRole("button", { name: "زيادة" }).click();
  await expect(bill.locator("[data-new-cost]")).toContainText("ربحك80.00");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/new-cost.png" });
  await sell.click();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_sale_with_costs").length).toBe(1);
  expect(calls.find((c) => c.fn === "record_shop_sale_with_costs")!.args).toMatchObject({ p_lines: [{ qty_milli: "2000", unit_minor: "10000", cost_minor: "6000" }], p_paid_minor: "20000" });
  // A saved item has no such box, until the server says that none is left.
  const receipt = page.getByRole("dialog", { name: "إيصال البيع" });
  await expect(receipt).toBeVisible();
  await page.keyboard.press("Escape"); await expect(receipt).toHaveCount(0);
  refuse = true;
  await page.getByRole("button", { name: /صابون غار حلبي/ }).first().click();
  await expect(bill.locator("[data-new-cost]")).toHaveCount(0);
  await sell.click();
  await expect(bill.locator("[data-new-cost]")).toBeVisible();
  await expect(page.getByText(/أو اكتب سعر الجملة/).first()).toBeVisible();
});
