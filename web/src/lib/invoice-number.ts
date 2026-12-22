// Invoice numbers come from the server sequence (reserve_invoice_number, migration 0052).
import type { SupabaseClient } from "@supabase/supabase-js";

export async function reserveInvoiceNumber(
  sb: SupabaseClient, orgId: string, kind: "sales" | "purchase", date: string,
): Promise<string> {
  const { data, error } = await sb.rpc("reserve_invoice_number", { p_org: orgId, p_kind: kind, p_date: date });
  if (!error && typeof data === "string" && data) return data;
  throw new Error(error ? `تعذر حجز رقم الفاتورة: ${error.message}` : "تعذر حجز رقم الفاتورة");
}
