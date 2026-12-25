import test from "node:test";
import assert from "node:assert/strict";
import { loadContext, loadToday, todayISO, type ShopContext } from "../src/lib/shop.ts";

const ORG = "11111111-1111-1111-1111-111111111111", USER = "22222222-2222-2222-2222-222222222222", day = todayISO();
const ctx = { userId: USER, orgId: ORG, orgName: "م", email: "", role: "owner", currency: "SYP", decimals: 2, branchId: "b1", cashboxId: "x1", planCode: "free", periodEnd: null, isPlatformOwner: false } as ShopContext;
const accounts = [
  { code: "4000", type: "revenue", currency: "SYP", debit: "50", credit: "2500" }, { code: "5000", type: "expense", currency: "SYP", debit: "1200", credit: "0" },
  { code: "6000", type: "expense", currency: "SYP", debit: "90", credit: "0" }, { code: "4000", type: "revenue", currency: "USD", debit: "0", credit: "999" }];
const balances = [
  { contact_id: "c1", name: "أحمد", phone: null, account_side: "receivable", currency: "SYP", balance_minor: "700" },
  { contact_id: "c2", name: "رنا", phone: "09", account_side: "receivable", currency: "SYP", balance_minor: "90071992547409931" },
  { contact_id: "c3", name: "مورد", phone: null, account_side: "payable", currency: "SYP", balance_minor: "40" }];
const linked = [{ contact_id: "c1", link_currency: "USD", currency: "SYP", linked_minor: "5", rate: "150", book_minor: "700", due_minor: "750" }];
const tables: Record<string, unknown[]> = {
  v_invoices_safe: [{ id: "i1", total_minor: "1700" }, { id: "i2", total_minor: "800" }], v_contact_balances: balances,
  v_stock_on_hand: [{ product_id: "p1", branch_id: "b1", qty_milli: "1500" }, { product_id: "p1", branch_id: "b2", qty_milli: "500" }, { product_id: "p2", branch_id: "b1", qty_milli: "9000" }],
  v_products_safe: [{ id: "p1", name: "أرز", track_stock: true }, { id: "p2", name: "سكر", track_stock: true }, { id: "p3", name: "خدمة", track_stock: false }, { id: "p4", name: "شاي", track_stock: true }],
  invoice_lines: [{ product_id: "p3" }],
  memberships: [{ org_id: ORG, role: "owner", organizations: { name: "محل", base_currency: "USD", default_currency: "SYP" } }],
  branches: [{ id: "b1", name: "الرئيسي" }], cashboxes: [{ id: "x1", branch_id: "b1", currency: "SYP" }],
};
const exec = { store_financials: [{ currency: "USD", cash: "1" }, { currency: "SYP", cash: "3300" }] };
const home = { v: 1, org: ORG, currency: "SYP", day, sales_minor: "2500", sales_count: 2, estimated: true, store_financials: exec.store_financials, accounts, balances, linked, boxes: null,
  low_stock: [{ name: "أرز", qty_milli: "2000" }, { name: "شاي", qty_milli: "0" }] };
const start = { v: 1, is_owner: false, shops: [{ org_id: ORG, role: "owner", name: "محل", base_currency: "USD", default_currency: "SYP", currencies: { SYP: 2, USD: 2 },
  branches: tables.branches, cashboxes: [{ id: "x9", branch_id: "b1", currency: "USD" }, ...tables.cashboxes], subscription: { plan_code: "shop", period_end: "2027-01-01T00:00:00+00:00" } }] };

/** Answers like the server; `bundles`: with 0099, or with the given error instead. */
function server(bundles: boolean | { code?: string; message: string }) {
  const asked: string[] = [];
  const from = (t: string) => {
    asked.push(t); let one = false;
    const res = () => { const d = t === "currencies" ? { decimals: 2 } : t === "subscriptions" ? { plan_code: "shop", period_end: "2027-01-01T00:00:00+00:00" } : tables[t] ?? []; return { data: one || !Array.isArray(d) ? d : d, error: null, count: Array.isArray(d) ? d.length : 1 }; };
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(res()).then(ok, no) };
    for (const m of ["select", "eq", "not", "in", "order", "range", "limit"]) q[m] = () => q;
    q.maybeSingle = () => { one = true; return q; };
    return q;
  };
  const rpc = async (fn: string) => {
    asked.push(fn);
    if (fn === "get_shop_home" || fn === "get_shop_start") return bundles === true ? { data: fn === "get_shop_home" ? home : start, error: null } : { data: null, error: bundles || { message: "failed", code: "XX000" } };
    const data = ({ get_executive_dashboard: exec, get_financial_summary: { accounts }, list_linked_debts: linked, is_platform_owner: false } as Record<string, unknown>)[fn] ?? null;
    return { data, error: null };
  };
  return { asked, sb: { from, rpc, auth: { getUser: async () => ({ data: { user: { id: USER, email: "a@b" } }, error: null }) } } as never };
}

test("one request or many: the same figures and the same shop, to the last unit", async () => {
  const many = server(false), one = server(true);
  const a = await loadToday(many.sb, ctx), b = await loadToday(one.sb, ctx);
  assert.deepEqual(b, a);
  assert.equal(b.salesToday, 2500n); assert.equal(b.cash, 3300n); assert.equal(b.owedToMe, 90071992547410681n); assert.equal(b.iOwe, 40n);
  assert.deepEqual(b.profit, { revenue: 2450n, cogs: 1200n, expenses: 90n, net: 1160n, estimated: true });
  assert.deepEqual(one.asked, ["get_shop_home"]); assert.ok(many.asked.length >= 9);
  const c = await loadContext(many.sb), d = await loadContext(one.sb);
  assert.deepEqual(d, c); assert.equal(d?.cashboxId, "x1"); assert.equal(d?.planCode, "shop");
  assert.deepEqual(one.asked, ["get_shop_home", "get_shop_start"]);
});

test("a cashier's day has no profit; another shop's or day's answer is not used", async () => {
  const s = server(true); const real = home.accounts;
  (home as { accounts: unknown }).accounts = null;
  assert.equal((await loadToday(s.sb, ctx)).profit, null);
  (home as { accounts: unknown }).accounts = real; home.day = "2020-01-01";
  await loadToday(s.sb, ctx); assert.ok(s.asked.includes("get_executive_dashboard"));
  home.day = day;
});

test("a lost line is an error at once, not nine more requests; a server without the function is asked once", async () => {
  const lost = server({ message: "TypeError: Failed to fetch" });
  await assert.rejects(loadToday(lost.sb, ctx)); assert.deepEqual(lost.asked, ["get_shop_home"]);
  await assert.rejects(loadContext(lost.sb)); assert.deepEqual(lost.asked, ["get_shop_home", "get_shop_start"]);
  const old = server({ message: "not found", code: "PGRST202" });
  await loadToday(old.sb, ctx); await loadToday(old.sb, ctx);
  assert.equal(old.asked.filter((x) => x === "get_shop_home").length, 1);
});
