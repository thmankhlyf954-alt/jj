// ضياع رد المزامنة: عملية سجّلها الخادم ولم يصل ردّه لا تُحسب مرتين في الأرقام المعروضة.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const data = new Map<string, string>();
const ls = {
  getItem: (k: string) => data.get(k) ?? null,
  setItem: (k: string, v: string) => void data.set(k, String(v)),
  removeItem: (k: string) => void data.delete(k),
  key: (i: number) => [...data.keys()][i] ?? null,
  get length() { return data.size; },
};
const g = globalThis as Record<string, unknown>;
g.localStorage = ls;
g.window = Object.assign(new EventTarget(), { localStorage: ls });

const { outboxKey, readOutbox } = await import("../src/lib/outbox.ts");
const shop = await import("../src/lib/shop.ts");
const { applyQueued, listBalances, listProducts, loadBalancesCopy, loadCashBook, loadDebtsOnline, offlineBalances, queueOfflineContact, queueOfflineExpense, queueOfflinePayment, queueOfflineTrade, queuedNow, saveBalancesCopy, settleBalance, syncOutbox } = shop;

const ctx = {
  userId: "u1", email: "", orgId: "o1", orgName: "", role: "owner", currency: "SYP", decimals: 2, branchId: "b1",
  cashboxId: "cb1", planCode: "free", periodEnd: null, isPlatformOwner: false, orgs: [], branches: [],
} as unknown as import("../src/lib/shop.ts").ShopContext;
const box = outboxKey("o1", "u1");
const P1 = "11111111-1111-1111-1111-111111111111", C1 = "c1";

/**
 * A small server: records each key once. `lose` drops the reply after recording; `down` fails the
 * requests it matches before they arrive.
 */
function server() {
  const s = {
    debt: 1000n, stock: 5000n, cash: 0n, keys: new Map<string, string>(), lose: true, down: (_what: string) => false, reads: [] as string[],
    onRead: null as null | ((what: string) => void),
  };
  const gone = () => { throw new TypeError("Failed to fetch"); };
  const once = (key: string, apply: () => void, id: string) => {
    if (!s.keys.has(key)) { s.keys.set(key, id); apply(); }
    if (s.lose) gone();
    return { data: id as unknown, error: null };
  };
  const table = (name: string) => {
    let keys: string[] = [];
    const run = async () => {
      s.reads.push(name);
      if (s.down(name)) gone();
      const out = (() => {
        if (["operation_requests", "contact_transactions", "journal_entries", "contacts"].includes(name)) {
          return keys.filter((k) => s.keys.has(k)).map((k) => ({ id: s.keys.get(k), idempotency_key: k, creation_key: k }));
        }
        if (name === "v_contact_balances_safe" || name === "v_contact_balances") return [{ contact_id: C1, name: "ع", phone: null, account_side: "receivable", balance_minor: String(s.debt), currency: "SYP" }];
        if (name === "v_stock_on_hand") return [{ product_id: P1, qty_milli: String(s.stock) }];
        if (name === "v_products_safe") return [{ id: P1, sku: "1", name: "A", price_minor: "100", cost_minor: "0", track_stock: true, currency: "SYP" }];
        return [];
      })();
      s.onRead?.(name);
      return { data: out, error: null };
    };
    const q: Record<string, unknown> = { then: (a: never, b: never) => run().then(a, b) };
    for (const m of ["select", "eq", "neq", "order", "range", "limit", "ilike", "not", "gt"]) q[m] = () => q;
    q.in = (_c: string, v: string[]) => { keys = v; return q; };
    return q;
  };
  const rpc = async (fn: string, a: Record<string, string> & { p_lines: Array<{ qty_milli: string; unit_minor: string }> }) => {
    if (s.down(fn)) gone();
    if (fn === "record_shop_trade") {
      const total = a.p_lines.reduce((t, l) => t + (BigInt(l.qty_milli) * BigInt(l.unit_minor)) / 1000n, 0n);
      const replayed = s.keys.has(a.p_key);
      const r = once(a.p_key, () => { s.stock -= a.p_lines.reduce((t, l) => t + BigInt(l.qty_milli), 0n); s.debt += total - BigInt(a.p_paid_minor); s.cash += BigInt(a.p_paid_minor); }, "inv");
      return { ...r, data: { invoice_id: "inv", number: "S1", replayed } };
    }
    if (fn === "post_contact_payment") return once(a.p_key, () => { s.debt -= BigInt(a.p_amount_minor); s.cash += BigInt(a.p_amount_minor); }, "pay");
    if (fn === "post_smart_expense") return once(a.p_key, () => { s.cash -= BigInt(a.p_amount_minor); }, "exp");
    if (fn === "create_contact") return once(a.p_key, () => undefined, "real-contact");
    if (fn === "get_cash_book") return { data: { currency: "SYP", decimals: 2, today: "2026-12-22", days: [] }, error: null };
    return { data: [], error: null };
  };
  return { s, sb: { from: table, rpc } as never };
}
const debtShown = async (sb: never) => applyQueued((await loadDebtsOnline(sb, ctx)).rows, queuedNow(ctx)).find((r) => r.contactId === C1)?.amount;
const credit = (qty = 1000n) => queueOfflineTrade(ctx, "sales", [{ productId: P1, name: "A", qtyMilli: qty, unitMinor: 300n } as never], 0n, C1);

