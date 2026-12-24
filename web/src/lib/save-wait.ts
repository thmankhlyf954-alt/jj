// How long the counter waits for the server before an operation is kept on the phone. Only for
// operations the screen then puts in the queue: the queued copy takes over the same key, so if the
// first one did arrive it is answered from it, never recorded twice. The queue itself keeps the long
// limit (supabase.ts), so a slow line still delivers.
import { isNetworkError } from "./op-key.ts";

export const SAVE_WAIT_MS = 10_000;
/** Right after the line did not answer: the next customer is not made to wait as long again. */
export const NEXT_WAIT_MS = 4_000;
const REMEMBER_MS = 2 * 60_000;
let lostAt = -Infinity;

/** The signal that ends the wait. Its reason reads as a lost connection (isNetworkError). */
export function saveWait(now = Date.now()): AbortSignal {
  const ms = now - lostAt < REMEMBER_MS ? NEXT_WAIT_MS : SAVE_WAIT_MS;
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(new TypeError(`Network request timeout after ${ms} ms`)), ms);
  return ctl.signal;
}
/** Called with the outcome of the save: whether the wait ran out. */
export function savedInTime(ok: boolean, now = Date.now()): void { lostAt = ok ? -Infinity : now; }

type Cuttable<T> = PromiseLike<T> & { abortSignal?: (s: AbortSignal) => PromiseLike<T> };
/** The request, given up when the wait is over (when there is one). */
export const within = <T>(q: PromiseLike<T>, wait?: AbortSignal): PromiseLike<T> => {
  const c = q as Cuttable<T>;
  if (!wait || typeof c.abortSignal !== "function") return q;
  return c.abortSignal(wait).then((r) => {
    // Any answer, a refusal too, means that the line works.
    if (wait.aborted) savedInTime(false); else if (!isNetworkError((r as { error?: { message?: string } | null })?.error?.message ?? "")) savedInTime(true);
    return r;
  }, (e: unknown) => { if (wait.aborted) savedInTime(false); throw e; });
};
/** Waits for work that must go on by itself; false when the wait ended first. */
export async function finishesWithin(work: Promise<unknown>, wait?: AbortSignal): Promise<boolean> {
  if (!wait) { await work; return true; }
  if (wait.aborted) return false;
  return Promise.race([work.then(() => true), new Promise<boolean>((no) => wait.addEventListener("abort", () => no(false), { once: true }))]);
}
