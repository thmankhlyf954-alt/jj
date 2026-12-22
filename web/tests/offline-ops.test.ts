// العمل دون إنترنت: الشراء والمصروف ودفعات الديون، إضافة إلى البيع.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// A device store for op-key.ts (window.localStorage) and outbox.ts (localStorage).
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

const outbox = await import("../src/lib/outbox.ts");
const shop = await import("../src/lib/shop.ts");
const { applyQueued, queueOfflineExpense, queueOfflinePayment, queueOfflineTrade, recordExpense, recordTrade, sendOffline, settleBalance, syncOutbox, todayISO } = shop;
const { cashEffect, makeOfflineExpense, makeOfflinePayment, makeOfflineTrade, mayQueue, normalizeItem, outboxKey, outboxSummary, pendingDebtChange, readOutbox, writeOutbox } = outbox;

type ShopContext = import("../src/lib/shop.ts").ShopContext;
const ctx = {
  userId: "u1", email: "", orgId: "o1", orgName: "", role: "owner", currency: "SYP", decimals: 2, branchId: "b1",
  cashboxId: "cb1", planCode: "free", periodEnd: null, isPlatformOwner: false, orgs: [], branches: [],
} as unknown as ShopContext;
const box = outboxKey(ctx.orgId, ctx.userId);
const P1 = "11111111-1111-1111-1111-111111111111";

type Call = { fn: string; args: Record<string, unknown> };
function fakeSb(answer: (c: Call) => { data?: unknown; error?: { message: string } | null } | "throw") {
  const calls: Call[] = [];
  // Table reads answer "no rows" (a queued new item does not exist yet on the server).
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "eq", "ilike", "in", "order", "not"]) chain[m] = () => chain;
  chain.limit = async () => ({ data: [], error: null });
  const sb = {
    from: () => chain,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      const c = { fn, args }; calls.push(c);
      const a = answer(c);
      if (a === "throw") throw new TypeError("Failed to fetch");
      return { data: a.data ?? null, error: a.error ?? null };
    },
  };
  return { sb: sb as never, calls };
}

beforeEach(() => data.clear());

test("roles: purchases and expenses need owner/admin/accountant; sales and payments also cashier", () => {
  assert.equal(mayQueue("cashier", "sales"), true);
  assert.equal(mayQueue("cashier", "payment"), true);
  assert.equal(mayQueue("cashier", "purchase"), false);
  assert.equal(mayQueue("cashier", "expense"), false);
  assert.equal(mayQueue("accountant", "purchase"), true);
  assert.equal(mayQueue("", "sales"), false);
});

test("queues written by the previous version (sales without op/kind) still load and send as sales", () => {
  const old = { key: "offline-sale-x", orgId: "o1", branchId: "b1", currency: "SYP", contactId: null, cashboxId: "cb1",
    lines: [{ product_id: P1, qty_milli: "1000", unit_minor: "500", name: "A" }], paidMinor: "500", totalMinor: "500",
    date: "2026-12-01", createdAt: 1, status: "pending", attempts: 0 };
  const n = normalizeItem(old);
  assert.ok(n && n.op === "trade" && n.kind === "sales");
  assert.equal(normalizeItem({ ...old, paidMinor: "-1" }), null, "a damaged amount is never sent");
  assert.equal(normalizeItem({ ...old, lines: [{ product_id: "", qty_milli: "1", unit_minor: "1" }] }), null);
  assert.equal(normalizeItem({ ...old, op: "weird" }), null);
});

test("offline purchase, expense and payment are validated before they are kept", () => {
  const t = makeOfflineTrade({ kind: "purchase", orgId: "o", branchId: "b", currency: "SYP", cashboxId: "cb", contactId: "s1",
    lines: [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 700n }], paidMinor: 200n, totalMinor: 700n, date: "2026-12-07", id: "1" });
  assert.equal(t.key, "offline-buy-1");
  assert.throws(() => makeOfflineTrade({ kind: "purchase", orgId: "o", branchId: "b", currency: "SYP", cashboxId: "cb", contactId: null,
    lines: [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 700n }], paidMinor: 0n, totalMinor: 700n, date: "2026-12-07" }), /المورد/);
  assert.throws(() => makeOfflineExpense({ orgId: "o", branchId: "b", currency: "SYP", amountMinor: 0n, memo: "x", date: "2026-12-07" }), /المبلغ/);
  assert.throws(() => makeOfflinePayment({ orgId: "o", branchId: "b", currency: "SYP", cashboxId: "cb", contactId: "c", contactName: "C",
    side: "receivable", amountMinor: 501n, availableMinor: 500n, date: "2026-12-07" }), /أكبر من الدين/);
  assert.throws(() => makeOfflinePayment({ orgId: "o", branchId: "b", currency: "SYP", cashboxId: null, contactId: "c", contactName: "C",
    side: "receivable", amountMinor: 1n, availableMinor: 500n, date: "2026-12-07" }), /صندوق/);
});

