import type { SupabaseClient } from "@supabase/supabase-js";
import { parseLinkedDebt } from "./linked-debt.ts";

type Args = { orgId: string; branchId: string; contactId: string; amountMinor: bigint; date: string; key: string };

/**
 * A customer's payment into the branch's cash box (else the shared one), by contact id only. A
 * dollar-linked debt is revalued at today's rate first (receive_linked_payment); paid the plain way
 * it would be measured against its old booked value.
 */
export async function collectDebt(sb: SupabaseClient, a: Args): Promise<void> {
  const link = await sb.rpc("get_linked_debt", { p_org: a.orgId, p_contact: a.contactId });
  if (link.error) throw new Error(link.error.message);
  const d = parseLinkedDebt(link.data);
  if (!d) {
    const { error } = await sb.rpc("post_debt_collection", {
      p_org: a.orgId, p_branch: a.branchId, p_contact: a.contactId, p_date: a.date,
      p_amount_minor: a.amountMinor.toString(), p_key: a.key,
    });
    if (error) throw new Error(error.message);
    return;
  }
  const boxes = await sb.from("cashboxes").select("id, branch_id").eq("org_id", a.orgId).eq("currency", d.currency);
  if (boxes.error) throw new Error(boxes.error.message);
  const rows = (boxes.data ?? []) as Array<{ id: string; branch_id: string | null }>;
  const box = rows.find((x) => x.branch_id === a.branchId) ?? rows.find((x) => x.branch_id === null);
  if (!box) throw new Error(`لا يوجد صندوق بعملة ${d.currency} للفرع المحدد`);
  const { error } = await sb.rpc("receive_linked_payment", {
    p_org: a.orgId, p_contact: a.contactId, p_branch: a.branchId, p_cashbox: box.id,
    p_amount_minor: a.amountMinor.toString(), p_date: a.date, p_key: a.key,
  });
  if (error) throw new Error(error.message);
}