beforeEach(() => data.clear());

test("a credit sale recorded by the server whose reply was lost is not added to the debt again", async () => {
  const { s, sb } = server();
  credit();
  await syncOutbox(sb, ctx);
  assert.equal(s.debt, 1300n);
  assert.equal(await debtShown(sb), 1300n);
  assert.equal(readOutbox(box).length, 0, "confirmed by its key, so it left the queue");
});

test("a payment whose reply was lost is not taken off the debt again", async () => {
  const { s, sb } = server();
  queueOfflinePayment(ctx, { contactId: C1, name: "ع", phone: null, side: "receivable", amount: 1000n }, 400n);
  await syncOutbox(sb, ctx);
  assert.equal(s.debt, 600n);
  assert.equal(await debtShown(sb), 600n);
});

test("an online payment whose reply was lost, then kept on the device, is not taken off twice", async () => {
  const { sb } = server();
  const b = { contactId: C1, name: "ع", phone: null, side: "receivable" as const, amount: 1000n };
  await assert.rejects(settleBalance(sb, ctx, b, 400n));
  queueOfflinePayment(ctx, b, 400n);
  assert.equal(await debtShown(sb), 600n);
});

test("an operation that never reached the server stays queued and is still counted", async () => {
  const { s, sb } = server();
  s.down = (w) => w === "record_shop_trade";
  credit();
  await syncOutbox(sb, ctx);
  assert.equal(s.debt, 1000n);
  assert.equal(await debtShown(sb), 1300n);
  assert.equal(readOutbox(box).length, 1);
});

test("when the server cannot be asked, the figures fall back to the last saved copy, never doubled", async () => {
  const { s, sb } = server();
  saveBalancesCopy(ctx, [{ contactId: C1, name: "ع", phone: null, side: "receivable", amount: 1000n }]);
  credit();
  await syncOutbox(sb, ctx);
  s.down = (w) => w === "operation_requests";
  await assert.rejects(loadDebtsOnline(sb, ctx), /fetch/);
  assert.equal((await listBalances(sb, ctx))[0].amount, 1300n);
  assert.equal(offlineBalances(ctx, loadBalancesCopy(ctx)!)[0].amount, 1300n);
});

test("an operation recorded while the debts were being read is read again, not lost", async () => {
  const { s, sb } = server();
  s.down = (w) => w === "record_shop_trade";
  const t = credit();
  await syncOutbox(sb, ctx);
  // The first request arrives late: after the balances were read, before the keys are asked for.
  s.onRead = (w) => { if (w.startsWith("v_contact_balances") && !s.keys.has(t.key)) { s.keys.set(t.key, "inv"); s.debt += 300n; } };
  assert.equal(await debtShown(sb), 1300n);
});

test("the app closed while sending: the operation is known to be in doubt after a restart", async () => {
  const { s, sb } = server();
  const t = credit();
  let during: number | undefined;
  const rpc = (sb as { rpc: (f: string, a: never) => Promise<unknown> }).rpc;
  await syncOutbox({ ...(sb as object), rpc: async (f: string, a: never) => { during = readOutbox(box)[0]?.attempts; return rpc(f, a); } } as never, ctx);
  assert.equal(during, 1);
  assert.equal(readOutbox(box)[0].key, t.key);
  assert.equal(s.keys.size, 1);
});

test("saved stock: a sale the server has is taken off once, so a later offline sale is not refused", async () => {
  const { s, sb } = server();
  await listProducts(sb, ctx);
  credit(3000n);
  await syncOutbox(sb, ctx);
  assert.equal(s.stock, 2000n);
  await listProducts(sb, ctx);
  credit(2000n); // exactly what is left
  assert.throws(() => credit(1000n), /نفد المخزون/);
});

