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
  const sb = {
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
  writeOutbox(box, [mk("b", 2), mk("a", 1), mk("c", 3)]);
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
  assert.deepEqual(order, ["a", "b"], "oldest first, stops at the first network failure");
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
