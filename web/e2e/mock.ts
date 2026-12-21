// A fake Supabase for the browser tests: a signed-in owner of one shop with three items.
import type { Page, Route } from "@playwright/test";

export const ORG = "11111111-1111-1111-1111-111111111111";
export const USER = "22222222-2222-2222-2222-222222222222";
const BR = "33333333-3333-3333-3333-333333333333";
const CB = "44444444-4444-4444-4444-444444444444";

export const PRODUCTS = [
  { id: "p1", org_id: ORG, sku: "6281001", name: "مياه معدنية 500 مل", price_minor: "75", cost_minor: "42", track_stock: true, currency: "SYP", category: "مشروبات", unit: "unit", min_qty_milli: "24000", list_currency: null, list_price_minor: null, pack_size: 24, is_active: true },
  { id: "p2", org_id: ORG, sku: "6281002", name: "صابون غار حلبي", price_minor: "150", cost_minor: "90", track_stock: true, currency: "SYP", category: "منظفات", unit: "unit", min_qty_milli: null, list_currency: null, list_price_minor: null, pack_size: null, is_active: true },
];

export type Calls = Array<{ fn: string; args: Record<string, unknown> }>;

/** One outgoing (sale, part on credit) and one incoming (purchase) invoice. */
const INVOICES = [
  { id: "i1", org_id: ORG, kind: "sales", number: "S2026-000007", party_name: "أبو محمد", contact_id: null, currency: "SYP", issue_date: "2026-01-02", created_at: "2026-01-02T10:00:00Z", status: "posted", total_minor: "1500", paid_minor: "1000" },
  { id: "i2", org_id: ORG, kind: "purchase", number: "P2026-000003", party_name: "مستودع الشام", contact_id: null, currency: "SYP", issue_date: "2026-01-01", created_at: "2026-01-01T09:00:00Z", status: "posted", total_minor: "4200", paid_minor: "4200" },
];
const INVOICE_LINES: Record<string, unknown[]> = {
  i1: [{ id: 1, qty_milli: "10000", unit_minor: "150", discount_bp: 0, tax_bp: 0, products: { name: "صابون غار حلبي" } }],
  i2: [{ id: 2, qty_milli: "100000", unit_minor: "42", discount_bp: 0, tax_bp: 0, products: { name: "مياه معدنية 500 مل" } }],
};

/** Invoices honour the equality filters the app sends (kind, id, status, issue_date…). */
function invoices(url: URL, single: boolean): unknown {
  let rows: Array<Record<string, unknown>> = INVOICES;
  for (const [k, v] of url.searchParams) {
    if (v.startsWith("eq.")) rows = rows.filter((r) => !(k in r) || String(r[k]) === v.slice(3));
  }
  return single ? rows[0] ?? null : rows;
}

function table(name: string, single: boolean): unknown {
  const t: Record<string, unknown> = {
    memberships: [{ org_id: ORG, role: "owner", organizations: { name: "بقالة سما", base_currency: "SYP", default_currency: "SYP" } }],
    currencies: single ? { decimals: 2 } : [{ code: "SYP", decimals: 2 }, { code: "USD", decimals: 2 }],
    branches: [{ id: BR, name: "الرئيسي" }],
    cashboxes: [{ id: CB, branch_id: BR, currency: "SYP" }],
    subscriptions: single ? { plan_code: "shop", period_end: "2099-01-01T00:00:00Z" } : [],
    v_products_safe: PRODUCTS,
    v_stock_on_hand: [{ product_id: "p1", qty_milli: "77000", branch_id: BR }],
    v_stock_value_by_branch: [{ product_id: "p1", qty_milli: "77000", branch_id: BR, value_minor: "3500" }],
    // The owner already allowed the AI assistant (0076); the consent test overrides this.
    ai_consents: single ? { org_id: ORG } : [{ org_id: ORG }],
    v_contacts_safe: [{ id: "s1", name: "مستودع الشام", kind: "supplier", phone: null, currency: "SYP" }],
  };
  return t[name] ?? (single ? null : []);
}

