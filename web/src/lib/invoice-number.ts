// Invoice numbers come from the server sequence (reserve_invoice_number, migration 0052).
import type { SupabaseClient } from "@supabase/supabase-js";

function randomSuffix(): string {
  const b = new Uint8Array(4);
  const c: Crypto | undefined = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < 4; i++) b[i] = Math.floor(Math.random() * 256);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export async function reserveInvoiceNumber(
  sb: SupabaseClient, orgId: string, kind: "sales" | "purchase", date: string,
): Promise<string> {
  const { data, error } = await sb.rpc("reserve_invoice_number", { p_org: orgId, p_kind: kind, p_date: date });
  if (!error && typeof data === "string" && data) return data;
  // Only for a database that does not have migration 0052 yet; the unique (org, kind, number)
  // constraint still refuses any collision.
  if (error && /PGRST202|could not find the function/i.test(`${error.message} ${(error as { code?: string }).code ?? ""}`)) {
    return `${kind === "sales" ? "S" : "P"}-${randomSuffix()}`;
  }
  throw new Error(error ? `تعذر حجز رقم الفاتورة: ${error.message}` : "تعذر حجز رقم الفاتورة");
}
