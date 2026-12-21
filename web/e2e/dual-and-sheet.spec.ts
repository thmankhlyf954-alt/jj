import { expect, test } from "@playwright/test";
import { mockBackend, ORG, USER } from "./mock";

test.beforeEach(async ({ page }) => {
  // A lira shop with today's rate: every amount also shows its dollar value under it.
  await page.addInitScript((org) => localStorage.setItem(`sama-fx:${org}`, JSON.stringify({ local: "SYP", rate: "153" })), ORG);
});

test("the sale invoice rises from the bottom with its own «بيع»; a double tap records one sale", async ({ page }) => {
  const calls = await mockBackend(page);
  // A slow server: the second tap lands while the first sale is still being recorded.
  await page.route("https://mock.supabase.co/rest/v1/rpc/record_shop_trade", async (r) => {
    calls.push({ fn: "record_shop_trade", args: JSON.parse(r.request().postData() || "{}") });
    await new Promise((ok) => setTimeout(ok, 800));
    return r.fulfill({ json: { invoice_id: "inv-x", number: "S2026-000010", replayed: false } });
  });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("المبيعات والفواتير").click();
  await page.getByText("مياه معدنية 500 مل").first().click();

  const sheet = page.getByRole("region", { name: "فاتورة البيع" });
  await expect(sheet).toBeVisible();
  const box = await sheet.boundingBox();
  const vh = page.viewportSize()!.height;
  expect(box!.y + box!.height).toBeGreaterThan(vh - 200); // it sits at the bottom of the screen
  const sell = sheet.getByRole("button", { name: "بيع", exact: true });
  await expect(sell).toBeVisible();
  await expect(sell).toContainText("≈"); // the total shows its dollar value on the button

  await sell.dblclick();
  await expect.poll(() => calls.filter((c) => c.fn === "record_shop_trade").length, { timeout: 5000 }).toBe(1);
  await page.waitForTimeout(1200);
  expect(calls.filter((c) => c.fn === "record_shop_trade")).toHaveLength(1);
});

test("the cash box shows the dollar value in a small box under each figure", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("button", { name: "المزيد" }).click();
  await page.getByRole("dialog").getByText("الصندوق", { exact: true }).click();
  await expect(page.getByText("صندوق اليوم")).toBeVisible();
  // 1.50 at 153 is one cent, for today's box and the general box.
  await expect(page.getByText(/≈ (\$0\.01|0\.01 \$)/)).toHaveCount(2);
});

test("home figures show their dollar value", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await expect(page.locator("text=/≈ [0-9,.]+/").first()).toBeVisible();
});

test("only pounds are typed and received: no dollar field or switch on the sale, expense, debt, receiving and item screens", async ({ page }) => {
  await mockBackend(page);
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  const none = async () => {
    await expect(page.getByRole("group", { name: "عملة السعر" })).toHaveCount(0);
    await expect(page.getByLabel(/USD/)).toHaveCount(0);
  };
  const open = async (name: string) => { await page.getByRole("button", { name: "المزيد" }).click(); await page.getByRole("dialog").getByText(name, { exact: true }).first().click(); };
  await open("المبيعات والفواتير");
  await page.getByText("مياه معدنية 500 مل").first().click();
  await none();
  // 1,530 is worth 10 dollars at 153, shown under the price and under the total.
  await page.getByRole("region", { name: "فاتورة البيع" }).getByLabel("السعر (SYP)").fill("1530");
  await expect(page.getByRole("region", { name: "فاتورة البيع" }).getByText("≈ 10.00").first()).toBeVisible();
  await open("المخزون");
  await page.getByRole("button", { name: "صنف جديد" }).click();
  await none();
  await page.getByLabel("سعر البيع (SYP)").fill("1530");
  await expect(page.getByRole("dialog").getByText("≈ 10.00")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /السعر يتبع سعر الصرف/ })).toBeChecked();
});

test("a shop opened in dollars moves to the lira once, at the owner's rate; an old-lira rate is stopped", async ({ page }) => {
  const calls = await mockBackend(page);
  let currency = "USD";
  await page.route(/rest\/v1\/memberships/, (r) => r.fulfill({ json: [{ org_id: ORG, role: "owner", organizations: { name: "بقالة سما", base_currency: "USD", default_currency: currency } }] }));
  await page.route("https://mock.supabase.co/rest/v1/rpc/switch_shop_to_lira", (r) => {
    calls.push({ fn: "switch_shop_to_lira", args: r.request().postDataJSON() }); currency = "SYP";
    return r.fulfill({ json: { switched: true, currency: "SYP" } });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "المحل يعمل الآن بالليرة السورية" })).toBeVisible();
  await expect(page.locator(".p-fab")).toHaveCount(0);
  const go = page.getByRole("button", { name: "حوّل المحل إلى الليرة" });
  await expect(go).toBeDisabled();
  await page.getByLabel("سعر الصرف").fill("15300");
  await expect(page.getByText(/الليرة القديمة/)).toBeVisible();
  await expect(go).toBeDisabled();
  await page.getByLabel("سعر الصرف").fill("153");
  await go.click();
  await page.locator(".p-fab").waitFor();
  expect(calls.filter((c) => c.fn === "switch_shop_to_lira").map((c) => c.args)).toEqual([{ p_org: ORG, p_rate: "153" }]);
});

test("moving to the lira: a refused waiting operation can be dealt with there, so it never blocks the shop", async ({ page }) => {
  await mockBackend(page);
  await page.route(/rest\/v1\/memberships/, (r) => r.fulfill({ json: [{ org_id: ORG, role: "owner", organizations: { name: "بقالة سما", base_currency: "USD", default_currency: "USD" } }] }));
  const failed = { op: "expense", key: "offline-exp-1", orgId: ORG, branchId: "b1", currency: "USD", amountMinor: "500", memo: "كهرباء", date: "2026-12-08", createdAt: 1, status: "failed", attempts: 1, error: "refused" };
  await page.addInitScript(([k, v]) => { if (!localStorage.getItem("once")) { localStorage.setItem("once", "1"); localStorage.setItem(k, v); } }, [`sama-outbox:${ORG}:${USER}`, JSON.stringify([failed])]);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "المحل يعمل الآن بالليرة السورية" })).toBeVisible();
  await expect(page.getByLabel("سعر الصرف")).toHaveCount(0);
  await page.getByRole("button", { name: /مرفوض/ }).click();
  await page.getByRole("button", { name: "حذف", exact: true }).click();
  await page.getByRole("button", { name: "احذف", exact: true }).click();
  await expect(page.getByLabel("سعر الصرف")).toBeVisible();
});
