import { expect, test } from "@playwright/test";
import { mockBackend, ORG, PRODUCTS } from "./mock";

// «السعر يتبع سعر الصرف» is on by itself for every item (the server does it, 0102). The card sends
// something only when the owner touches the box, and an item he turned off shows off.
test("the price follows the rate by itself; only the owner's own tap turns it off", async ({ page }) => {
  await page.addInitScript((org) => localStorage.setItem(`sama-fx:${org}`, JSON.stringify({ local: "SYP", rate: "153" })), ORG);
  const calls = await mockBackend(page);
  await page.route("https://mock.supabase.co/rest/v1/v_products_safe*", (r) => r.fulfill({ json: [
    { ...PRODUCTS[0], follow_off: false }, { ...PRODUCTS[1], follow_off: true },
  ] }));
  await page.route("https://mock.supabase.co/rest/v1/rpc/save_product", (r) => { calls.push({ fn: "save_product", args: r.request().postDataJSON() }); return r.fulfill({ json: "p1" }); });
  await page.route("https://mock.supabase.co/rest/v1/rpc/set_price_follows_rate", (r) => { calls.push({ fn: "follow", args: r.request().postDataJSON() }); return r.fulfill({ json: {} }); });
  await page.goto("/");
  await page.locator(".p-fab").waitFor();
  await page.getByRole("navigation", { name: "التنقل" }).getByRole("button", { name: "المخزون" }).click();
  const edit = page.getByRole("dialog", { name: "تعديل صنف" }), box = edit.getByRole("checkbox", { name: /السعر يتبع سعر الصرف/ });
  const open = async (name: string) => { await page.getByRole("button", { name: new RegExp(`تعديل.*${name}|${name}`) }).first().click(); await expect(edit).toBeVisible(); };
  const save = async () => { await edit.getByRole("button", { name: /^حفظ/ }).click(); await expect(edit).toHaveCount(0); };

  await expect(page.getByText("سعر ثابت")).toHaveCount(1);
  await open("صابون غار حلبي");
  await expect(box).not.toBeChecked();
  await edit.getByRole("button", { name: "إغلاق" }).last().click();
  await open("مياه معدنية 500 مل");
  await expect(box).toBeChecked();
  await save();
  expect(calls.filter((c) => c.fn === "save_product")).toHaveLength(1);
  expect(calls.filter((c) => c.fn === "follow")).toHaveLength(0);

  await open("مياه معدنية 500 مل");
  await box.uncheck();
  await save();
  expect(calls.filter((c) => c.fn === "follow").map((c) => c.args)).toEqual([expect.objectContaining({ p_product: "p1", p_on: false })]);
});