test("cash effect and debt change of queued operations are exact and signed", () => {
  const sale = makeOfflineTrade({ orgId: "o", branchId: "b", currency: "SYP", cashboxId: "cb", contactId: "c1",
    lines: [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 1000n }], paidMinor: 300n, totalMinor: 1000n, date: "2026-12-07", now: 1 });
  const buy = makeOfflineTrade({ kind: "purchase", orgId: "o", branchId: "b", currency: "SYP", cashboxId: "cb", contactId: "s1",
    lines: [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 400n }], paidMinor: 100n, totalMinor: 400n, date: "2026-12-07", now: 2 });
  const exp = makeOfflineExpense({ orgId: "o", branchId: "b", currency: "SYP", amountMinor: 50n, memo: "نقل", date: "2026-12-07", now: 3 });
  const pay = makeOfflinePayment({ orgId: "o", branchId: "b", currency: "SYP", cashboxId: "cb", contactId: "c1", contactName: "C",
    side: "receivable", amountMinor: 200n, availableMinor: 700n, date: "2026-12-07", now: 4 });
  assert.deepEqual([sale, buy, exp, pay].map(cashEffect), [300n, -100n, -50n, 200n]);
  assert.equal(outboxSummary([sale, buy, exp, pay]).pendingCash, 350n);
  assert.equal(pendingDebtChange([sale, buy, exp, pay], "c1", "receivable"), 500n, "700 on credit minus 200 paid");
  assert.equal(pendingDebtChange([sale, buy, exp, pay], "s1", "payable"), 300n);
  assert.equal(pendingDebtChange([{ ...sale, status: "failed" }], "c1", "receivable"), 0n, "a refused sale adds no debt");
  const shown = applyQueued([
    { contactId: "c1", name: "C", phone: null, side: "receivable", amount: 100n },
    { contactId: "c2", name: "D", phone: null, side: "receivable", amount: 200n },
  ], [sale, pay, makeOfflinePayment({ orgId: "o", branchId: "b", currency: "SYP", cashboxId: "cb", contactId: "c2", contactName: "D",
    side: "receivable", amountMinor: 200n, availableMinor: 200n, date: "2026-12-07" })]);
  assert.deepEqual(shown.map((b) => [b.contactId, b.amount]), [["c1", 600n]], "fully paid offline disappears");
});

test("a purchase whose reply was lost is queued with the SAME key, date and carton split", async () => {
  const { sb, calls } = fakeSb(() => "throw");
  const lines = [{ productId: P1, name: "Cola", barcode: null, qtyMilli: 2000n, unitMinor: 1200n, pack: 12 }];
  await assert.rejects(recordTrade(sb, ctx, "purchase", lines, 2400n, null), /انقطع الاتصال/);
  const sent = calls.find((c) => c.fn === "record_shop_trade")!;
  const q = queueOfflineTrade(ctx, "purchase", lines, 2400n, null);
  assert.equal(q.key, sent.args.p_key);
  assert.equal(q.date, sent.args.p_issue_date);
  assert.deepEqual(q.lines.map(({ product_id, qty_milli, unit_minor }) => ({ product_id, qty_milli, unit_minor })), sent.args.p_lines);
  assert.equal(readOutbox(box).length, 1);
  // The slot is free again: the next identical purchase is a new operation.
  const q2 = queueOfflineTrade(ctx, "purchase", lines, 2400n, null);
  assert.notEqual(q2.key, q.key);
});

