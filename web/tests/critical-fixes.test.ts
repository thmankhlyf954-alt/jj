// المشاكل الحرجة: خطأ البوابة بعد حفظ العملية، القوائم الأطول من 1000 سطر، انتهاء الدخول أثناء
// المزامنة، الخروج دون إنترنت، امتلاء ذاكرة الهاتف، وصفحة التطبيق المحفوظة بعد تحديث.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// The real supabase-js where it is installed (locally, `npm ci` in web/). The CI job that runs these
// tests installs nothing, so there a small stand-in speaks the same HTTP to the same fetch.
const library = await import("@supabase/supabase-js").catch(() => null);
type Options = { global: { fetch: typeof fetch } };
function standIn(base: string, _key: string, { global: { fetch: net } }: Options) {
  const request = (path: string, init: RequestInit) => {
    const url = new URL(`${base}/rest/v1/${path}`);
    const q: Record<string, unknown> = {};
    const run = async () => {
      try {
        const res = await net(url.href, init);
        const text = await res.text();
        let body: unknown = null;
        try { body = text ? JSON.parse(text) : null; } catch { body = { message: text }; }
        return res.ok ? { data: body, error: null } : { data: null, error: (body ?? { message: "" }) as { message: string } };
      } catch (e) { return { data: null, error: { message: String(e) } }; }
    };
    const on = (f: (...a: never[]) => void) => (...a: never[]) => { f(...a); return self; };
    const set = (k: string, v: unknown) => url.searchParams.append(k, String(v));
    const self: unknown = new Proxy(q, { get: (_t, name) => {
      if (name === "then") { const p = run(); return p.then.bind(p); }
      if (name === "eq") return on((c: string, v: unknown) => set(c, `eq.${v}`));
      if (name === "range") return on((a: number, b: number) => { set("offset", a); set("limit", b - a + 1); });
      if (name === "limit") return on((n: number) => set("limit", n));
      return on(() => undefined);
    } });
    return self;
  };
  return {
    from: (table: string) => request(table, { method: "GET" }),
    rpc: (name: string, args: unknown) => request(`rpc/${name}`, { method: "POST", body: JSON.stringify(args) }),
  };
}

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
const { canCancel } = await import("../src/lib/activity.ts");
const { recordTrade, canKeepOffline, queueOfflineTrade, syncOutbox, listInventory, recordStockCount, loadDebtsOnline } = await import("../src/lib/shop.ts");

const ctx = {
  userId: "u1", email: "", orgId: "o1", orgName: "", role: "owner", currency: "SYP", decimals: 2, branchId: "b1",
  cashboxId: "cb1", planCode: "free", periodEnd: null, isPlatformOwner: false, orgs: [], branches: [],
} as unknown as import("../src/lib/shop.ts").ShopContext;
const P1 = "11111111-1111-1111-1111-111111111111";
const line = { productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 300n, pack: null } as never;
const box = outboxKey("o1", "u1");
type Call = { url: URL; key: string | undefined; body: Record<string, unknown>; auth: string };

/** The client over a stand-in for the network. */
function client(answer: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const net = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const c = { url, key: body.p_key as string | undefined, body, auth: new Headers(init?.headers).get("authorization") ?? "" };
    calls.push(c);
    return answer(c);
  }) as typeof fetch;
  const options = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: gatewayErrorsAsLost(net) } };
  const sb = library ? library.createClient("https://x.supabase.co", "anon", options) : standIn("https://x.supabase.co", "anon", options);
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

test("a lost count corrected to another number is checked against the live quantity", async () => {
  let qty = "10000", lost = true;
  const { sb, calls } = client(({ url, body }) => {
    if (url.pathname.endsWith("v_stock_on_hand")) return json([{ product_id: "p", branch_id: "b1", qty_milli: qty }]);
    qty = String(BigInt(qty) + BigInt(body.p_delta_qty_milli as string));
    return lost ? new Response("", { status: 502 }) : json({});
  });
  const item = { id: "p", qtyMilli: 10000n } as never;
  await assert.rejects(recordStockCount(sb, ctx, item, 7000n, 10n), /انقطع/);
  lost = false;
  await assert.rejects(recordStockCount(sb, ctx, item, 6000n, 10n), /تغيّرت كمية/);
  assert.equal(qty, "7000");
  assert.equal(calls.filter((c) => c.url.pathname.includes("record_inventory_adjustment")).length, 1);
});

