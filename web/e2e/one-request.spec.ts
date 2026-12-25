import { expect, test } from "@playwright/test";
import { mockBackend } from "./mock";

test("with the new server functions the app opens on a few requests and shows the same figures", async ({ page }) => {
  await mockBackend(page);
  const asked: string[] = [];
  await page.route("https://mock.supabase.co/**", (r) => { if (r.request().method() !== "OPTIONS") asked.push(new URL(r.request().url()).pathname.replace(/^.*\/(rpc\/)?/, "")); return r.fallback(); });
  await page.goto("/"); await page.locator(".p-fab").waitFor(); await page.waitForTimeout(2500);
  const before = asked.length, ctx = JSON.parse((await page.evaluate(() => localStorage.getItem("sama-ctx")))!) as Record<string, unknown> & { orgId: string; currency: string };
  const boxes = JSON.parse(await page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith("sama-boxes:"))![1] as string)) as { data: unknown };
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_shop_home", (r) => {
    const a = JSON.parse(r.request().postData() || "{}") as Record<string, string>;
    asked.push("get_shop_home");
    return r.fulfill({ json: { v: 1, org: a.p_org, currency: a.p_currency, day: a.p_day, sales_minor: "123400", sales_count: 3, estimated: false, low_stock: [], store_financials: [{ currency: a.p_currency, cash: "500" }],
      accounts: [{ code: "4000", type: "revenue", currency: a.p_currency, debit: "0", credit: "123400" }], balances: [], linked: [], boxes: boxes.data } });
  });
  await page.route("https://mock.supabase.co/rest/v1/rpc/get_shop_start", (r) => { asked.push("get_shop_start"); return r.fulfill({ json: { v: 1, is_owner: ctx.isPlatformOwner === true, shops: [{ org_id: ctx.orgId, role: ctx.role, name: ctx.orgName, base_currency: ctx.currency, default_currency: ctx.currency,
    currencies: { [ctx.currency]: ctx.decimals }, branches: ctx.branches, cashboxes: [{ id: ctx.cashboxId, branch_id: ctx.branchId, currency: ctx.currency }], subscription: { plan_code: ctx.planCode, period_end: ctx.periodEnd } }] } }); });
  asked.length = 0;
  await page.reload(); await page.locator(".p-fab").waitFor();
  await expect(page.getByText("1,234.00").first()).toBeVisible(); await page.waitForTimeout(2500);
  expect(asked.length).toBeLessThan(before / 2);
  expect(asked.filter((x) => x === "get_shop_home")).toHaveLength(1);
  for (const gone of ["memberships", "branches", "cashboxes", "subscriptions", "get_shop_boxes", "get_executive_dashboard", "get_financial_summary", "v_contact_balances", "list_linked_debts"]) expect(asked).not.toContain(gone);
  // Nothing about the shop changed by reading it the other way.
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("sama-ctx")))!)).toEqual(ctx);
});