test("an expense and a payment whose reply was lost keep the online key", async () => {
  const { sb, calls } = fakeSb(() => "throw");
  await assert.rejects(recordExpense(sb, ctx, 5000n, "نقل", "تكسي"), /انقطع الاتصال/);
  const e = queueOfflineExpense(ctx, 5000n, "نقل", "تكسي");
  const ec = calls.find((c) => c.fn === "post_smart_expense")!;
  assert.equal(e.key, ec.args.p_key); assert.equal(e.memo, ec.args.p_memo); assert.equal(e.date, ec.args.p_date);

  const b = { contactId: "c1", name: "Ali", phone: null, side: "receivable" as const, amount: 9000n };
  await assert.rejects(settleBalance(sb, ctx, b, 4000n), /انقطع الاتصال/);
  const p = queueOfflinePayment(ctx, b, 4000n);
  const pc = calls.find((c) => c.fn === "post_contact_payment")!;
  assert.equal(p.key, pc.args.p_key); assert.equal(p.date, pc.args.p_date);
  assert.throws(() => queueOfflinePayment(ctx, b, 9001n), /أكبر من الدين/);
});

test("sendOffline calls the same server functions with the stored key and exact text amounts", async () => {
  const { sb, calls } = fakeSb((c) => ({ data: c.fn === "record_shop_trade" ? { invoice_id: "i1" } : "id-1" }));
  const t = makeOfflineTrade({ kind: "purchase", orgId: "o1", branchId: "b1", currency: "SYP", cashboxId: "cb1", contactId: "s1",
    lines: [{ productId: P1, name: "A", qtyMilli: 1500n, unitMinor: 333n }], paidMinor: 0n, totalMinor: 500n, date: "2026-12-05", id: "k" });
  assert.deepEqual(await sendOffline(sb, t), { ok: true });
  assert.deepEqual(calls[0].args, { p_org: "o1", p_branch: "b1", p_kind: "purchase", p_contact: "s1", p_currency: "SYP",
    p_lines: [{ product_id: P1, qty_milli: "1500", unit_minor: "333" }], p_paid_minor: "0", p_cashbox: null, p_key: "offline-buy-k", p_issue_date: "2026-12-05" });
  const e = makeOfflineExpense({ orgId: "o1", branchId: "b1", currency: "SYP", amountMinor: 12345678901234567n, memo: "إيجار", date: "2026-12-05", id: "e" });
  assert.deepEqual(await sendOffline(sb, e), { ok: true });
  assert.equal(calls[1].fn, "post_smart_expense");
  assert.equal(calls[1].args.p_amount_minor, "12345678901234567");
  const p = makeOfflinePayment({ orgId: "o1", branchId: "b1", currency: "SYP", cashboxId: "cb1", contactId: "s1", contactName: "S",
    side: "payable", amountMinor: 70n, availableMinor: 70n, date: "2026-12-05", id: "p" });
  assert.deepEqual(await sendOffline(sb, p), { ok: true });
  assert.deepEqual(calls[2], { fn: "post_contact_payment", args: { p_contact: "s1", p_side: "payable", p_branch: "b1", p_cashbox: "cb1",
    p_currency: "SYP", p_amount_minor: "70", p_date: "2026-12-05", p_key: "offline-pay-p" } });
});

test("a refusal is kept with its reason; a network failure leaves it pending", async () => {
  const pay = makeOfflinePayment({ orgId: "o1", branchId: "b1", currency: "SYP", cashboxId: "cb1", contactId: "c", contactName: "C",
    side: "receivable", amountMinor: 70n, availableMinor: 70n, date: todayISO(), id: "p" });
  const refused = await sendOffline(fakeSb(() => ({ error: { message: "payment exceeds outstanding balance" } })).sb, pay);
  assert.equal(refused.ok, false);
  assert.equal(refused.ok === false && refused.network, false);
  const lost = await sendOffline(fakeSb(() => "throw").sb, pay);
  assert.equal(lost.ok === false && lost.network, true);
});