test("a sign-in that lapses on the retry of a lost operation keeps its key", async () => {
  let reply = () => new Response("", { status: 502 });
  const { sb, calls } = client(() => reply());
  const go = () => recordTrade(sb, ctx, "sales", [line], 300n, null).catch(() => undefined);
  await go();
  reply = () => json({ code: "PGRST303", message: "JWT expired" }, 401);
  await go();
  reply = () => json({ code: "42501", message: "permission denied for function record_shop_trade" }, 401);
  await go();
  reply = () => json({ invoice_id: "i", number: "S1", replayed: true });
  await go();
  const keys = calls.filter((c) => c.url.pathname.endsWith("record_shop_trade")).map((c) => c.key);
  assert.ok(keys.length >= 4 && new Set(keys).size === 1, `one key: ${keys}`);
});

test("the plan's member limit is a refusal, not a lost connection", async () => {
  const { sb } = client(() => json({ code: "53400", message: "member limit of the plan reached" }, 500));
  const r = await (sb as unknown as { rpc(n: string, a: object): Promise<{ error: { message: string } }> }).rpc("add_member", {});
  assert.match(r.error.message, /member limit/);
});

test("an operation the server never decides on lets the others pass, except the same person's", async () => {
  const stuck = { op: "trade", key: "k1", orgId: "o1", branchId: "b1", currency: "SYP", date: "2026-12-22", createdAt: 1, status: "pending", attempts: 0, kind: "sales", contactId: "c1", cashboxId: "cb1", lines: [{ product_id: P1, name: "A", qty_milli: "1000", unit_minor: "300" }], paidMinor: "0", totalMinor: "300" };
  const { lines: _l, paidMinor: _p, totalMinor: _t, kind: _k, ...rest } = stuck;
  void [_l, _p, _t, _k];
  data.set(box, JSON.stringify([stuck,
    { ...rest, op: "payment", key: "k2", createdAt: 2, side: "receivable", amountMinor: "300", contactName: "c" },
    { ...rest, op: "expense", key: "k3", createdAt: 3, amountMinor: "5", memo: "m" }]));
  const { sb, calls } = client(({ url }) => (url.pathname.endsWith("record_shop_trade") ? json({ code: "57014", message: "canceling statement due to statement timeout" }, 500) : json("ok")));
  for (let i = 0; i < 4; i++) await syncOutbox(signedIn(sb, "u1"), ctx);
  assert.equal(readOutbox(box).length, 3, "waits first");
  await syncOutbox(signedIn(sb, "u1"), ctx);
  const left = readOutbox(box);
  assert.deepEqual(left.map((s) => [s.key, s.status]), [["k1", "pending"], ["k2", "pending"]]);
  assert.match(left[0].error ?? "", /HTTP 500/);
  assert.equal(calls.some((c) => c.key === "k2" && c.url.pathname.endsWith("post_contact_payment")), false);
});

test("a sale of an item never passes the waiting purchase of it, and offline tries do not count", async () => {
  const common = { orgId: "o1", branchId: "b1", currency: "SYP", date: "2026-12-22", status: "pending", attempts: 9 };
  const trade = (key: string, createdAt: number, kind: string, l: object) => ({ ...common, op: "trade", key, createdAt, kind, contactId: null, cashboxId: "cb1", lines: [{ qty_milli: "1000", unit_minor: "300", ...l }], paidMinor: "300", totalMinor: "300" });
  data.set(box, JSON.stringify([trade("buy", 1, "purchase", { product_id: P1, name: "Tea" }), trade("sell", 2, "sales", { product_id: "", name: "tea" }), trade("other", 3, "sales", { product_id: "22222222-2222-2222-2222-222222222222", name: "Salt" })]));
  const { sb } = client(({ url, key }) => (!url.pathname.endsWith("record_shop_trade") ? json([]) : key === "buy" ? new Response("", { status: 502 }) : json({ invoice_id: "i" })));
  await syncOutbox(signedIn(sb, "u1"), ctx);
  assert.equal(readOutbox(box).length, 3, "one answer after many offline tries steps over nothing");
  for (let i = 0; i < 4; i++) await syncOutbox(signedIn(sb, "u1"), ctx);
  assert.deepEqual(readOutbox(box).map((s) => s.key), ["buy", "sell"]);
});

test("the payment of someone added offline waits for the held sale under the other id", async () => {
  const { flushOutbox } = await import("../src/lib/outbox.ts");
  const base = { orgId: "o1", branchId: "b1", currency: "SYP", date: "2026-12-22", status: "pending", attempts: 5, undecided: 4, cashboxId: "cb1" };
  const sent: string[] = [];
  const { left } = await flushOutbox([
    { ...base, op: "trade", key: "t", createdAt: 1, kind: "sales", contactId: "local-1", lines: [], paidMinor: "0", totalMinor: "1" },
    { ...base, op: "payment", key: "p", createdAt: 2, contactId: "c-real", contactName: "", side: "receivable", amountMinor: "1" },
  ] as never, async (s) => { sent.push(s.key); return { ok: false, network: true, answered: true, message: "x" }; });
  assert.deepEqual([sent, left.length], [["t"], 2]);
});

