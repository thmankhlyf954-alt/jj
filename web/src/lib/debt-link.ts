// «رابط الديون» (0094): the shop's side makes the link, the customer's page reads it.
// All money is bigint in minor units; a figure that is not a whole number is refused, never guessed.
import type { SupabaseClient } from "@supabase/supabase-js";

export type DebtAccount = { currency: string; decimals: number; total: bigint; paid: bigint; left: bigint; opening: bigint; returned: bigint; refunded: bigint; byRate: boolean };
export type DebtItem = { name: string; qty: bigint; price: bigint; discountBp: number; taxBp: number; returned: bigint };
export type DebtInvoice = { number: string; date: string; currency: string; total: bigint; paid: bigint; returned: bigint; items: DebtItem[] };
export type DebtPayment = { date: string; currency: string; amount: bigint; cancelled: boolean };
export type DebtPage = { shop: string; name: string; at: string; accounts: DebtAccount[]; invoices: DebtInvoice[]; payments: DebtPayment[]; more: boolean };

const TOKEN = /^[0-9a-f]{32}$/;

/** The secret stays after # so it is never sent to the web host or kept in its logs. */
export const debtPath = (token: string) => `/debt/#${token}`;

export function tokenFromHash(hash: string): string | null {
  const t = hash.replace(/^#/, "").trim().toLowerCase();
  return TOKEN.test(t) ? t : null;
}

function big(v: unknown): bigint {
  const s = String(v ?? "");
  if (!/^-?\d+$/.test(s)) throw new Error("bad figure");
  return BigInt(s);
}
type Row = Record<string, unknown>;
const list = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);

/** null: the link does not open anything (wrong, stopped or replaced). Throws on figures that do not add up. */
export function parseDebtPage(raw: unknown): DebtPage | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Row;
  const accounts = list(o.accounts).map((a) => {
    const x = { currency: String(a.currency), decimals: Number(a.decimals), total: big(a.total), paid: big(a.paid), left: big(a.left), opening: big(a.opening), returned: big(a.returned), refunded: big(a.refunded ?? "0"), byRate: a.by_rate === true };
    if (x.total !== x.paid + x.left) throw new Error("bad figure");
    return x;
  });
  return {
    shop: String(o.shop ?? ""), name: String(o.name ?? ""), at: String(o.at ?? ""), accounts, more: o.more === true,
    invoices: list(o.invoices).map((i) => ({
      number: String(i.number ?? ""), date: String(i.date ?? ""), currency: String(i.currency), total: big(i.total), paid: big(i.paid), returned: big(i.returned),
      items: list(i.items).map((l) => ({ name: String(l.name ?? ""), qty: big(l.qty), price: big(l.price), discountBp: Number(l.discount_bp ?? 0), taxBp: Number(l.tax_bp ?? 0), returned: big(l.returned ?? "0") })),
    })),
    payments: list(o.payments).map((p) => ({ date: String(p.date ?? ""), currency: String(p.currency), amount: big(p.amount), cancelled: p.cancelled === true })),
  };
}

export async function loadDebtPage(sb: SupabaseClient, token: string): Promise<DebtPage | null> {
  const { data, error } = await sb.rpc("debt_page", { p_token: token });
  if (error) throw new Error(error.message);
  return parseDebtPage(data);
}

/** open: the link, made on first use. renew: a new one, the old stops. stop: none. null: stopped. */
export async function contactDebtLink(sb: SupabaseClient, orgId: string, contactId: string, action: "open" | "renew" | "stop"): Promise<string | null> {
  const { data, error } = await sb.rpc("contact_debt_link", { p_org: orgId, p_contact: contactId, p_action: action });
  if (error) throw new Error(error.message);
  return (data as { token?: string | null } | null)?.token ?? null;
}
