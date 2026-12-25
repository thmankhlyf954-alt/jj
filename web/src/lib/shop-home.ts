// The app opens with two requests instead of about fifteen: get_shop_start and get_shop_home (0099).
// Every figure in them comes from the same views and functions the app asks one by one, and when the
// server does not have them the callers go on asking one by one.
import type { SupabaseClient } from "@supabase/supabase-js";
import { isNetworkError } from "./op-key.ts";
import { sharedRead } from "./read-memo.ts";

export type HomeRow = { contact_id: string; name: string; phone: string | null; account_side: string; currency: string; balance_minor: string };
export type ShopHome = {
  v: 1; org: string; currency: string; day: string;
  sales_minor: string; sales_count: number; estimated: boolean;
  low_stock: Array<{ name: string; qty_milli: string }>;
  store_financials: Array<{ currency: string; cash: string }>;
  accounts: Array<{ code: string; type: string; currency: string; debit: string; credit: string }> | null;
  balances: HomeRow[]; linked: unknown; boxes: unknown;
};
export type ShopStart = {
  v: 1; is_owner: boolean;
  shops: Array<{
    org_id: string; role: string; name: string | null; base_currency: string | null; default_currency: string | null;
    currencies: Record<string, number>; branches: Array<{ id: string; name: string }>;
    cashboxes: Array<{ id: string; branch_id: string | null; currency: string }>;
    subscription: { plan_code: string | null; period_end: string | null } | null;
  }>;
};

/** Functions this server said it does not have: not asked again until the app is opened again. */
const missing = new Set<string>();

/** Null: not available, ask one by one. Throws only for a lost connection (asking more would not help). */
async function bundle<T extends { v: 1 }>(sb: SupabaseClient, fn: string, args: Record<string, unknown> | undefined, good: (v: T) => boolean): Promise<T | null> {
  if (missing.has(fn)) return null;
  const { data, error } = await sb.rpc(fn, args);
  if (error) {
    if (isNetworkError(error.message)) throw new Error(error.message);
    if (error.code === "PGRST202" || error.code === "42883") missing.add(fn);
    return null;
  }
  const v = data as T | null;
  return v && typeof v === "object" && v.v === 1 && good(v) ? v : null;
}

/** `alone`: a read of its own, never one that started before now (operations in doubt are being checked). */
export function readShopHome(sb: SupabaseClient, ctx: { orgId: string; currency: string }, day: string, alone = false): Promise<ShopHome | null> {
  const run = () => bundle<ShopHome>(sb, "get_shop_home", { p_org: ctx.orgId, p_currency: ctx.currency, p_day: day },
    (v) => v.org === ctx.orgId && v.currency === ctx.currency && v.day === day && Array.isArray(v.balances) && Array.isArray(v.store_financials) && /^-?\d+$/.test(v.sales_minor));
  return alone ? run() : sharedRead(`home:${ctx.orgId}:${ctx.currency}:${day}`, run);
}

export const readShopStart = (sb: SupabaseClient): Promise<ShopStart | null> =>
  bundle<ShopStart>(sb, "get_shop_start", undefined, (v) => Array.isArray(v.shops) && v.shops.every((s) => Array.isArray(s.branches) && Array.isArray(s.cashboxes)));
