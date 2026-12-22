// «تواصل معنا» (0095): messages between a user and the platform owner, and the owner's phone alerts.
import type { SupabaseClient } from "@supabase/supabase-js";

export type SupportMessage = { id: string; fromSupport: boolean; body: string; at: string; build: string | null };
export type SupportThread = { id: string; shop: string; email: string; role: string | null; lastAt: string; text: string; fromSupport: boolean; unread: number };
export const MAX_SUPPORT = 2000;

type Row = Record<string, unknown>;
const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v as Row[]) : []);

/** threadId null: the user's own conversation. Reading marks it as seen. */
export async function loadThread(sb: SupabaseClient, orgId: string, threadId: string | null): Promise<SupportMessage[]> {
  const { data, error } = await sb.rpc("support_thread", { p_org: orgId, p_thread: threadId });
  if (error) throw new Error(error.message);
  return rows(data).map((m) => ({ id: String(m.id), fromSupport: m.from_support === true, body: String(m.body ?? ""), at: String(m.at ?? ""), build: (m.build as string | null) ?? null }));
}

export async function loadInbox(sb: SupabaseClient): Promise<SupportThread[]> {
  const { data, error } = await sb.rpc("support_inbox");
  if (error) throw new Error(error.message);
  return rows(data).map((t) => ({ id: String(t.id), shop: String(t.shop ?? ""), email: String(t.email ?? ""), role: (t.role as string | null) ?? null, lastAt: String(t.last_at ?? ""), text: String(t.text ?? ""), fromSupport: t.from_support === true, unread: Number(t.unread ?? 0) }));
}

/** key: made once per message, so a retry after a lost reply is never a second message. */
export async function sendSupport(sb: SupabaseClient, orgId: string, threadId: string | null, body: string, key: string, build: string | null): Promise<void> {
  const { error } = threadId
    ? await sb.rpc("support_reply", { p_thread: threadId, p_body: body, p_key: key })
    : await sb.rpc("support_send", { p_org: orgId, p_body: body, p_key: key, p_build: build });
  if (error) throw new Error(error.message);
  // The message is safe already; the alert to the owner's phone is extra and never fails the sending.
  if (!threadId) void sb.functions.invoke("support-notify", { body: { action: "notify", org_id: orgId } }).catch(() => undefined);
}

export async function loadUnread(sb: SupabaseClient, orgId: string): Promise<{ mine: number; inbox: number }> {
  const { data, error } = await sb.rpc("support_unread", { p_org: orgId });
  const o = (data ?? {}) as { mine?: number; inbox?: number };
  return error ? { mine: 0, inbox: 0 } : { mine: Number(o.mine ?? 0), inbox: Number(o.inbox ?? 0) };
}

/** Fired after a conversation was read or answered, so the bell updates at once. */
export const SUPPORT_EVENT = "sama-support";