test("saved stock and saved debts both take an operation that another screen's read confirmed", async () => {
  const { sb } = server();
  await listProducts(sb, ctx); // stock copy 5000, before the sale
  await listBalances(sb, ctx); // debts copy 1000, before the sale
  credit(3000n);
  await syncOutbox(sb, ctx);
  await listProducts(sb, ctx); // confirms it: the debts copy must take the 900 now
  assert.equal(offlineBalances(ctx, loadBalancesCopy(ctx)!)[0].amount, 1900n);
  assert.throws(() => credit(3000n), /نفد المخزون/);
});

test("an operation sent normally moves the saved debts too", async () => {
  const { s, sb } = server();
  await listBalances(sb, ctx);
  credit();
  s.lose = false;
  await syncOutbox(sb, ctx);
  assert.equal(readOutbox(box).length, 0);
  assert.equal(offlineBalances(ctx, loadBalancesCopy(ctx)!)[0].amount, 1300n);
});

test("the cash book: an expense recorded without a reply leaves the queue with the read that has it", async () => {
  const { s, sb } = server();
  queueOfflineExpense(ctx, 50n, "كهرباء", "");
  await syncOutbox(sb, ctx);
  assert.equal(s.cash, -50n);
  await loadCashBook(sb, ctx);
  assert.equal(readOutbox(box).length, 0);
  // In doubt and the keys cannot be asked: no copy is saved that would count it twice offline.
  data.clear();
  queueOfflineExpense(ctx, 70n, "ماء", "");
  await syncOutbox(sb, ctx);
  s.down = (w) => w === "journal_entries";
  await assert.rejects(loadCashBook(sb, ctx));
  assert.equal([...data.keys()].some((k) => k.includes("cash-book")), false);
});

test("a name added offline whose reply was lost keeps its real id for the sales that use it", async () => {
  const { s, sb } = server();
  const id = queueOfflineContact(ctx, "سامر", "customer", "");
  queueOfflineTrade(ctx, "sales", [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 300n } as never], 0n, id);
  await syncOutbox(sb, ctx);
  await loadDebtsOnline(sb, ctx);
  const left = queuedNow(ctx);
  assert.equal(left.length, 1);
  assert.equal(left[0].op === "trade" && left[0].contactId, "real-contact");
  s.lose = false;
  assert.equal((await syncOutbox(sb, ctx)).failed, 0);
});

test("nothing in doubt: no extra requests", async () => {
  const { s, sb } = server();
  credit();
  await loadDebtsOnline(sb, ctx);
  assert.equal(s.reads.some((r) => ["operation_requests", "contact_transactions", "journal_entries", "contacts"].includes(r)), false);
});

/* ---------- من المراجعة المستقلة ---------- */
const stockCopy = (branch = "b1") => (JSON.parse(ls.getItem(`sama-cache:stock:o1:${branch}`) ?? "null") as { qty: Record<string, string> } | null)?.qty[P1];
const wrapRpc = (sb: never, f: (fn: string, a: Record<string, string>, run: () => Promise<unknown>) => Promise<unknown>) => {
  const o = sb as { rpc: (fn: string, a: never) => Promise<unknown> };
  return { ...o, rpc: (fn: string, a: never) => f(fn, a, () => o.rpc(fn, a)) } as never;
};

test("names confirmed by a read while the queue is being sent keep their ids", async () => {
  const { s, sb } = server();
  const a = queueOfflineContact(ctx, "أ", "customer", "");
  const b = queueOfflineContact(ctx, "ب", "customer", "");
  queueOfflineTrade(ctx, "sales", [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 300n } as never], 0n, b);
  await syncOutbox(sb, ctx); // «أ» reached the server, no reply
  await syncOutbox(wrapRpc(sb, async (fn, args, run) => {
    if (args.p_name === "ب") { s.keys.set(args.p_key, "real-b"); throw new TypeError("Failed to fetch"); }
    s.lose = false;
    try { return await run(); } finally { s.lose = true; }
  }), ctx); // «ب» in doubt too
  // Put «أ» back in doubt and let a read confirm «ب» while «أ» is on its way.
  const { makeOfflineContact, writeOutbox } = await import("../src/lib/outbox.ts");
  const again = { ...makeOfflineContact({ orgId: "o1", branchId: "b1", currency: "SYP", name: "ج", kind: "customer", phone: "", date: "2026-12-22" } as never), createdAt: 1 };
  writeOutbox(box, [again, ...readOutbox(box)]);
  s.lose = false;
  await syncOutbox(wrapRpc(sb, async (fn, args, run) => {
    if (args.p_name === "ج") { const r = await run(); await loadDebtsOnline(sb, ctx); return r; }
    throw new TypeError("Failed to fetch");
  }), ctx);
  assert.ok(a);
  const trade = queuedNow(ctx).find((x) => x.op === "trade");
  assert.equal(trade?.op === "trade" && trade.contactId, "real-b");
  assert.equal((await syncOutbox(sb, ctx)).failed, 0);
});