test("sync: one run at a time, sends oldest first, and a deleted item never comes back", async () => {
  const mk = (id: string, now: number) => makeOfflineExpense({ orgId: "o1", branchId: "b1", currency: "SYP", amountMinor: 10n, memo: id, date: "2026-12-07", id, now });
  writeOutbox(box, [mk("a", 5), mk("b", 2), mk("c", 3)]);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const order: string[] = [];
  const sb = { rpc: async (_fn: string, args: Record<string, unknown>) => {
    order.push(String(args.p_memo));
    if (args.p_memo === "a") { await gate; return { data: "id", error: null }; }
    return { data: null, error: { message: "Failed to fetch" } };
  } } as never;
  const first = syncOutbox(sb, ctx);
  const second = syncOutbox(sb, ctx);
  assert.equal(first, second, "a second call joins the running sync");
  // While it runs, the user deletes "c" and queues "d".
  writeOutbox(box, [...readOutbox(box).filter((s) => !s.key.endsWith("-c")), mk("d", 4)]);
  release();
  const r = await first;
  assert.deepEqual(order, ["a", "b"], "in the order they were saved, whatever the clock said; stops at the first network failure");
  assert.equal(r.sent, 1);
  assert.deepEqual(readOutbox(box).map((s) => s.key).sort(), ["offline-exp-b", "offline-exp-d"]);
});

test("sync: a retry tapped while a sync runs is not undone", async () => {
  const failed = { ...makeOfflineExpense({ orgId: "o1", branchId: "b1", currency: "SYP", amountMinor: 10n, memo: "f", date: "2026-12-07", id: "f", now: 1 }), status: "failed" as const, error: "x" };
  const pend = makeOfflineExpense({ orgId: "o1", branchId: "b1", currency: "SYP", amountMinor: 10n, memo: "p", date: "2026-12-07", id: "p", now: 2 });
  writeOutbox(box, [failed, pend]);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const sb = { rpc: async () => { await gate; return { data: null, error: { message: "Failed to fetch" } }; } } as never;
  const run = syncOutbox(sb, ctx);
  writeOutbox(box, readOutbox(box).map((s) => (s.key === failed.key ? { ...s, status: "pending" as const, error: undefined } : s)));
  release();
  await run;
  assert.equal(readOutbox(box).find((s) => s.key === failed.key)?.status, "pending");
});

/* ---------- new names and new items without a connection ---------- */
const C1 = "22222222-2222-2222-2222-222222222222";
const P9 = "99999999-9999-9999-9999-999999999999";

test("offline: a new customer and a new item in a credit sale are sent in order with their real ids", async () => {
  const who = shop.queueOfflineContact(ctx, " أبو علي ", "customer", "0999");
  assert.ok(outbox.isLocalId(who));
  assert.equal(shop.queueOfflineContact(ctx, "ابو علي".replace("ا", "أ"), "customer", ""), who, "the same new name is the same person");
  queueOfflineTrade(ctx, "sales", [{ productId: null, name: "شاي أخضر", qtyMilli: 2000n, unitMinor: 500n }], 0n, who);
  // The debt of the new customer shows offline under the local id.
  const rows = applyQueued([], readOutbox(box));
  assert.deepEqual(rows.map((r) => [r.contactId, r.side, r.amount]), [[who, "receivable", 1000n]]);
  // The new item can be picked again offline.
  assert.deepEqual(shop.offlineProducts(ctx).map((p) => p.name), ["شاي أخضر"]);

  const { sb, calls } = fakeSb((c) => {
    if (c.fn === "create_contact") return { data: C1 };
    if (c.fn === "upsert_quick_product") return { data: { id: P9 } };
    if (c.fn === "record_shop_trade") return { data: { invoice_id: "i1", number: "S-1" } };
    return { error: { message: "unexpected" } };
  });
  const r = await syncOutbox(sb, ctx);
  assert.deepEqual(r, { sent: 2, failed: 0, pending: 0 });
  assert.deepEqual(calls.map((c) => c.fn), ["create_contact", "upsert_quick_product", "record_shop_trade"]);
  assert.equal(calls[0].args.p_name, "أبو علي");
  assert.match(String(calls[0].args.p_key), /^offline-contact-/);
  assert.equal(calls[1].args.p_price_minor, "500");
  assert.equal(calls[2].args.p_contact, C1);
  assert.deepEqual(calls[2].args.p_lines, [{ product_id: P9, qty_milli: "2000", unit_minor: "500" }]);
  // The name joins the saved list under its real id; a payment queued with the old local id still goes to it.
  assert.deepEqual(shop.offlineContacts(ctx, "customer").map((c) => c.id), [C1]);
  queueOfflinePayment(ctx, { contactId: who, name: "أبو علي", phone: null, side: "receivable", amount: 1000n }, 400n);
  const { sb: sb2, calls: c2 } = fakeSb(() => ({ data: "tx1" }));
  await syncOutbox(sb2, ctx);
  assert.equal(c2[0].fn, "post_contact_payment");
  assert.equal(c2[0].args.p_contact, C1);
});

