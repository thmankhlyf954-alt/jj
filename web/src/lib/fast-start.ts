// تشغيل سريع على أضعف إنترنت:
// - يفتح التطبيق فوراً من آخر بيانات محل محفوظة على هذا الجهاز لهذا المستخدم، ثم يتحقق منها
//   من الخادم في الخلفية (الخادم يبقى المرجع الوحيد للصلاحيات: RLS وفحوص الأدوار).
// - أرقام «اليوم» الأخيرة تظهر فوراً بدل «…» حتى تصل الأرقام الحديثة.
// - لكل طلب مهلة، فلا يبقى زر أو شاشة معلّقة بلا نهاية عند انقطاع الشبكة.
// كل ما يُحفظ هنا يُمسح عند تسجيل الخروج (clearDeviceCaches).

export type KV = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void; key(i: number): string | null; readonly length: number };

function store(): KV | null {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

export const CTX_KEY = "sama-ctx";
const TODAY_PREFIX = "sama-today:";
/** Device copies of shop data (not the unsent-sales queue, which must survive a sign-out). */
const CACHE_PREFIXES = [CTX_KEY, TODAY_PREFIX, "sama-cache:", "sama-boxes:"];

/** JSON that keeps bigint exactly: {"$b":"123"}. */
export function toJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? { $b: x.toString() } : x));
}
export function fromJson<T>(text: string): T {
  return JSON.parse(text, (_k, x) => (x && typeof x === "object" && typeof x.$b === "string" && /^-?\d+$/.test(x.$b) && Object.keys(x).length === 1 ? BigInt(x.$b) : x)) as T;
}

type SavedCtx = { userId?: string; orgId?: string; needsOrgChoice?: boolean; branchId?: string };

/** The last shop context of this user on this device, only if it was a complete, usable one. */
export function readSavedContext<T extends SavedCtx>(userId: string, kv: KV | null = store()): T | null {
  if (!userId) return null;
  try {
    const raw = kv?.getItem(CTX_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as T;
    if (!c || c.userId !== userId || !c.orgId || c.needsOrgChoice || !c.branchId) return null;
    return c;
  } catch { return null; }
}

export function saveContext(c: SavedCtx, kv: KV | null = store()): void {
  try { kv?.setItem(CTX_KEY, JSON.stringify(c)); } catch { /* storage is optional */ }
}

/** Same shop, branch, role and currency: a background check found nothing to change on screen. */
export function sameContext(a: unknown, b: unknown): boolean {
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

const todayKey = (orgId: string, userId: string, branchId: string, currency: string, day: string) =>
  `${TODAY_PREFIX}${orgId}:${userId}:${branchId}:${currency}:${day}`;

/** Last figures of today for this shop, user and branch; yesterday's are never shown as today's. */
export function readSavedToday<T>(orgId: string, userId: string, branchId: string, currency: string, day: string, kv: KV | null = store()): T | null {
  try {
    const raw = kv?.getItem(todayKey(orgId, userId, branchId, currency, day));
    return raw ? fromJson<T>(raw) : null;
  } catch { return null; }
}

export function saveToday(orgId: string, userId: string, branchId: string, currency: string, day: string, figures: unknown, kv: KV | null = store()): void {
  if (!kv) return;
  try {
    // Keep only the latest day: older copies are removed.
    for (let i = kv.length - 1; i >= 0; i--) {
      const k = kv.key(i);
      if (k?.startsWith(TODAY_PREFIX)) kv.removeItem(k);
    }
    kv.setItem(todayKey(orgId, userId, branchId, currency, day), toJson(figures));
  } catch { /* storage is optional */ }
}

/** On sign-out: removes every device copy of shop data (keeps the unsent-sales queue). */
export function clearDeviceCaches(kv: KV | null = store()): void {
  if (!kv) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < kv.length; i++) { const k = kv.key(i); if (k) keys.push(k); }
    for (const k of keys) if (CACHE_PREFIXES.some((p) => k === p || k.startsWith(p))) kv.removeItem(k);
  } catch { /* storage is optional */ }
}

type StoredSession = { user?: { id?: string }; refresh_token?: string; expires_at?: number };