test("a second count with the same difference is a new count", async () => {
  let qty = "10000", lost = true;
  const { sb, calls } = client(({ url }) => {
    if (url.pathname.endsWith("v_stock_on_hand")) return json([{ product_id: "p", branch_id: "b1", qty_milli: qty }]);
    return lost ? new Response("", { status: 502 }) : json({});
  });
  await assert.rejects(recordStockCount(sb, ctx, { id: "p", qtyMilli: 10000n } as never, 7000n, 10n), /انقطع/);
  qty = "7000"; lost = false;
  await recordStockCount(sb, ctx, { id: "p", qtyMilli: 7000n } as never, 4000n, 10n);
  assert.equal(new Set(calls.filter((c) => c.key).map((c) => c.key)).size, 2);
});

test("a queued sale refused for its date can be recorded today under the same key", async () => {
  const { refusedForItsDate, retryDated } = await import("../src/lib/outbox.ts");
  queueOfflineTrade(ctx, "sales", [line], 300n, null);
  data.set(box, JSON.stringify(readOutbox(box).map((s) => ({ ...s, date: "2026-12-01" }))));
  for (const message of ["books are closed through 2026-12-31", "the date is in the future"]) {
    let closed = true;
    const { sb, calls } = client(() => (closed ? json({ code: "55000", message }, 400) : json({ invoice_id: "i", number: "S1" })));
    await syncOutbox(signedIn(sb, "u1"), ctx);
    const [refused] = readOutbox(box);
    assert.equal(refusedForItsDate(refused), true, refused.error);
    data.set(box, JSON.stringify(retryDated(readOutbox(box), refused.key, "2027-01-01")));
    assert.deepEqual(readOutbox(box).map((s) => [s.key, s.date, s.status]), [[refused.key, "2027-01-01", "pending"]]);
    if (message.startsWith("books")) continue;
    closed = false;
    await syncOutbox(signedIn(sb, "u1"), ctx);
    assert.equal(readOutbox(box).length, 0);
    assert.equal(calls.at(-1)?.body.p_issue_date, "2027-01-01");
  }
});

test("an expired sign-in does not lock the shop without a connection", async () => {
  const { sessionWithoutNetwork } = await import("../src/lib/fast-start.ts");
  const keep = (expires: number) => data.set("sb-x-auth-token", JSON.stringify({ user: { id: "u1" }, refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + expires }));
  const none = { data: { session: null }, error: null };
  const user = (r: { data: { session: unknown } }) => (r.data.session as { user: { id: string } } | null)?.user.id ?? null;
  keep(-3600);
  assert.equal(user(await sessionWithoutNetwork(async () => none, "sb-x-auth-token")()), "u1", "the renewal failed, the sign-in is kept");
  assert.equal(user(await sessionWithoutNetwork(() => new Promise(() => {}), "sb-x-auth-token", 20)()), "u1", "a dead connection is not waited for");
  assert.equal(user(await sessionWithoutNetwork(async () => { data.delete("sb-x-auth-token"); return none; }, "sb-x-auth-token")()), null, "a refused sign-in is a sign-out");
  keep(3600);
  assert.equal(user(await sessionWithoutNetwork(async () => ({ data: { session: { user: { id: "fresh" } } }, error: null }), "sb-x-auth-token")()), "fresh");
});

test("a kilo and a quarter is never 1,250 kilos", async () => {
  const { parseQty, parseMinor } = await import("../src/lib/money.ts");
  assert.equal(parseQty("1.25"), 1250n);
  assert.equal(parseQty("١٫٢٥"), 1250n);
  for (const t of ["1,250", "0,500", "1,5", "2."]) assert.throws(() => parseQty(t), t);
  assert.throws(() => parseMinor("0,500", 2));
  assert.equal(parseMinor("1,250", 2), 125000n);
});

test("a new item whose reply was lost is saved again under the same key", async () => {
  const { saveProduct } = await import("../src/lib/shop.ts");
  let lost = true;
  const { sb, calls } = client(() => (lost ? new Response("", { status: 502 }) : json("item-1")));
  const p = { id: null, name: "Tea", sku: "", category: "", unit: "unit", priceMinor: 5n, costMinor: 1n, trackStock: true, minQtyMilli: null } as never;
  await assert.rejects(saveProduct(sb, ctx, p), /انقطع/);
  lost = false;
  let saved = "";
  await saveProduct(sb, ctx, p, (id) => { saved = id; });
  assert.equal(saved, "item-1");
  assert.equal(new Set(calls.filter((c) => c.url.pathname.endsWith("save_product")).map((c) => c.key)).size, 1);
});

