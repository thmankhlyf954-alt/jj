// المشاكل الحرجة: خطأ البوابة بعد حفظ العملية، القوائم الأطول من 1000 سطر، انتهاء الدخول أثناء
// المزامنة، الخروج دون إنترنت، امتلاء ذاكرة الهاتف، وصفحة التطبيق المحفوظة بعد تحديث.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createClient } from "@supabase/supabase-js";

const data = new Map<string, string>();
let room = Infinity;
const used = () => [...data].reduce((n, [k, v]) => n + k.length + v.length, 0);
const ls = {
  getItem: (k: string) => data.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (used() - (data.get(k)?.length ?? -k.length) + v.length > room) throw new DOMException("full", "QuotaExceededError");
    data.set(k, String(v));
  },
  removeItem: (k: string) => void data.delete(k),
  key: (i: number) => [...data.keys()][i] ?? null,
  get length() { return data.size; },
};
const g = globalThis as Record<string, unknown>;
g.localStorage = ls;
g.window = Object.assign(new EventTarget(), { localStorage: ls });

const { gatewayErrorsAsLost } = await import("../src/lib/fast-start.ts");
const { operationKey, settleOperation, pendingOperations } = await import("../src/lib/op-key.ts");
const { outboxKey, readOutbox } = await import("../src/lib/outbox.ts");
const { allRows } = await import("../src/lib/all-rows.ts");
const { recordTrade, canKeepOffline, queueOfflineTrade, syncOutbox, listInventory, recordStockCount, loadDebtsOnline } = await import("../src/lib/shop.ts");

const ctx = {
  userId: "u1", email: "", orgId: "o1", orgName: "", role: "owner", currency: "SYP", decimals: 2, branchId: "b1",
  cashboxId: "cb1", planCode: "free", periodEnd: null, isPlatformOwner: false, orgs: [], branches: [],
} as unknown as import("../src/lib/shop.ts").ShopContext;
const P1 = "11111111-1111-1111-1111-111111111111";
const line = { productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 300n, pack: null } as never;
const box = outboxKey("o1", "u1");
type Call = { url: URL; key: string | undefined; body: Record<string, unknown>; auth: string };

/** The real supabase-js over a stand-in for the network. */
function client(answer: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const net = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const c = { url, key: body.p_key as string | undefined, body, auth: new Headers(init?.headers).get("authorization") ?? "" };
    calls.push(c);
    return answer(c);
  }) as typeof fetch;
  const sb = createClient("https://x.supabase.co", "anon", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: gatewayErrorsAsLost(net) } });
  return { sb: sb as never, calls };
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
const signedIn = (sb: never, user: string | null) => ({ from: (sb as { from: unknown }).from.bind(sb), rpc: (sb as { rpc: { bind(x: unknown): unknown } }).rpc.bind(sb),
  auth: { getSession: async () => ({ data: { session: user ? { user: { id: user } } : null }, error: null }) } }) as never;

beforeEach(() => { data.clear(); room = Infinity; settleOperation("u1:trade:o1:sales"); });

for (const [status, body] of [[502, "<html>502 Bad Gateway</html>"], [503, ""], [504, "The upstream server is timing out"], [520, "error code: 520"], [429, "{\"message\":\"slow down\"}"], [408, ""]] as const) {
  test(`a sale answered with ${status} by the gateway is retried with the same key`, async () => {
    let lost = true;
    const { sb, calls } = client(() => (lost ? new Response(body, { status }) : json({ invoice_id: "i", number: "S1", replayed: true })));
    const err = await recordTrade(sb, ctx, "sales", [line], 300n, null).then(() => null, (e: unknown) => e);
    assert.ok(err && canKeepOffline(err), "treated as a lost reply, so it may also be kept on the device");
    lost = false;
    await recordTrade(sb, ctx, "sales", [line], 300n, null);
    const keys = calls.filter((c) => c.url.pathname.endsWith("record_shop_trade")).map((c) => c.key);
    assert.ok(keys.length >= 2 && new Set(keys).size === 1, `one key: ${keys}`);
  });
}

test("a refusal of the database is still a refusal, also when it comes as a 500", async () => {
  const { sb, calls } = client(() => json({ code: "55000", message: "books are closed" }, 500));
  const err = await recordTrade(sb, ctx, "sales", [line], 300n, null).then(() => null, (e: unknown) => e);
  assert.equal(canKeepOffline(err), false);
  await recordTrade(sb, ctx, "sales", [line], 300n, null).catch(() => undefined);
  const keys = calls.filter((c) => c.key).map((c) => c.key);
  assert.equal(new Set(keys).size, keys.length, "the next attempt is a new operation");
});

test("a deadlock or a full pool is not a refusal", async () => {
  for (const code of ["40P01", "PGRST003", "57014", "53300"]) {
    const { sb } = client(() => json({ code, message: "x" }, 500));
    const err = await recordTrade(sb, ctx, "sales", [line], 300n, null).then(() => null, (e: unknown) => e);
    assert.ok(canKeepOffline(err), code);
  }
});