test("an operation that leaves the queue during a read is in the figures of that read", async () => {
  const { s, sb } = server();
  s.down = (w) => w === "record_shop_trade";
  credit();
  await syncOutbox(sb, ctx);
  s.down = () => false; s.lose = false;
  let once = true;
  const real = sb as unknown as { from: (t: string) => Record<string, unknown> };
  // The balances are read, then the queue is sent and answered before that read returns.
  const slow = { ...real, from: (t: string) => {
    const q = real.from(t);
    if (!t.startsWith("v_contact_balances") || !once) return q;
    once = false;
    const then = q.then as (a: (v: unknown) => void, b: (e: unknown) => void) => void;
    q.then = (ok: (v: unknown) => void, no: (e: unknown) => void) => then(async (v) => { await syncOutbox(sb, ctx); ok(v); }, no);
    return q;
  } } as never;
  assert.equal(await debtShown(slow), 1300n);
});

test("a lost online sale whose effect is already in the saved copies is not moved again when replayed", async () => {
  const { s, sb } = server();
  const lines = [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 300n, pack: null } as never];
  await assert.rejects(shop.recordTrade(sb, ctx, "sales", lines, 0n, C1 as never));
  assert.equal(s.stock, 4000n);
  await listProducts(sb, ctx);
  await listBalances(sb, ctx);
  queueOfflineTrade(ctx, "sales", lines, 0n, C1);
  s.lose = false;
  await syncOutbox(sb, ctx);
  assert.equal(s.keys.size, 1);
  assert.equal(stockCopy(), "4000");
  assert.equal(offlineBalances(ctx, loadBalancesCopy(ctx)!)[0].amount, 1300n);
});

test("a sale of one branch confirmed while reading another branch's stock still moves its own copy", async () => {
  const { sb } = server();
  await listProducts(sb, ctx);
  credit(3000n);
  await syncOutbox(sb, ctx);
  await listProducts(sb, { ...ctx, branchId: "b2" });
  assert.equal(readOutbox(box).length, 0);
  assert.equal(stockCopy("b1"), "2000");
});

test("a first credit sale to a saved customer shows as a debt, waiting and after it is sent", async () => {
  const { s, sb } = server();
  const { saveCache, cacheKey } = await import("../src/lib/outbox.ts");
  saveCache(cacheKey("customers", "o1", "SYP"), [{ id: "c9", name: "جديد", kind: "customer", phone: null, currency: "SYP" }]);
  saveBalancesCopy(ctx, []);
  queueOfflineTrade(ctx, "sales", [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 300n } as never], 0n, "c9");
  assert.equal(offlineBalances(ctx, loadBalancesCopy(ctx)!)[0]?.amount, 300n);
  s.lose = false;
  await syncOutbox(sb, ctx);
  assert.equal(offlineBalances(ctx, loadBalancesCopy(ctx)!)[0]?.amount, 300n);
});

test("a payment the server took through the dollar-linked call is found by its own key", async () => {
  const { s, sb } = server();
  s.down = (w) => w === "post_contact_payment";
  const p = queueOfflinePayment(ctx, { contactId: C1, name: "ع", phone: null, side: "receivable", amount: 1000n }, 400n);
  await syncOutbox(sb, ctx);
  s.keys.set(`${p.key}:pay`, "pay"); s.debt = 600n;
  assert.equal(await debtShown(sb), 600n);
});

test("an online sale that never arrived, then sent from the queue, comes off the saved stock even if the connection drops after it", async () => {
  const { s, sb } = server();
  const lines = [{ productId: P1, name: "A", qtyMilli: 3000n, unitMinor: 300n, pack: null } as never];
  await listProducts(sb, ctx);
  s.down = (w) => w === "record_shop_trade";
  await assert.rejects(shop.recordTrade(sb, ctx, "sales", lines, 0n, C1 as never));
  queueOfflineTrade(ctx, "sales", lines, 0n, C1);
  s.lose = false; s.down = (w) => w === "v_stock_on_hand";
  await syncOutbox(sb, ctx);
  assert.equal(stockCopy(), "2000");
  assert.throws(() => credit(3000n), /نفد المخزون/);
});

test("reading the debts while a long queue is being sent waits for it and gives the right figure", async () => {
  const { s, sb } = server();
  s.stock = 100000n;
  for (let i = 0; i < 20; i++) credit();
  s.lose = false;
  const slow = wrapRpc(sb, async (_f, _a, run) => { await new Promise((r) => setTimeout(r, 3)); return run(); });
  const sending = syncOutbox(slow, ctx);
  assert.equal(await debtShown(slow), 1000n + 20n * 300n);
  await sending;
});