test("offline: resending after a cut never creates the name twice and keeps the trade key", async () => {
  const who = shop.queueOfflineContact(ctx, "سامر", "supplier", "");
  queueOfflineTrade(ctx, "purchase", [{ productId: null, name: "سكر", qtyMilli: 1000n, unitMinor: 900n, barcode: "6281000000002" }], 0n, who);
  let cut = true;
  const { sb, calls } = fakeSb((c) => {
    if (c.fn === "create_contact") return { data: C1 };
    if (c.fn === "upsert_barcode_product") return { data: { id: P9 } };
    if (c.fn === "record_shop_trade") return cut ? "throw" : { data: { invoice_id: "i1", number: "P-1" } };
    return { error: { message: "unexpected" } };
  });
  assert.deepEqual(await syncOutbox(sb, ctx), { sent: 1, failed: 0, pending: 1 });
  cut = false;
  assert.deepEqual(await syncOutbox(sb, ctx), { sent: 1, failed: 0, pending: 0 });
  assert.equal(calls.filter((c) => c.fn === "create_contact").length, 1, "the name is sent once");
  const trades = calls.filter((c) => c.fn === "record_shop_trade");
  assert.equal(trades.length, 2);
  assert.equal(trades[0].args.p_key, trades[1].args.p_key, "same key: the server replays, never doubles");
  assert.equal(calls.find((c) => c.fn === "upsert_barcode_product")?.args.p_sku, "6281000000002");
  assert.equal(calls.find((c) => c.fn === "upsert_barcode_product")?.args.p_cost_minor, "900");
});

test("offline: a refused new name fails its trade with a clear reason, not a wrong person", async () => {
  const who = shop.queueOfflineContact(ctx, "x", "customer", "");
  queueOfflineTrade(ctx, "sales", [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 500n }], 0n, who);
  const { sb, calls } = fakeSb((c) => (c.fn === "create_contact" ? { error: { message: "forbidden" } } : { data: { invoice_id: "i" } }));
  const r = await syncOutbox(sb, ctx);
  assert.equal(r.failed, 2);
  assert.ok(!calls.some((c) => c.fn === "record_shop_trade"), "the sale never goes out without its customer");
  assert.match(readOutbox(box).find((s) => s.op === "trade")?.error ?? "", /الاسم الجديد/);
});

test("a lost reply after new items were saved: the queued copy takes over the same key", async () => {
  let n = 0;
  const { sb, calls } = fakeSb((c) => {
    if (c.fn === "upsert_quick_product") return { data: { id: P9 } };
    if (c.fn === "record_shop_trade") { n++; return "throw"; }
    return { error: { message: "unexpected" } };
  });
  const cart = [{ productId: null, name: "قهوة", qtyMilli: 1000n, unitMinor: 700n }];
  let err: unknown;
  try { await recordTrade(sb, ctx, "sales", cart, 700n, null); } catch (e) { err = e; }
  assert.equal(n, 1);
  assert.ok(shop.canKeepOffline(err));
  const r = shop.resolvedTrade(err, cart, null);
  assert.equal(r.lines[0].productId, P9);
  const q = queueOfflineTrade(ctx, "sales", r.lines, 700n, r.contactId);
  const lostKey = calls.find((c) => c.fn === "record_shop_trade")?.args.p_key;
  assert.equal(q.key, lostKey, "same key as the lost attempt");
});