/** The sign-in kept on this device, also when its hourly token has expired; null after a sign-out. */
export function storedSession<T extends StoredSession>(key: string, kv: KV | null = store()): T | null {
  try {
    const s = JSON.parse(kv?.getItem(key) ?? "null") as T | null;
    return s?.user?.id && s.refresh_token ? s : null;
  } catch { return null; }
}

/** How long an expired token may keep every request waiting for a new one on a dead connection. */
const RENEW_WAIT_MS = 10_000;

/**
 * getSession that never locks the shop. Once the token expires (an hour), the library first renews it
 * over the network, retrying for half a minute, and then says «no session»: without internet the app
 * showed the sign-in screen. Offline, the kept sign-in is the answer: requests fail at once and the
 * saved copies are used. The server still checks every token.
 */
export function sessionWithoutNetwork<R extends { data: { session: unknown }; error: unknown }>(real: () => Promise<R>, key: string, waitMs = RENEW_WAIT_MS, kv?: KV): () => Promise<R> {
  return async () => {
    const kept = storedSession(key, kv ?? store());
    if (!kept || (kept.expires_at ?? 0) * 1000 > Date.now() + 90_000) return real();
    const asKept = () => ({ data: { session: kept }, error: null }) as unknown as R;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return asKept();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<R>((ok) => { timer = setTimeout(() => ok(asKept()), waitMs); });
    try {
      const r = await Promise.race([real(), late]);
      // «No session» while the sign-in is still kept: the renewal failed for want of a connection. A
      // refused one is removed by the library.
      return !r.data.session && storedSession(key, kv ?? store()) ? asKept() : r;
    } finally { clearTimeout(timer); }
  };
}

/**
 * fetch with a time limit. A request that gets no answer in time is aborted with a "timeout"
 * error, which the money operations already treat as a lost connection (the key is kept, so a
 * retry is answered from the first attempt and never duplicated).
 */
export function fetchWithTimeout(ms: number | ((method: string) => number), base: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return (input, init) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    const limit = typeof ms === "number" ? ms : ms(method);
    const ctl = new AbortController();
    const outer = init?.signal;
    if (outer) {
      if (outer.aborted) ctl.abort(outer.reason);
      else outer.addEventListener("abort", () => ctl.abort(outer.reason), { once: true });
    }
    const timer = setTimeout(() => ctl.abort(new Error(`timeout after ${limit} ms`)), limit);
    return base(input, { ...init, signal: ctl.signal })
      .catch((e: unknown) => {
        if (ctl.signal.aborted && !outer?.aborted) throw new TypeError(`Network request timeout after ${limit} ms`);
        throw e;
      })
      .finally(() => clearTimeout(timer));
  };
}

// Answers of the database itself that only mean "not now": nothing was recorded (no connection or
// pool, shutting down, too slow, a lock, a deadlock). 53400 is the shop's plan limit: a refusal.
const TRY_AGAIN = /^(PGRST00\d|57014|57P0\d|53[0-3]\d\d|40001|40P01|55P03)$/;

// Functions that only read. A read that fails is shown as an error with another try, never as if the
// phone were offline: an old or empty copy would look like the shop's real figures.
const READS = /\/rpc\/(get_|list_|is_|session_|[a-z_]*_(context|signature|check)$|owner_(list|overview|sales|subscriptions))/;

/**
 * An answer from the gateway instead of the database (502, 504, 520, too many requests...) does not
 * tell whether the operation was recorded: it may have been, with its reply lost. It becomes a lost
 * connection, so money operations keep their key and the offline queue keeps waiting. A refusal of
 * the database carries its own code and passes through. Writes only.
 */
export function gatewayErrorsAsLost(base: typeof fetch): typeof fetch {
  return async (input, init) => {
    const res = await base(input, init);
    if (res.status < 500 && res.status !== 408 && res.status !== 429) return res;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method === "GET" || method === "HEAD" || !url.includes("/rest/v1/") || READS.test(url.split("?")[0])) return res;
    if (res.status >= 500) {
      const code = await res.clone().json().then((b: { code?: unknown } | null) => b?.code, () => undefined);
      if (typeof code === "string" && code && !TRY_AGAIN.test(code)) return res;
    }
    throw new TypeError(`network request failed (HTTP ${res.status})`);
  };
}