test("a read that fails is an error, not an offline phone: no empty shop, no old figures passed off", async () => {
  const { sb } = client(() => new Response("", { status: 503 }));
  const err = await listInventory(sb, ctx).then(() => null, (e: unknown) => e);
  assert.ok(err);
  assert.equal(canKeepOffline(err), false);
  await assert.rejects(loadDebtsOnline(sb, ctx));
});

test("a passing failure or a lapsed sign-in never marks a queued sale as refused", async () => {
  queueOfflineTrade(ctx, "sales", [line], 300n, null);
  let reply = () => new Response("", { status: 503 });
  const { sb, calls } = client(() => reply());
  await syncOutbox(signedIn(sb, "u1"), ctx);
  assert.equal(readOutbox(box)[0].status, "pending");
  reply = () => json({ code: "42501", message: "permission denied for function record_shop_trade" }, 401);
  await syncOutbox(signedIn(sb, "u1"), ctx);
  assert.equal(readOutbox(box)[0].status, "pending", "the server got the request without the sign-in");
  const before = calls.length;
  await syncOutbox(signedIn(sb, null), ctx);
  await syncOutbox(signedIn(sb, "somebody-else"), ctx);
  assert.equal(calls.length, before, "nothing is sent without this user's sign-in");
  reply = () => json({ code: "42501", message: "forbidden" }, 403);
  await syncOutbox(signedIn(sb, "u1"), ctx);
  assert.equal(readOutbox(box)[0].status, "failed", "a real refusal is shown");
});

/** A server that answers with 1,000 rows at most, like the real one. */
function big(tables: Record<string, Array<Record<string, unknown>>>) {
  return client(({ url }) => {
    const name = url.pathname.split("/").pop()!;
    let rows = tables[name];
    if (!rows) return json(name.startsWith("list_") ? [] : {});
    const only = url.searchParams.get("product_id");
    if (only) rows = rows.filter((r) => `eq.${r.product_id}` === only);
    const from = Number(url.searchParams.get("offset") ?? 0), limit = Math.min(Number(url.searchParams.get("limit") ?? 1000), 1000);
    return json(rows.slice(from, from + limit));
  });
}
const many = Array.from({ length: 2500 }, (_, i) => `p${String(i).padStart(5, "0")}`);

test("more than 1,000 items: all are listed with their real quantity", async () => {
  const stock = many.flatMap((id) => ["b1", "b2", "b3"].map((b) => ({ product_id: id, branch_id: b, qty_milli: "10000", value_minor: "100" })));
  const { sb } = big({ v_products_safe: many.map((id) => ({ id, sku: id, name: id, price_minor: "1", cost_minor: "1", track_stock: true, currency: "SYP" })), v_stock_value_by_branch: stock, v_stock_on_hand: stock });
  const list = await listInventory(sb, ctx);
  assert.equal(list.length, 2500);
  assert.equal(list.filter((p) => p.qtyMilli !== 10000n).length, 0);
});

test("more than 1,000 debts: the total is the whole total", async () => {
  const { sb } = big({ v_contact_balances: many.map((id) => ({ contact_id: id, name: id, phone: null, account_side: "receivable", currency: "SYP", balance_minor: "100" })) });
  assert.equal((await loadDebtsOnline(sb, ctx)).rows.reduce((t, r) => t + r.amount, 0n), 250_000n);
});

test("a page that fails is an error, never a shorter list", async () => {
  let n = 0;
  const r = await allRows(async (from) => (n++ ? { data: null, error: { message: "x" } } : { data: Array.from({ length: 1000 }, (_, i) => from + i), error: null }));
  assert.equal(r.data, null);
  assert.equal(r.error?.message, "x");
});

test("a stock count is refused when the quantity moved since the list was read, but a lost one is retried", async () => {
  let qty = "5000", lost = false;
  const { sb, calls } = client(({ url }) => {
    if (url.pathname.endsWith("v_stock_on_hand")) return json([{ product_id: "p", branch_id: "b1", qty_milli: qty }, { product_id: "p", branch_id: "b2", qty_milli: "7000" }]);
    qty = "9000";
    return lost ? new Response("", { status: 502 }) : json({});
  });
  const item = { id: "p", qtyMilli: 6000n } as never;
  await assert.rejects(recordStockCount(sb, ctx, item, 9000n, 10n), /تغيّرت كمية/);
  assert.equal(calls.some((c) => c.url.pathname.includes("record_inventory_adjustment")), false);
  lost = true;
  const seen = { id: "p", qtyMilli: 5000n } as never;
  await assert.rejects(recordStockCount(sb, ctx, seen, 9000n, 10n), /انقطع/);
  lost = false;
  await recordStockCount(sb, ctx, seen, 9000n, 10n); // the quantity is already 9000: same key
  const keys = calls.filter((c) => c.url.pathname.includes("record_inventory_adjustment")).map((c) => c.key);
  assert.equal(new Set(keys).size, 1);
});

test("full storage: the unsent sale is kept and saved copies make room", async () => {
  data.set("sama-cache:products:o1", "x".repeat(5000));
  data.set("sama-cache:small", "y".repeat(50));
  room = used() + 60;
  queueOfflineTrade(ctx, "sales", [line], 300n, null);
  assert.equal(readOutbox(box).length, 1);
  assert.equal(data.has("sama-cache:products:o1"), false);
  assert.equal(data.has("sama-cache:small"), true, "only as much as needed");
});