test("lists open offline from the saved copy plus what is queued", async () => {
  const down = { from: () => { throw new TypeError("Failed to fetch"); }, rpc: async () => { throw new TypeError("Failed to fetch"); } } as never;
  await assert.rejects(shop.listProducts(down, ctx), /fetch/i, "never saved: the screen says so");
  outbox.saveCache(outbox.cacheKey("products", ctx.orgId, ctx.currency), [{ id: P1, sku: "1", name: "A", price_minor: "500", cost_minor: "0", track_stock: false, currency: "SYP", category: null, unit: "piece", min_qty_milli: null }]);
  queueOfflineTrade(ctx, "sales", [{ productId: null, name: "B", qtyMilli: 1000n, unitMinor: 300n }], 300n, null);
  assert.deepEqual((await shop.listProducts(down, ctx)).map((p) => p.name), ["A", "B"]);
  shop.saveBalancesCopy(ctx, [{ contactId: C1, name: "ع", phone: null, side: "receivable", amount: 1000n }]);
  queueOfflinePayment(ctx, { contactId: C1, name: "ع", phone: null, side: "receivable", amount: 1000n }, 250n);
  assert.deepEqual((await shop.listBalances(down, ctx)).map((b) => b.amount), [750n]);
  const who = shop.queueOfflineContact(ctx, "جديد", "customer", "");
  assert.deepEqual((await shop.listContacts(down, ctx, "customer")).map((c) => c.id), [who]);
});

test("a lost reply when paying a name added offline: the queued copy takes over the same key", async () => {
  const who = shop.queueOfflineContact(ctx, "علي", "customer", "");
  queueOfflineTrade(ctx, "sales", [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 500n }], 0n, who);
  const { sb, calls } = fakeSb((c) => {
    if (c.fn === "create_contact") return { data: C1 };
    if (c.fn === "record_shop_trade") return { data: { invoice_id: "i1", number: "S-1" } };
    if (c.fn === "post_contact_payment") return "throw";
    return { error: { message: "unexpected" } };
  });
  const row = { contactId: who, name: "علي", phone: null, side: "receivable" as const, amount: 500n };
  let err: unknown;
  try { await settleBalance(sb, ctx, row, 400n); } catch (e) { err = e; }
  assert.ok(shop.canKeepOffline(err));
  const q = queueOfflinePayment(ctx, row, 400n);
  const lost = calls.find((c) => c.fn === "post_contact_payment")!;
  assert.equal(lost.args.p_contact, C1);
  assert.equal(q.key, lost.args.p_key, "same key: never paid twice");
  assert.equal(q.contactId, C1);
});

test("a queued new item that exists by now is used as is: its price is never overwritten", async () => {
  queueOfflineTrade(ctx, "sales", [{ productId: null, name: "شاي", qtyMilli: 1000n, unitMinor: 400n }], 400n, null);
  const { sb, calls } = fakeSb(() => ({ data: { invoice_id: "i", number: "S" } }));
  (sb as unknown as { from: () => unknown }).from = () => {
    const ch: Record<string, unknown> = {};
    for (const m of ["select", "eq", "ilike"]) ch[m] = () => ch;
    ch.limit = async () => ({ data: [{ id: P9, name: "شاي ", sku: null }], error: null });
    return ch;
  };
  await syncOutbox(sb, ctx);
  assert.deepEqual(calls.map((c) => c.fn), ["record_shop_trade"]);
  assert.deepEqual(calls[0].args.p_lines, [{ product_id: P9, qty_milli: "1000", unit_minor: "400" }]);
});

test("a name the server refused is not kept as 'saved': the sale says why", async () => {
  const who = shop.queueOfflineContact(ctx, "x", "customer", "");
  writeOutbox(box, readOutbox(box).map((s) => ({ ...s, status: "failed" as const, error: "invalid contact details" })));
  const { sb } = fakeSb(() => ({ data: { invoice_id: "i" } }));
  let err: unknown;
  try { await recordTrade(sb, ctx, "sales", [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 500n }], 0n, who); } catch (e) { err = e; }
  assert.match(String((err as Error).message), /رفض الخادم/);
  assert.equal(shop.canKeepOffline(err), false);
});

test("known offline: a money operation is refused at once with a clear reason, nothing reserved", async () => {
  const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  try {
    const { sb, calls } = fakeSb(() => ({ data: "x" }));
    await assert.rejects(recordExpense(sb, ctx, 500n, "كهرباء", ""), /تحتاج الإنترنت/);
    assert.equal(calls.length, 0);
  } finally {
    if (nav) Object.defineProperty(globalThis, "navigator", nav); else delete (globalThis as Record<string, unknown>).navigator;
  }
});

