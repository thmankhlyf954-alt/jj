// Stable idempotency keys for money operations.
//
// The real protection is on the server (operation_requests / journal idempotency keys with a
// request fingerprint). This module makes sure the client sends the SAME key when it retries
// the same operation — after a timeout, a dropped connection or an app restart — and a NEW key
// once the previous one succeeded. The pending key is kept in localStorage so a restart before
// the response arrives still retries with the original key and date.

export type KeyStore = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void; /** Names of everything stored (optional). */ keys?(): string[] };

const memory = new Map<string, string>();
const memoryStore: KeyStore = {
  getItem: (k) => memory.get(k) ?? null,
  setItem: (k, v) => { memory.set(k, v); },
  removeItem: (k) => { memory.delete(k); },
  keys: () => [...memory.keys()],
};

/**
 * The device's storage, with memory for what it cannot hold: when it is full, a key saved before is
 * still read from it, and a new one still lasts until the app is closed.
 */
function defaultStore(): KeyStore {
  let ls: Storage;
  try {
    if (typeof window === "undefined" || !window.localStorage) return memoryStore;
    ls = window.localStorage;
    void ls.length;
  } catch { return memoryStore; } // private mode or blocked storage
  return {
    getItem: (k) => memory.get(k) ?? ls.getItem(k),
    setItem: (k, v) => {
      try { ls.setItem(k, v); memory.delete(k); } catch { memory.set(k, v); }
    },
    removeItem: (k) => { memory.delete(k); ls.removeItem(k); },
    keys: () => {
      const out = new Set(memory.keys());
      for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k) out.add(k); }
      return [...out];
    },
  };
}

// A pending key only covers a prompt retry of the same submission. Longer windows risk a later,
// genuine identical operation being answered with the earlier result.
const MAX_AGE_MS = 15 * 60_000;
const PREFIX = "sama-op:";

/** Deterministic JSON: object keys sorted, bigint as decimal strings. */
export function canonical(value: unknown): string {
  if (typeof value === "bigint") return JSON.stringify(value.toString());
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

function randomId(): string {
  const c: Crypto | undefined = typeof crypto !== "undefined" ? crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const b = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

type Pending = { fp: string; key: string; date: string; at: number };

/**
 * Returns the key (and business date) to use for this operation. The same scope + payload
 * returns the same key and date until settleOperation() is called; a different payload in the
 * same scope starts a new operation.
 */
export function operationKey(
  scope: string, payload: unknown, prefix: string, today: string,
  store: KeyStore = defaultStore(), now = Date.now(),
): { key: string; date: string; reused: boolean } {
  const fp = canonical(payload);
  const slot = PREFIX + scope;
  try {
    const raw = store.getItem(slot);
    const p = raw ? (JSON.parse(raw) as Pending) : null;
    if (p && p.fp === fp && typeof p.key === "string" && typeof p.date === "string" && now - p.at < MAX_AGE_MS) {
      return { key: p.key, date: p.date, reused: true };
    }
  } catch { /* corrupt entry: start over */ }
  const next: Pending = { fp, key: `${prefix}-${randomId()}`, date: today, at: now };
  try { store.setItem(slot, JSON.stringify(next)); } catch { /* best effort */ }
  return { key: next.key, date: next.date, reused: false };
}

/** Is this very request (same scope and payload) waiting for its lost answer? */
export function isRetry(scope: string, payload: unknown, store: KeyStore = defaultStore(), now = Date.now()): boolean {
  try {
    const p = JSON.parse(store.getItem(PREFIX + scope) ?? "null") as Pending | null;
    return !!p && p.fp === canonical(payload) && typeof p.key === "string" && now - p.at < MAX_AGE_MS;
  } catch { return false; }
}

// After MAX_AGE_MS a kept key is not reused, but the server is asked about it first (up to a week).
const KEEP_MS = 7 * 24 * 60 * 60_000;

/** The key of an older attempt of this very request that was never answered; null if none. */
export function staleKey(scope: string, payload: unknown, store: KeyStore = defaultStore(), now = Date.now()): string | null {
  try {
    const p = JSON.parse(store.getItem(PREFIX + scope) ?? "null") as Pending | null;
    return p && p.fp === canonical(payload) && typeof p.key === "string" && now - p.at >= MAX_AGE_MS && now - p.at < KEEP_MS ? p.key : null;
  } catch { return null; }
}

/** The key last used in this scope and never answered, whatever its age (up to a week). */
export function lastKey(scope: string, store: KeyStore = defaultStore(), now = Date.now()): string | null {
  try {
    const p = JSON.parse(store.getItem(PREFIX + scope) ?? "null") as Pending | null;
    return p && typeof p.key === "string" && now - p.at < KEEP_MS ? p.key : null;
  } catch { return null; }
}

/** Pending (unconfirmed) operations whose scope starts with the given prefix. */
export function pendingOperations(scopePrefix: string, store: KeyStore = defaultStore(), now = Date.now()): Array<{ scope: string; key: string }> {
  const out: Array<{ scope: string; key: string }> = [];
  try {
    const ls = store as KeyStore & { length?: number; key?: (i: number) => string | null };
    const keys: string[] = [];
    if (store.keys) keys.push(...store.keys());
    else if (typeof ls.length === "number" && typeof ls.key === "function") {
      for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k) keys.push(k); }
    }
    for (const k of keys) {
      if (!k.startsWith(PREFIX + scopePrefix)) continue;
      const p = JSON.parse(store.getItem(k) ?? "null") as Pending | null;
      if (p && typeof p.key === "string" && now - p.at < KEEP_MS) out.push({ scope: k.slice(PREFIX.length), key: p.key });
      else store.removeItem(k);
    }
  } catch { /* best effort */ }
  return out;
}

/** Call after the server confirmed the operation, so the next identical operation is new. */
export function settleOperation(scope: string, store: KeyStore = defaultStore()): void {
  try { store.removeItem(PREFIX + scope); } catch { /* best effort */ }
}

/** True when the failure is a transport problem (no answer from the server), not a refusal. */
export function isNetworkError(message: string): boolean {
  return /failed to fetch|networkerror|network request failed|load failed|timeout|timed out|fetch failed|ECONN|ETIMEDOUT|ENOTFOUND|aborted/i.test(message);
}

/** The sign-in lapsed on the way: the request arrived without it, so nothing was recorded. Not a refusal of the operation. */
export function isSignInLapse(message: string): boolean {
  return /permission denied for (function|table|view|schema|relation)|jwt (expired|issued at future|is invalid)|invalid jwt/i.test(message);
}
