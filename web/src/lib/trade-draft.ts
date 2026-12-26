// An invoice being built stays on the device: leaving the screen, a call, or a phone that closes the app
// no longer loses fifteen typed lines. Two places, each per person, shop, branch and kind:
//   draft  what is on the screen now, written at every change and removed when it is sold or emptied;
//   sent   every invoice whose «بيع» was pressed and whose answer has not come, with the key it was sent
//          under. After a restart one is shown again only when the server has no record of that key, so it
//          can never be sold twice; while the server cannot be asked it waits, and nothing overwrites it.

export type TradeKind = "sales" | "purchase";
export type TradeDraft<L> = {
  v: 1; at: number; lines: L[]; credit: boolean; personId: string; newPerson: string; newPhone: string; pay: string; ownMoney: boolean; dueDay: string;
};
export type DraftShop = { orgId: string; userId: string; branchId: string };
type KV = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
/** `key` is null until the moment the request leaves: null means nothing was ever sent. */
type Sent<L> = { id: string; key: string | null; draft: TradeDraft<L> };

const DAY = 24 * 3600_000;
/** A request this young may still be on its way to the server (or in another tab): «no record» is not an answer yet. */
export const FRESH_MS = 20_000;
const store = (): KV | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };
const name = (what: "draft" | "sent", s: DraftShop, kind: TradeKind) => `sama-${what}:${s.orgId}:${s.userId}:${s.branchId}:${kind}`;
const write = (key: string, value: unknown, kv: KV | null) => { try { if (value === null) kv?.removeItem(key); else kv?.setItem(key, JSON.stringify(value)); } catch { /* a full or blocked storage: as before */ } };
const good = <L>(d: TradeDraft<L> | null | undefined, now: number, days: number): d is TradeDraft<L> =>
  !!d && d.v === 1 && Array.isArray(d.lines) && d.lines.length > 0 && now - d.at < days * DAY && d.at <= now + 60_000;

export function readDraft<L>(s: DraftShop, kind: TradeKind, kv = store(), now = Date.now()): TradeDraft<L> | null {
  try {
    const d = JSON.parse(kv?.getItem(name("draft", s, kind)) ?? "null") as TradeDraft<L> | null;
    return good(d, now, 1) ? d : null;
  } catch { return null; }
}
export const saveDraft = <L>(s: DraftShop, kind: TradeKind, d: Omit<TradeDraft<L>, "v" | "at"> | null, kv = store(), now = Date.now()) =>
  write(name("draft", s, kind), d && d.lines.length ? { ...d, v: 1, at: now } : null, kv);

function readSent<L>(s: DraftShop, kind: TradeKind, kv: KV | null, now: number): Sent<L>[] {
  try {
    const list = JSON.parse(kv?.getItem(name("sent", s, kind)) ?? "[]") as Sent<L>[];
    return Array.isArray(list) ? list.filter((x) => x && typeof x.id === "string" && good(x.draft, now, 7)) : [];
  } catch { return []; }
}
const writeSent = <L>(s: DraftShop, kind: TradeKind, list: Sent<L>[], kv: KV | null) => write(name("sent", s, kind), list.length ? list : null, kv);

/** Saves on their way in this running app. A screen opened again meanwhile waits for them before it shows anything. */
const running = new Map<string, Set<Promise<unknown>>>();
export async function whenSettled(s: DraftShop, kind: TradeKind): Promise<void> {
  const slot = name("sent", s, kind);
  while (running.get(slot)?.size) await Promise.allSettled([...running.get(slot)!]);
}

let count = 0;
/**
 * «بيع» pressed. `save` gets a function to call with the operation's key just before the request leaves,
 * and answers what became of the invoice: true, recorded or kept in the queue; false, refused, so it is a
 * draft again; "unknown", its answer was lost. An unknown one keeps its key and is asked about later: the
 * lines stay on the screen (pressing again uses the same key), but they are never stored as unsold.
 */
export async function sendDraft<L>(s: DraftShop, kind: TradeKind, draft: () => Omit<TradeDraft<L>, "v" | "at">, save: (leaving: (key: string) => void) => Promise<boolean | "unknown">, kv = store()): Promise<void> {
  const slot = name("sent", s, kind), id = `${Date.now()}-${++count}`;
  const change = (f: (list: Sent<L>[]) => Sent<L>[]) => writeSent(s, kind, f(readSent<L>(s, kind, kv, Date.now())), kv);
  const run = (async () => {
    change((l) => [...l, { id, key: null, draft: { ...draft(), v: 1, at: Date.now() } }]);
    saveDraft(s, kind, null, kv);
    let key: string | null = null;
    let done: boolean | "unknown" = "unknown";
    try { done = await save((k) => { key = k; change((l) => l.map((x) => (x.id === id ? { ...x, key: k } : x))); }); }
    finally {
      const lost = done === "unknown" && key !== null;
      if (done !== true && !lost) saveDraft(s, kind, draft(), kv);
      // An earlier attempt of the same operation has the same key: one entry is enough, or none.
      change((l) => l.filter((x) => (x.id === id ? lost : key === null || x.key !== key)));
    }
  })();
  const set = running.get(slot) ?? new Set();
  running.set(slot, set.add(run));
  try { await run; } finally { set.delete(run); }
}

/**
 * The invoices sent before the app was closed. `ask` says what became of a key: the invoice number, ""
 * when it is known to be kept elsewhere (the queue), or null when the server has none; it throws when the
 * server cannot be asked. One invoice at most is given back; the others wait for the next time.
 */
export async function resolveSent<L>(s: DraftShop, kind: TradeKind, ask: (key: string) => Promise<string | null>, kv = store(), now = Date.now()):
  Promise<{ recorded: string[]; waiting: number; restore: TradeDraft<L> | null }> {
  const out = { recorded: [] as string[], waiting: 0, restore: null as TradeDraft<L> | null };
  const drop = (id: string) => writeSent(s, kind, readSent<L>(s, kind, kv, now).filter((x) => x.id !== id), kv);
  for (const x of readSent<L>(s, kind, kv, now)) {
    let number: string | null = null;
    if (x.key) { try { number = await ask(x.key); } catch { out.waiting++; continue; } }
    // Another check may have settled it while this one was asking: then it is not ours to show.
    if (!readSent<L>(s, kind, kv, now).some((y) => y.id === x.id)) continue;
    if (x.key && number === null && now - x.draft.at < FRESH_MS) { out.waiting++; continue; }
    if (number !== null) { drop(x.id); if (number) out.recorded.push(number); continue; }
    if (out.restore) continue;
    out.restore = x.draft;
    drop(x.id);
  }
  return out;
}

/** One that turned out not to be recorded but cannot be shown now (something else is on the screen). */
export const keepSent = <L>(s: DraftShop, kind: TradeKind, d: TradeDraft<L>, kv = store()) =>
  writeSent(s, kind, [...readSent<L>(s, kind, kv, Date.now()), { id: `${Date.now()}-${++count}`, key: null, draft: d }], kv);