test("offline sale: the saved stock (with queued purchases and sales) must cover it, with no override", async () => {
  outbox.saveCache(outbox.cacheKey("products", ctx.orgId, ctx.currency), [{ id: P1, sku: "1", name: "هواتف", price_minor: "7500", cost_minor: "0", track_stock: true, currency: "SYP", category: null, unit: "piece", min_qty_milli: null }]);
  const sk = `sama-cache:stock:${ctx.orgId}:${ctx.branchId}`;
  ls.setItem(sk, JSON.stringify({ day: todayISO(), qty: { [P1]: "2000" } }));
  const sell = (n: bigint, force = false) => queueOfflineTrade(ctx, "sales", [{ productId: P1, name: "هواتف", qtyMilli: n, unitMinor: 7500n }], 7500n * n / 1000n, null, { force });
  sell(2000n);
  assert.throws(() => sell(1000n), (e: Error) => !shop.isSoftCheck(e) && /نفد المخزون: المتوفر من «هواتف» 0 فقط/.test(e.message));
  assert.throws(() => sell(1000n, true), /نفد المخزون/, "pressing again does not pass it");
  data.delete(outbox.outboxKey(ctx.orgId, ctx.userId));
  // A purchase kept offline makes the goods available again.
  sell(2000n);
  queueOfflineTrade(ctx, "purchase", [{ productId: P1, name: "هواتف", qtyMilli: 3000n, unitMinor: 5000n }], 0n, "s1");
  sell(3000n);
  assert.throws(() => sell(1000n), /نفد المخزون/);
  // Sent: the saved stock takes them over once, when they leave the queue (2 − 2 + 3 − 3 = 0);
  // that includes one the server only replayed: a read that had it would have taken it out of the
  // queue (lost-reply.test.ts), so what is still queued is in no saved copy.
  let n = 0;
  const { sb } = fakeSb(() => ({ data: { invoice_id: "i", number: "S", replayed: ++n === 1 } }));
  await syncOutbox(sb, ctx);
  assert.equal(JSON.parse(ls.getItem(sk)!).qty[P1], "0", "each one is moved once, the replayed first sale too");
  // An older copy still refuses (the same rule as online); an item never counted is 0.
  ls.setItem(sk, JSON.stringify({ day: "2000-01-01", qty: {} }));
  assert.throws(() => sell(1000n), /نفد المخزون/);
});

test("offline cash out (expense, cash purchase, paying a supplier) must be covered by today's saved cash", async () => {
  const fast = await import("../src/lib/fast-start.ts");
  fast.saveToday(ctx.orgId, ctx.userId, ctx.branchId, ctx.currency, todayISO(), { cash: 1000n }, ls as never);
  queueOfflineTrade(ctx, "sales", [{ productId: P1, name: "A", qtyMilli: 1000n, unitMinor: 500n }], 500n, null);
  queueOfflineExpense(ctx, 1500n, "كهرباء", ""); // 1000 + 500 covers it
  assert.throws(() => queueOfflineExpense(ctx, 1n, "كهرباء", ""), (e: Error) => shop.isSoftCheck(e));
  queueOfflineExpense(ctx, 1n, "كهرباء", "", { force: true });
  assert.throws(() => queueOfflinePayment(ctx, { contactId: "s1", name: "م", phone: null, side: "payable", amount: 900n }, 100n), /الصندوق/);
  queueOfflinePayment(ctx, { contactId: "c1", name: "ز", phone: null, side: "receivable", amount: 900n }, 100n); // money in: never checked
});

test("a payment whose reply was lost keeps its key when the customer is linked to the dollar before the retry", async () => {
  const b = { contactId: C1, name: "ع", phone: null, side: "receivable" as const, amount: 1000n };
  for (const linkedFirst of [false, true]) {
    data.clear();
    let first = true;
    const { sb, calls } = fakeSb(() => { if (first) { first = false; return "throw"; } return { data: { replayed: true } }; });
    const plain = () => settleBalance(sb, ctx, b, 400n);
    const linked = () => shop.receiveLinkedPayment(sb, ctx, C1, 400n, 1000n);
    await assert.rejects(linkedFirst ? linked() : plain());
    const r = await (linkedFirst ? plain() : linked());
    assert.equal(r.replayed, true);
    assert.deepEqual(new Set(calls.map((c) => c.fn)), new Set(["post_contact_payment", "receive_linked_payment"]));
    assert.equal(calls[0].args.p_key, calls[1].args.p_key);
    assert.equal(calls[0].args.p_date, calls[1].args.p_date);
  }
});
