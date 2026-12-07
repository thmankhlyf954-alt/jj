// Reads that keep working without a connection: the last answer of each screen's first page is
// kept on the device (under sama-cache:, so it is removed at sign-out), and when the server cannot
// be reached that copy is shown instead of an error. Money operations never use this: they are
// queued (outbox.ts) and always confirmed by the server.
import { isNetworkError } from "./op-key.ts";

type KV = { getItem(k: string): string | null; setItem(k: string, v: string): void };
type Res = { data: unknown; error: { message: string } | null };

const PREFIX = "sama-cache:read:";

function store(): KV | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

export function readCopyKey(kind: string, ...parts: string[]): string {
  return `${PREFIX}${kind}:${parts.join(":")}`;
}

/** Runs a read; saves its answer; on a lost connection answers from the saved copy (saved: true). */
export async function withCopy(key: string, run: () => PromiseLike<Res>, kv: KV | null = store()): Promise<Res & { saved: boolean }> {
  let res: Res;
  try { res = await run(); }
  catch (e) { res = { data: null, error: { message: e instanceof Error ? e.message : String(e) } }; }
  if (!res.error) {
    try { kv?.setItem(key, JSON.stringify(res.data ?? null)); } catch { /* storage full: the copy is optional */ }
    return { ...res, saved: false };
  }
  if (isNetworkError(res.error.message)) {
    try {
      const raw = kv?.getItem(key);
      if (raw != null) return { data: JSON.parse(raw), error: null, saved: true };
    } catch { /* damaged copy: report the error */ }
  }
  return { ...res, saved: false };
}

/** True when the device says it has no connection (the browser or the phone). */
export function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}
