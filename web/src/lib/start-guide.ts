// The first steps of a new shop, ticked from what the shop really recorded.
import type { SupabaseClient } from "@supabase/supabase-js";

export type StartStep = "item" | "sale" | "debt";
export const START_STEPS: StartStep[] = ["item", "sale", "debt"];
export type StartDone = Record<StartStep, boolean>;

export const guideKey = (orgId: string) => `sama-start-guide:${orgId}`;
export const allDone = (d: StartDone) => START_STEPS.every((s) => d[s]);
/** The step to do now: the first one not done. */
export const nextStep = (d: StartDone): StartStep | null => START_STEPS.find((s) => !d[s]) ?? null;

/** Throws when anything could not be read: a guide shown on a guess would tell an old shop to start again. */
export async function loadStartDone(sb: SupabaseClient, orgId: string): Promise<StartDone> {
  const sales = () => sb.from("v_invoices_safe").select("id").eq("org_id", orgId).eq("kind", "sales");
  const [item, sale, debt] = await Promise.all([
    sb.from("v_products_safe").select("id").eq("org_id", orgId).limit(1),
    sales().limit(1),
    sales().not("contact_id", "is", null).limit(1), // a sale in a customer's name is one on credit
  ]);
  for (const r of [item, sale, debt]) if (r.error) throw r.error;
  return { item: !!item.data?.length, sale: !!sale.data?.length, debt: !!debt.data?.length };
}
