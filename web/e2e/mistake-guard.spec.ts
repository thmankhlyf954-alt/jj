import { expect, test, type Page } from "@playwright/test";
import { mockBackend, PRODUCTS, type Calls } from "./mock";

const trades = (c: Calls) => c.filter((x) => x.fn === "record_shop_trade");
const dlg = (p: Page) => p.getByRole("alertdialog", { name: "لحظة، تأكد من الرقم" });
async function openSales(page: Page, item = "صابون غار حلبي") {
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByRole("button", { name: new RegExp(item) }).first().click();
}
const price = (p: Page) => p.getByRole("region", { name: /فاتورة/ }).getByLabel("السعر (SYP)");

for (const theme of ["light", "dark"]) {
  test(`a zero too many is asked about before the sale; going back records nothing (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.addInitScript((t) => localStorage.setItem("sama-appearance", t), theme);
    const calls = await mockBackend(page);
    await openSales(page);
    await price(page).fill("15");
    // A quick double press must not answer the question by itself.
    await page.getByRole("button", { name: "بيع", exact: true }).last().dblclick();
    await expect(dlg(page)).toContainText("صفراً زائداً");
    await expect(dlg(page)).toContainText("15.00");
    await expect(dlg(page)).toContainText("1.50");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.waitForTimeout(900);
    await page.screenshot({ path: `test-results/guard-${theme}.png` });
    await dlg(page).getByRole("button", { name: "أرجع وأصحّح" }).click();
    await expect(dlg(page)).toHaveCount(0);
    expect(trades(calls)).toHaveLength(0);
    await expect(price(page)).toHaveValue("15"); // still what was typed
    await price(page).fill("1.60");
    await page.getByRole("button", { name: "بيع", exact: true }).last().click();
    await expect.poll(() => trades(calls).length).toBe(1);
    expect(trades(calls)[0].args.p_lines).toEqual([{ product_id: "p2", qty_milli: "1000", unit_minor: "160" }]);
  });
}

test("a normal sale is never interrupted", async ({ page }) => {
  const calls = await mockBackend(page);
  await openSales(page);
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect.poll(() => trades(calls).length).toBe(1);
  await expect(dlg(page)).toHaveCount(0);
  expect(trades(calls)[0].args).toMatchObject({ p_lines: [{ product_id: "p2", qty_milli: "1000", unit_minor: "150" }], p_paid_minor: "150" });
});

test("«it is right» records exactly what was typed, once, and the same price is not asked about again", async ({ page }) => {
  const calls = await mockBackend(page);
  await openSales(page);
  await price(page).fill("0.80"); // below the cost, 0.90
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect(dlg(page)).toContainText("تبيع بأقل مما اشتريت");
  await dlg(page).getByRole("button", { name: "الرقم صحيح، احفظ" }).dblclick();
  await expect.poll(() => trades(calls).length).toBe(1);
  expect(trades(calls)[0].args).toMatchObject({ p_lines: [{ product_id: "p2", qty_milli: "1000", unit_minor: "80" }], p_paid_minor: "80" });
  await expect(page.getByRole("dialog", { name: "مسح الباركود" })).toHaveCount(0); // the second tap did not open what was under it
  await page.getByRole("button", { name: /صابون غار حلبي/ }).first().click();
  await price(page).fill("0.80");
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect.poll(() => trades(calls).length).toBe(2);
  await expect(dlg(page)).toHaveCount(0);
});

test("offline, the question comes first too, and the kept sale carries the same number", async ({ page, context }) => {
  const calls = await mockBackend(page);
  await openSales(page, "مياه معدنية"); // in stock: the stock check has nothing to say
  await price(page).fill("7.5");
  await context.setOffline(true);
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await dlg(page).getByRole("button", { name: "الرقم صحيح، احفظ" }).click();
  await expect(page.getByText(/حُفظ البيع على الجهاز/)).toBeVisible();
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => trades(calls).length, { timeout: 15_000 }).toBe(1);
  expect(trades(calls)[0].args.p_lines).toEqual([{ product_id: "p1", qty_milli: "1000", unit_minor: "750" }]);
});

test("a debt on a name already saved asks to choose it from the list", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/v_contacts_safe*", (r) => r.fulfill({ json: [{ id: "c1", name: "أبو محمد", kind: "customer", phone: null, currency: "SYP" }] }));
  await openSales(page);
  await page.getByRole("button", { name: "دَين", exact: true }).click();
  await page.getByPlaceholder("اسم زبون جديد").fill("ابو محمد");
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect(dlg(page)).toContainText("هذا الاسم مسجّل عندك");
  await dlg(page).getByRole("button", { name: "أرجع وأصحّح" }).click();
  expect(calls.filter((c) => c.fn === "create_contact" || c.fn === "record_shop_trade")).toHaveLength(0);
});

test("stock and item prices: asked about in their own sheets, which stay open with what was typed", async ({ page }) => {
  const calls = await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "استلام بضاعة: صابون غار حلبي" }).click();
  const sheet = page.getByRole("dialog", { name: /استلام بضاعة/ });
  await sheet.getByLabel(/^سعر شراء/).last().fill("9");
  await sheet.getByRole("button", { name: "استلام وتحديث المخزون" }).click();
  await expect(dlg(page)).toBeVisible();
  await page.keyboard.press("Escape"); // answers the question only
  await expect(dlg(page)).toHaveCount(0);
  await expect(sheet.getByLabel(/^سعر شراء/).last()).toHaveValue("9");
  expect(trades(calls)).toHaveLength(0);
  await sheet.getByRole("button", { name: "إغلاق" }).last().click();

  await page.getByText("صابون غار حلبي").first().click();
  const edit = page.getByRole("dialog", { name: "تعديل صنف" });
  await edit.getByLabel(/^سعر البيع/).fill("150");
  await edit.getByRole("button", { name: "حفظ", exact: true }).click();
  await expect(dlg(page)).toContainText("بالليرة القديمة");
  expect(calls.filter((c) => c.fn === "save_product")).toHaveLength(0);
  await dlg(page).getByRole("button", { name: "الرقم صحيح، احفظ" }).click();
  await expect.poll(() => calls.filter((c) => c.fn === "save_product").length).toBe(1);
  expect(calls.find((c) => c.fn === "save_product")!.args.p_price_minor).toBe("15000");
});

test("a double press low on «بيع», or a double Enter, never dismisses the question unseen; Back and Tab stay inside it", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const calls = await mockBackend(page);
  await openSales(page);
  await price(page).fill("15");
  const sell = page.getByRole("button", { name: "بيع", exact: true }).last();
  const box = (await sell.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height - 6);
  await expect(dlg(page)).toBeVisible();
  await page.goBack(); // the phone's Back button
  await expect(dlg(page)).toHaveCount(0);
  await expect(price(page)).toHaveValue("15");
  await page.waitForTimeout(800);
  await sell.focus();
  await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  await expect(dlg(page)).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Tab");
    expect(await dlg(page).evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  expect(trades(calls)).toHaveLength(0);
});

test("a price that changes while the question is open is never saved unseen", async ({ page }) => {
  const calls = await mockBackend(page);
  await openSales(page); // the list is now saved on the device
  await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("sama-draft:")) localStorage.removeItem(k); });
  let release = () => {};
  const held = new Promise<void>((r) => { release = r; });
  await page.route("https://mock.supabase.co/rest/v1/v_products_safe*", async (r) => { await held; return r.fulfill({ json: PRODUCTS.map((p) => (p.id === "p1" ? { ...p, price_minor: "90" } : p)) }); });
  await openSales(page);
  await page.getByRole("button", { name: "طيّ الفاتورة" }).click();
  await page.getByRole("button", { name: /مياه معدنية/ }).first().click();
  await page.getByRole("button", { name: "فتح الفاتورة" }).click();
  await price(page).first().fill("15");
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect(dlg(page)).toBeVisible();
  release();
  await expect(price(page).nth(1)).toHaveValue("0.90");
  await dlg(page).getByRole("button", { name: "الرقم صحيح، احفظ" }).click();
  await expect(page.getByText("تغيّر سعر في الفاتورة")).toBeVisible();
  expect(trades(calls)).toHaveLength(0);
  await page.getByRole("button", { name: "بيع", exact: true }).last().click();
  await expect.poll(() => trades(calls).length).toBe(1);
  expect(trades(calls)[0].args.p_paid_minor).toBe("1590");
});

test("the app's own «press again» warning still works after the question", async ({ page, context }) => {
  const calls = await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المخزون", { exact: true }).first().click();
  await page.getByRole("button", { name: "فاتورة مورد" }).click();
  await page.getByText("صابون غار حلبي").first().click();
  await page.getByPlaceholder("سعر الشراء").fill("900"); // more than the saved cash: refused once, a second press keeps it
  await context.setOffline(true);
  const buy = page.getByRole("button", { name: "شراء", exact: true });
  await buy.click();
  await dlg(page).getByRole("button", { name: "الرقم صحيح، احفظ" }).click();
  await expect(page.getByText(/اضغط الزر مرة ثانية/).first()).toBeVisible();
  expect(trades(calls)).toHaveLength(0);
  await buy.click();
  await expect(page.getByText(/حُفظ الشراء على الجهاز/)).toBeVisible();
  await expect(dlg(page)).toHaveCount(0);
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => trades(calls).length, { timeout: 15_000 }).toBe(1);
});

test("receiving stock: a carton price typed for the piece is named; confirming records it once; English reads left to right", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("sama-lang", "en"));
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/v_products_safe*", (r) => r.fulfill({ json: PRODUCTS.map((p) => ({ ...p, pack_size: p.id === "p2" ? 4 : null })) }));
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("dialog").getByText("Inventory", { exact: true }).first().click();
  await page.getByRole("button", { name: /Receive stock: صابون/ }).click();
  const sheet = page.getByRole("dialog", { name: /Receive stock/ });
  await sheet.getByLabel(/^Cost per carton/).last().fill("0.90"); // the piece's cost
  await sheet.getByRole("button", { name: "Receive and update stock" }).click();
  const q = page.getByRole("alertdialog", { name: "Wait, check the number" });
  await expect(q).toContainText("Is this the piece price?");
  expect(await q.evaluate((d) => getComputedStyle(d).direction)).toBe("ltr");
  await q.getByRole("button", { name: "It is right, save" }).click();
  await expect.poll(() => trades(calls).length).toBe(1);
  expect(trades(calls)[0].args.p_paid_minor).toBe("90");
});
