// An invoice being built stays on the device: leaving the screen, a call, or a phone that closes the app
// no longer loses fifteen typed lines. Two places:
//   draft  what is on the screen now, written at every change and removed when it is sold or emptied;
//   sent   the invoice whose «بيع» was pressed and whose answer has not come. After a restart it is shown
//          again only when the server says it was not recorded, so it can never be sold twice.
import { lastKey, type KeyStore } from "./op-key.ts";

export type TradeKind = "sales" | "purchase";
export type TradeDraft<L> = {
  v: 1; at: number; lines: L[]; credit: boolean; personId: string; newPerson: string; newPhone: string; pay: string; ownMoney: boolean; dueDay: string;
};
type Shop = { orgId: string; userId: string };
type KV = Pick<KeyStore, "getItem" | "setItem" | "removeItem">;

const MAX_AGE_MS = 24 * 3600_000;
const store = (): KV | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };
const name = (what: "draft" | "sent", s: Shop, kind: TradeKind) => `sama-${what}:${s.orgId}:${s.userId}:${kind}`;

function read<L>(key: string, kv: KV | null, now: number): TradeDraft<L> | null {
  try {
    const d = JSON.parse(kv?.getItem(key) ?? "null") as TradeDraft<L> | null;
    return d && d.v === 1 && Array.isArray(d.lines) && d.lines.length > 0 && now - d.at < MAX_AGE_MS && d.at <= now + 60_000 ? d : null;
  } catch { return null; }
}
const write = (key: string, value: unknown, kv: KV | null) => { try { if (value === null) kv?.removeItem(key); else kv?.setItem(key, JSON.stringify(value)); } catch { /* a full or blocked storage: as before */ } };

export const readDraft = <L>(s: Shop, kind: TradeKind, kv = store(), now = Date.now()) => read<L>(name("draft", s, kind), kv, now);
export const saveDraft = <L>(s: Shop, kind: TradeKind, d: Omit<TradeDraft<L>, "v" | "at"> | null, kv = store(), now = Date.now()) =>
  write(name("draft", s, kind), d && d.lines.length ? { ...d, v: 1, at: now } : null, kv);

/** «بيع» pressed: from here until its answer the invoice is «sent». */
export function markSent(s: Shop, kind: TradeKind, kv = store()) {
  try {
    const d = kv?.getItem(name("draft", s, kind));
    if (d) { kv?.setItem(name("sent", s, kind), d); kv?.removeItem(name("draft", s, kind)); }
  } catch { /* storage full: nothing is kept, as before */ }
}
/** An unrecorded invoice that cannot be shown now is kept for the next time the screen opens. */
export const keepSent = <L>(s: Shop, kind: TradeKind, d: TradeDraft<L>, kv = store()) => write(name("sent", s, kind), d, kv);
/** Recorded, kept in the queue, or refused (then the screen writes its draft again). */
export const forgetSent = (s: Shop, kind: TradeKind, kv = store()) => write(name("sent", s, kind), null, kv);

/**
 * The invoice that was sent before the app was closed. `ask` answers with the invoice number the server
 * recorded for that key, or null when it has none; it throws when the server cannot be asked, and then
 * the invoice waits (it is neither shown nor lost).
 */
export async function resolveSent<L>(s: Shop, kind: TradeKind, ask: (key: string) => Promise<string | null>, kv = store(), keys?: KeyStore, now = Date.now()):
  Promise<{ state: "none" } | { state: "waiting" } | { state: "recorded"; number: string } | { state: "restore"; draft: TradeDraft<L> }> {
  const slot = name("sent", s, kind);
  if (!read<L>(slot, kv, now)) return { state: "none" };
  const scope = `${s.userId}:trade:${s.orgId}:`;
  for (const k of [kind, ...(kind === "purchase" ? ["purchase-owner"] : [])]) {
    const key = lastKey(scope + k, keys, now);
    if (!key) continue; // it never left the phone
    let number: string | null;
    try { number = await ask(key); } catch { return { state: "waiting" }; }
    if (number) { write(slot, null, kv); return { state: "recorded", number }; }
  }
  // Gone meanwhile: another check found it recorded.
  const draft = read<L>(slot, kv, now);
  if (!draft) return { state: "none" };
  write(slot, null, kv);
  return { state: "restore", draft };
}