test("the same request long after a lost reply asks the server before it is sent again", async () => {
  const slot = "sama-op:u1:trade:o1:sales";
  const { sb } = client(() => new Response("", { status: 502 }));
  await recordTrade(sb, ctx, "sales", [line], 300n, null).catch(() => undefined);
  const old = JSON.parse(data.get(slot)!) as { key: string; at: number };
  const age = () => data.set(slot, JSON.stringify({ ...old, at: Date.now() - 3_600_000 }));
  for (const recorded of [true, false]) {
    age();
    const c = client(({ url }) => json(url.pathname.endsWith("get_operation_result") ? (recorded ? { number: "S1" } : null) : { invoice_id: "i", number: "S2" }));
    const r = await recordTrade(c.sb, ctx, "sales", [line], 300n, null).then(() => "sent", (e: Error) => e.message);
    const asked = c.calls.find((x) => x.url.pathname.endsWith("get_operation_result"));
    assert.equal(asked?.key, old.key);
    if (recorded) assert.match(r, /سُجّلت فعلاً/); else assert.equal(r, "sent");
    assert.equal(c.calls.some((x) => x.url.pathname.endsWith("record_shop_trade")), !recorded);
  }
});

test("a shop is never opened without its branch because one read failed", async () => {
  const { loadContext } = await import("../src/lib/shop.ts");
  const { sb } = client(({ url }) => {
    const t = url.pathname.split("/").pop();
    if (t === "branches") return json({ message: "canceling statement due to statement timeout", code: "57014" }, 500);
    return json(t === "memberships" ? [{ org_id: "o1", role: "owner", organizations: { name: "n", base_currency: "SYP", default_currency: null } }] : t === "is_platform_owner" ? false : []);
  });
  const signed = { from: (sb as { from: unknown }).from.bind(sb), rpc: (sb as { rpc: { bind(x: unknown): unknown } }).rpc.bind(sb), auth: { getUser: async () => ({ data: { user: { id: "u1", email: "e" } }, error: null }) } } as never;
  await assert.rejects(loadContext(signed), /تعذر تحميل بيانات المحل/);
});

test("a row pushed onto the next page counts once", async () => {
  let table = Array.from({ length: 1500 }, (_, i) => ({ product_id: many[i + 1], branch_id: "b1" }));
  const { data: rows } = await allRows(async (from, to) => {
    const got = table.slice(from, to + 1);
    if (from === 0) table = [{ product_id: many[0], branch_id: "b1" }, ...table];
    return { data: got, error: null };
  });
  assert.equal(rows?.length, 1500);
});

test("a till shortage has no cancel button", () => {
  const a = { kind: "expense", id: "x", voided: false, party: "عجز صندوق المحل" } as never;
  assert.equal(canCancel(a), false);
  assert.equal(canCancel({ ...(a as object), party: "كهرباء" } as never), true);
});

test("making room starts with other shops and ends with this shop's items", () => {
  data.set("sama-cache:products:o1:SYP", "x".repeat(5000));
  data.set("sama-cache:products:other:SYP", "y".repeat(900));
  room = used() + 60;
  queueOfflineTrade(ctx, "sales", [line], 300n, null);
  assert.equal(readOutbox(box).length, 1);
  assert.equal(data.has("sama-cache:products:o1:SYP"), true);
  assert.equal(data.has("sama-cache:products:other:SYP"), false);
});

test("full storage: the unsent sale is kept and saved copies make room", async () => {
  data.set("sama-cache:balances:o1:SYP", "x".repeat(5000));
  data.set("sama-cache:customers:o1:SYP", "y".repeat(50));
  room = used() + 60;
  queueOfflineTrade(ctx, "sales", [line], 300n, null);
  assert.equal(readOutbox(box).length, 1);
  assert.equal(data.has("sama-cache:balances:o1:SYP"), false);
  assert.equal(data.has("sama-cache:customers:o1:SYP"), true, "only as much as needed");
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
  assert.match(src.slice(src.indexOf("function signOutClean"), src.indexOf("function signOutClean") + 1300), /signOut\(\{ scope: "local" \}\)/);
  if (!library) return;
  const kv = new Map<string, string>([["sb-x-auth-token", JSON.stringify({ access_token: "a.b.c", refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: "bearer", user: { id: "u1" } })]]);
  const sb = library.createClient("https://x.supabase.co", "anon", {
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