/** Routes every Supabase request; returns the list of RPC calls made by the app. */
// The four boxes (0083): they add up (worth = cash + stock + receivable − payable; collected + pending = profit).
export const BOXES = {
  currency: "SYP", cash_minor: "15000", other_cash: [], stock_minor: "320000",
  receivable_minor: "4500", payable_minor: "9000", profit_minor: "64000", collected_profit_minor: "61000", pending_profit_minor: "3000",
  expenses_minor: "8000", worth_minor: "330500", other_minor: "0",
};

export async function mockBackend(page: Page): Promise<Calls> {
  const calls: Calls = [];
  await page.route("https://mock.supabase.co/**", async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname.startsWith("/auth/v1/user")) return route.fulfill({ json: { id: USER, email: "owner@sama.test", aud: "authenticated", role: "authenticated" } });
    if (url.pathname.startsWith("/auth/v1/")) return route.fulfill({ json: {} });
    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const fn = url.pathname.split("/").pop() ?? "";
      calls.push({ fn, args: JSON.parse(req.postData() || "{}") });
      if (fn === "record_shop_trade") return route.fulfill({ json: { invoice_id: `inv-${calls.length}`, number: "S2026-000009", replayed: false } });
      if (fn === "record_owner_funded_purchase") return route.fulfill({ json: { invoice_id: `inv-${calls.length}`, number: "P2026-000010", replayed: false, owner_funded_minor: "500" } });
      if (fn === "get_shop_boxes") return route.fulfill({ json: BOXES });
      if (fn === "post_smart_expense" || fn === "post_contact_payment") return route.fulfill({ json: `id-${calls.length}` });
      if (fn === "get_cash_book") return route.fulfill({ json: {
        currency: "SYP", decimals: 2, today: "2026-12-07", rate: null, rate_date: null,
        days: [{ day: "2026-12-07", rate: null, in_minor: "150", out_minor: "0", in_usd_minor: "1", out_usd_minor: "0", operations: 1, closing_minor: "150", closing_usd_minor: "1" }],
      } });
      if (fn === "get_activity_feed") return route.fulfill({ json: [] });
      if (fn === "get_subscription_offer") return route.fulfill({ json: {
        whatsapp: "+963944000000", note: null,
        packages: [["monthly", "شهري", 1, "300"], ["half_year", "6 أشهر", 6, "1000"], ["yearly", "سنوي", 12, "1700"]].map(([code, name, months, price]) => ({
          code, name_ar: name, name_en: code, plan_code: "shop", months, price_minor: price, currency: "USD", badge_ar: null, badge_en: null, max_branches: 3, max_members: 10,
        })),
      } });
      return route.fulfill({ json: null });
    }
    const single = (req.headers()["accept"] ?? "").includes("vnd.pgrst.object");
    const name = url.pathname.split("/").pop() ?? "";
    if (name === "v_invoices_safe") return route.fulfill({ json: invoices(url, single) });
    if (name === "invoice_lines") return route.fulfill({ json: INVOICE_LINES[(url.searchParams.get("invoice_id") ?? "").replace(/^eq\./, "")] ?? [] });
    return route.fulfill({ json: table(name, single) });
  });
  const session = {
    access_token: "x.eyJzdWIiOiIyMjIyMjIyMi0yMjIyLTIyMjItMjIyMi0yMjIyMjIyMjIyMjIiLCJleHAiOjQxMDI0NDQ4MDB9.x",
    refresh_token: "r", expires_at: 4102444800, expires_in: 999999, token_type: "bearer", user: { id: USER, email: "owner@sama.test" },
  };
  await page.addInitScript((s) => {
    if (!localStorage.getItem("sb-mock-auth-token")) localStorage.setItem("sb-mock-auth-token", JSON.stringify(s));
  }, session);
  return calls;
}

/** A camera that reads `code` (BarcodeDetector stand-in; the real camera is the phone's). */
export async function fakeScanner(page: Page, code: string) {
  await page.context().grantPermissions(["camera"]);
  await page.addInitScript((c) => {
    (window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = class {
      static async getSupportedFormats() { return ["ean_13"]; }
      async detect() { await new Promise((r) => setTimeout(r, 200)); return [{ rawValue: c, format: "ean_13" }]; }
    };
  }, code);
}
