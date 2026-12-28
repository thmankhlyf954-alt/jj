import { expect, test } from "@playwright/test";
import { mockBackend } from "./mock";

// A real shop sold a new scanned item: 6 typed beside the ready «1» became 16, and 50 came out as 800.
test.use({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 780 } });
test("a scanned new item: a typed number replaces the ready one, and the line shows its sum", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/rpc/upsert_barcode_product", (r) => r.fulfill({ json: { id: "33333333-3333-3333-3333-333333333333" } }));
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_shop_*", (r) => { calls.push({ fn: r.request().url().split("/").pop()!, args: JSON.parse(r.request().postData() || "{}") }); return r.fulfill({ json: { invoice_id: "i1", number: "S1", replayed: false } }); });
  await page.goto("/"); await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  const search = page.getByPlaceholder("ابحث عن صنف أو اكتب اسماً جديداً");
  await search.fill("8683125957095"); await search.press("Enter");
  const bill = page.getByRole("region", { name: "فاتورة البيع" });
  await bill.getByPlaceholder(/اسم الصنف/).fill("فول حب");
  const type = async (label: string, text: string) => { await bill.getByLabel(label, { exact: true }).tap(); await page.waitForTimeout(60); await page.keyboard.type(text); };
  await type("السعر (SYP)", "50");
  await type("سعر الجملة (SYP)", "40");
  await type("العدد", "6");
  await expect(bill.getByLabel("العدد", { exact: true })).toHaveValue("6");
  await expect(bill.locator("[data-line-sum]")).toHaveText("6 × 50.00 = 300.00");
  // Typing a price again replaces it too.
  await type("السعر (SYP)", "60"); await type("السعر (SYP)", "5"); // still in the box: goes on from 60
  await type("سعر الجملة (SYP)", "40"); await type("السعر (SYP)", "50");
  await expect(bill.getByLabel("السعر (SYP)", { exact: true })).toHaveValue("50");
  // Sixteen on purpose: asked first, with the line's total.
  await type("سعر الجملة (SYP)", "40"); await type("العدد", "16");
  await expect(bill.locator("[data-line-sum]")).toHaveText("16 × 50.00 = 800.00");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.screenshot({ path: "/tmp/sum1.png" });
  const sell = page.getByRole("button", { name: "بيع", exact: true }).last();
  await sell.click();
  const ask = page.getByRole("alertdialog");
  await expect(ask.locator('[data-guard="new-quantity"]')).toContainText("800.00");
  await page.waitForTimeout(700);
  await page.screenshot({ path: "/tmp/sum2.png" });
  expect(calls.filter((c) => c.fn.startsWith("record_shop_"))).toHaveLength(0);
  await ask.getByRole("button", { name: "أرجع وأصحّح" }).click();
  await type("العدد", "6");
  await sell.click();
  await expect.poll(() => calls.filter((c) => c.fn.startsWith("record_shop_")).length).toBe(1);
  expect(calls.find((c) => c.fn.startsWith("record_shop_"))!.args).toMatchObject({ p_lines: [{ qty_milli: "6000", unit_minor: "5000" }], p_paid_minor: "30000" });
});

test("digits typed at once after the box is reached are all kept", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/"); await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  const search = page.getByPlaceholder("ابحث عن صنف أو اكتب اسماً جديداً");
  await search.fill("8683125957095"); await search.press("Enter");
  const qty = page.getByRole("region", { name: "فاتورة البيع" }).getByLabel("العدد", { exact: true });
  await expect(qty).toHaveValue("1");
  // The first digit lands before the page had time to do anything else; it is the same «1» as the ready one.
  await qty.evaluate((box: HTMLInputElement) => { box.blur(); box.focus(); document.execCommand("insertText", false, "1"); });
  await page.waitForTimeout(100);
  await page.keyboard.type("2500");
  await expect(qty).toHaveValue("12500");
});
