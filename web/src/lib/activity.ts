// «سجل العمليات»: every past operation of the shop, newest first (get_activity_feed, 0069).
import { readCopyKey, withCopy } from "./offline-read.ts";
import type { SupabaseClient } from "@supabase/supabase-js";

export type ActivityKind = "sale" | "purchase" | "return" | "received" | "paid" | "expense" | "stock";
export type Activity = {
  kind: ActivityKind; ref: string | null; party: string | null; amountMinor: bigint; paidMinor: bigint | null; currency: string; at: string;
  /** The source row (invoice, return, payment or journal entry); null from a server before 0070. */
  id: string | null;
  /** Already cancelled: a sale returned in full, a purchase or payment cancelled, an expense reversed. */
  voided: boolean;
  /** Dollar rate saved with the operation (1 USD = fxRate in the shop currency); null if none. */
  fxRate: string | null;
};

/** Kinds that can be cancelled from the history (sale → full return, purchase/payment → cancel, expense → reversal). */
export const CANCELLABLE: ReadonlySet<ActivityKind> = new Set<ActivityKind>(["sale", "expense", "purchase", "received", "paid"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A till shortage is listed with the expenses, but it is corrected by counting again. */
const TILL_COUNT = /^عجز صندوق /;

export function canCancel(a: Activity): boolean {
  if (a.kind === "expense" && TILL_COUNT.test(a.party ?? "")) return false;
  return CANCELLABLE.has(a.kind) && !!a.id && !a.voided;
}

const KINDS: ActivityKind[] = ["sale", "purchase", "return", "received", "paid", "expense", "stock"];
const big = (v: unknown): bigint | null => (typeof v === "string" && /^-?\d{1,19}$/.test(v) ? BigInt(v) : null);

export function toActivity(r: Record<string, unknown>): Activity | null {
  const kind = KINDS.find((k) => k === r.kind);
  const at = typeof r.at === "string" ? r.at : null;
  if (!kind || !at) return null;
  return {
    kind, at, ref: typeof r.ref === "string" ? r.ref : null, party: typeof r.party === "string" ? r.party : null,
    amountMinor: big(r.amount_minor) ?? 0n, paidMinor: big(r.paid_minor), currency: typeof r.currency === "string" ? r.currency : "",
    id: typeof r.id === "string" && UUID.test(r.id) ? r.id : null, voided: r.voided === true,
    fxRate: typeof r.fx_rate === "string" && /^\d{1,18}(\.\d{1,10})?$/.test(r.fx_rate) ? r.fx_rate : null,
  };
}

export const ACTIVITY_LABEL: Record<ActivityKind, [string, string]> = {
  sale: ["بيع", "Sale"], purchase: ["شراء بضاعة", "Purchase"], return: ["مرتجع", "Return"],
  received: ["قبض من زبون", "Payment received"], paid: ["دفع لمورد", "Payment to supplier"],
  expense: ["مصروف", "Expense"], stock: ["تعديل مخزون", "Stock change"],
};

/** The newest page is kept on the device and shown offline; onSaved tells the screen it is a copy. */
export async function fetchActivity(sb: SupabaseClient, orgId: string, before: string | null, limit = 40, onSaved?: (saved: boolean) => void): Promise<Activity[]> {
  const call = () => sb.rpc("get_activity_feed", { p_org: orgId, p_before: before, p_limit: limit });
  const { data, error, saved } = before ? { ...(await call()), saved: false } : await withCopy(readCopyKey("activity", orgId, String(limit)), call);
  if (error) throw new Error(error.message);
  onSaved?.(saved);
  return (Array.isArray(data) ? data : []).map((r) => toActivity(r as Record<string, unknown>)).filter((a): a is Activity => a !== null);
}