test("full storage after a lost reply: the retry still has the first key", async () => {
  const { sb, calls } = client(() => new Response("", { status: 502 }));
  await recordTrade(sb, ctx, "sales", [line], 300n, null).catch(() => undefined);
  room = used(); // nothing more fits, and there is nothing to clear
  assert.throws(() => queueOfflineTrade(ctx, "sales", [line], 300n, null));
  await recordTrade(sb, ctx, "sales", [line], 300n, null).catch(() => undefined);
  const keys = calls.filter((c) => c.url.pathname.endsWith("record_shop_trade")).map((c) => c.key);
  assert.equal(new Set(keys).size, 1);
});

test("a key that does not fit in the storage lasts until the app is closed", () => {
  room = 0;
  const a = operationKey("u1:x", { a: 1 }, "k", "2026-12-22");
  assert.equal(operationKey("u1:x", { a: 1 }, "k", "2026-12-22").key, a.key);
  assert.equal(pendingOperations("u1:x").length, 1);
  settleOperation("u1:x");
  assert.equal(pendingOperations("u1:x").length, 0);
});

test("signing out without a connection signs out", async () => {
  const src = readFileSync(new URL("../src/components/shop/ShopApp.tsx", import.meta.url), "utf8");
  assert.match(src.slice(src.indexOf("function signOutClean"), src.indexOf("function signOutClean") + 500), /signOut\(\{ scope: "local" \}\)/);
  const kv = new Map<string, string>([["sb-x-auth-token", JSON.stringify({ access_token: "a.b.c", refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: "bearer", user: { id: "u1" } })]]);
  const sb = createClient("https://x.supabase.co", "anon", {
    auth: { persistSession: true, autoRefreshToken: false, storage: { getItem: (k) => kv.get(k) ?? null, setItem: (k, v) => void kv.set(k, v), removeItem: (k) => void kv.delete(k) } },
    global: { fetch: async () => { throw new TypeError("Failed to fetch"); } },
  });
  assert.equal((await sb.auth.getSession()).data.session?.user.id, "u1");
  await sb.auth.signOut({ scope: "local" });
  assert.equal(kv.has("sb-x-auth-token"), false);
  assert.equal((await sb.auth.getSession()).data.session, null);
});

/* ---------- the kept app page (public/sw.js) ---------- */
function worker(net: (path: string) => Promise<Response> | Response) {
  const store = new Map<string, Response>();
  const pathOf = (r: unknown) => new URL(typeof r === "string" ? r : (r as Request).url, "https://s.app").pathname;
  const cache = {
    match: async (r: unknown) => store.get(pathOf(r))?.clone(), put: async (r: unknown, v: Response) => void store.set(pathOf(r), v),
    addAll: async () => undefined,
  };
  const on: Record<string, (e: unknown) => void> = {};
  const self = { registration: { scope: "https://s.app/jj/" }, location: { origin: "https://s.app" }, addEventListener: (n: string, f: (e: unknown) => void) => { on[n] = f; }, skipWaiting() {}, clients: { claim() {} } };
  vm.runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), {
    self, URL, Response, Promise, Set, setTimeout: (f: () => void) => setTimeout(f, 20), caches: { open: async () => cache, keys: async () => [], delete: async () => true },
    fetch: async (r: unknown) => { const res = await net(pathOf(r)); if (!Object.hasOwn(res, "type")) Object.defineProperty(res, "type", { value: "basic" }); const c = res.clone.bind(res); res.clone = () => Object.defineProperty(c(), "type", { value: "basic" }); return res; },
  });
  const open = async () => {
    const waits: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    on.fetch({ request: { method: "GET", mode: "navigate", url: "https://s.app/jj/" }, respondWith: (p: Promise<Response>) => { answer = p; }, waitUntil: (p: Promise<unknown>) => void waits.push(p) });
    const text = await (await answer!).text();
    await Promise.all(waits);
    return text;
  };
  return { store, open };
}
const page = (v: string) => `<script src="/jj/_next/static/chunks/${v}.js"></script><script>self.__next_f.push([1,"static/chunks/${v}-lazy.js\\"]")</script>`;

test("after an update the new page is kept only together with its scripts", async () => {
  let version = "one", scripts = true, online = true;
  const w = worker((path) => {
    if (!online) throw new TypeError("Failed to fetch");
    if (path === "/jj/") return new Response(page(version));
    return scripts ? new Response(`js ${path}`) : new Response("", { status: 503 });
  });
  await w.open();
  assert.ok(w.store.has("/jj/_next/static/chunks/one.js") && w.store.has("/jj/_next/static/chunks/one-lazy.js"));
  version = "two"; scripts = false;
  await w.open();
  online = false;
  assert.equal(await w.open(), page("one"), "the page whose scripts are here");
  online = true; scripts = true;
  await w.open();
  online = false;
  assert.equal(await w.open(), page("two"));
  assert.ok(w.store.has("/jj/_next/static/chunks/two.js"));
});
