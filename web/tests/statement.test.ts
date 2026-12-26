import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ShopContext } from "../src/lib/shop.ts";
import {
  filterInvoices, invoiceRemaining, loadStatement, mapMovements, movementLabel, parseIssueDate, statementLineTotal,
  statementText, sumInvoices, STATEMENT_ID_CHUNK, STATEMENT_MAX_PAGES, STATEMENT_PAGE_SIZE,
  type StatementInvoice, type StatementTotals,
} from "../src/lib/statement.ts";

const CTX: ShopContext = {
  userId: "u", email: "a@b.c", orgId: "org-1", orgName: "بقالة الأمل", role: "owner", currency: "USD", decimals: 2,
  branchId: "br", cashboxId: "cb", planCode: "shop", periodEnd: null, isPlatformOwner: false,
};

const inv = (p: Partial<StatementInvoice> & { id: string; date: string }): StatementInvoice => ({
  number: `S-${p.id}`, kind: "sales", createdAt: `${p.date}T10:00:00Z`, total: 0n, paid: 0n, lines: [], ...p,
});

/* ---------------- pure helpers ---------------- */
test("line totals use the shared invoice arithmetic (no floats)", () => {
  assert.equal(statementLineTotal({ qtyMilli: 1500n, unitMinor: 333n }), 500n); // 499.5 → 500
  assert.equal(statementLineTotal({ qtyMilli: 2000n, unitMinor: 1000n, discountBp: 1000, taxBp: 500 }), 1890n);
  assert.equal(statementLineTotal({ qtyMilli: 0n, unitMinor: 1000n }), 0n);
  // A bad stored percentage does not break the statement: falls back to qty × price.
  assert.equal(statementLineTotal({ qtyMilli: 1000n, unitMinor: 250n, taxBp: 20000 }), 250n);
  assert.equal(statementLineTotal({ qtyMilli: 3000n, unitMinor: 3_000_000_000_000_000n }), 9_000_000_000_000_000n);
});

test("issue dates parse as local calendar days", () => {
  const d = parseIssueDate("2026-12-01");
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 11);
  assert.equal(d.getDate(), 1);
});

test("filters by period and by item name or number", () => {
  const now = new Date(2026, 11, 15, 12, 0);
  const list = [
    inv({ id: "a", date: "2026-12-14", lines: [{ name: "سكر", qtyMilli: 1000n, unitMinor: 100n, discountBp: 0, taxBp: 0, total: 100n }] }),
    inv({ id: "b", date: "2026-11-20", lines: [{ name: "Rice", qtyMilli: 1000n, unitMinor: 100n, discountBp: 0, taxBp: 0, total: 100n }] }),
    inv({ id: "c", date: "2026-11-15" }),
    inv({ id: "d", date: "2026-11-16" }),
    inv({ id: "e", date: "2026-12-16" }), // future: not in a "last 30 days" window
  ];
  assert.deepEqual(filterInvoices(list, "all", "", now).map((i) => i.id), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(filterInvoices(list, "30d", "", now).map((i) => i.id), ["a", "b", "d"]);
  assert.deepEqual(filterInvoices(list, "month", "", now).map((i) => i.id), ["a"]);
  assert.deepEqual(filterInvoices(list, "all", "سك", now).map((i) => i.id), ["a"]);
  assert.deepEqual(filterInvoices(list, "all", "rICE", now).map((i) => i.id), ["b"]);
  assert.deepEqual(filterInvoices(list, "all", "S-c", now).map((i) => i.id), ["c"]);
  assert.deepEqual(filterInvoices(list, "month", "rice", now).map((i) => i.id), []);
});

test("sums and remaining are exact bigint", () => {
  const list = [inv({ id: "a", date: "2026-01-01", total: 9_007_199_254_740_993n, paid: 1n }), inv({ id: "b", date: "2026-01-02", total: 250n, paid: 250n })];
  assert.deepEqual(sumInvoices(list), { invoiced: 9_007_199_254_740_993n + 250n, paid: 251n, remaining: 9_007_199_254_740_992n, returned: 0n });
  assert.equal(invoiceRemaining(list[0]), 9_007_199_254_740_992n);
  assert.equal(movementLabel("receipt"), "دفعة مقبوضة");
  assert.equal(movementLabel("receipt", "en"), "Payment received");
  assert.equal(movementLabel("weird"), "weird");
});

test("movement direction is read from the running balance", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const rows = [ // newest first, as the RPC returns
    { id: "m4", kind: "adjustment", amount_minor: "100", balance_after_minor: "800", note: "", created_at: "2026-12-04T00:00:00Z" },
    { id: "m3", kind: "receipt", amount_minor: "300", balance_after_minor: "700", note: "payment", created_at: "2026-12-03T00:00:00Z" },
    { id: "m2", kind: "sales_invoice", amount_minor: "500", balance_after_minor: "1000", note: `invoice #${id}`, created_at: "2026-12-02T00:00:00Z" },
    { id: "m1", kind: "opening_balance", amount_minor: "500", balance_after_minor: "500", note: "opening", created_at: "2026-12-01T00:00:00Z" },
  ];
  const out = mapMovements(rows, new Map([[id, "S-42"]]));
  assert.deepEqual(out.map((m) => m.direction), [1, -1, 1, 1]);
  assert.equal(out[2].invoiceNumber, "S-42");
  assert.equal(out[1].invoiceNumber, null);
  assert.equal(out[0].note, null);
});

/* ---------------- statementText ---------------- */
const TOTALS: StatementTotals = { invoiced: 1750n, paid: 1000n, balance: 750n, opening: 0n };
const TWO = [
  inv({ id: "2", number: "S-2", date: "2026-12-01", total: 750n, paid: 0n,
    lines: [{ name: "زيت", qtyMilli: 1500n, unitMinor: 500n, discountBp: 0, taxBp: 0, total: 750n }] }),
  inv({ id: "1", number: "S-1", date: "2026-11-30", total: 1000n, paid: 1000n,
    lines: [
      { name: "سكر", qtyMilli: 2000n, unitMinor: 250n, discountBp: 0, taxBp: 0, total: 500n },
      { name: "رز", qtyMilli: 1000n, unitMinor: 500n, discountBp: 0, taxBp: 0, total: 500n },
    ] }),
];

test("statement text lists every invoice, item, quantity, price and totals", () => {
  const text = statementText({
    shop: "بقالة الأمل", contactName: "أبو أحمد", side: "receivable", currency: "USD", decimals: 2,
    invoices: TWO, totals: TOTALS, now: new Date(2026, 11, 2, 9, 5),
  });
  const lines = text.split("\n");
  assert.equal(lines[0], "بقالة الأمل");
  assert.equal(lines[1], "كشف حساب الزبون: أبو أحمد");
  assert.equal(lines[2], "تاريخ الكشف: الأربعاء 2/12/2026  09:05");
  // Oldest invoice first.
  assert.ok(text.indexOf("S-1") < text.indexOf("S-2"));
  assert.ok(lines.includes("فاتورة بيع S-1 — الإثنين 30/11/2026"));
  assert.ok(lines.includes("  سكر × 2 @ 2.50 = 5.00"));
  assert.ok(lines.includes("  رز × 1 @ 5.00 = 5.00"));
  assert.ok(lines.includes("  زيت × 1.5 @ 5.00 = 7.50"));
  assert.ok(lines.includes("  الباقي: 7.50 USD"));
  assert.ok(lines.includes("  الباقي: 0.00 USD"));
  assert.ok(lines.includes("عدد الفواتير: 2"));
  assert.ok(lines.includes("إجمالي الفواتير: 17.50 USD"));
  assert.ok(lines.includes("إجمالي المدفوع: 10.00 USD"));
  assert.ok(lines.includes("الرصيد المتبقي عليكم: 7.50 USD"));
  assert.ok(!text.includes("رصيد افتتاحي"));
  assert.ok(!text.includes("الفترة"));
});

test("supplier statement, filtered period, opening balance and payments", () => {
  const text = statementText({
    shop: "محل", contactName: "شركة النور", side: "payable", currency: "IQD", decimals: 0,
    invoices: [inv({ id: "p", number: "P-9", kind: "purchase", date: "2026-12-01", total: 1500n, paid: 500n,
      lines: [{ name: "علب", qtyMilli: 3000n, unitMinor: 500n, discountBp: 0, taxBp: 0, total: 1500n }] })],
    totals: { invoiced: 1500n, paid: 700n, balance: 3800n, opening: 3000n },
    movements: [
      { id: "x", kind: "supplier_payment", amount: 200n, direction: -1, balanceAfter: 3800n, note: null, invoiceNumber: null, createdAt: "2026-12-02T10:00:00" },
      { id: "y", kind: "purchase_bill", amount: 1500n, direction: 1, balanceAfter: 4000n, note: null, invoiceNumber: "P-9", createdAt: "2026-12-01T10:00:00" },
    ],
    periodLabel: "هذا الشهر", now: new Date(2026, 11, 2),
  });
  assert.match(text, /^محل\nكشف حساب المورد: شركة النور/);
  assert.match(text, /فاتورة شراء P-9/);
  assert.match(text, /الفترة: هذا الشهر/);
  assert.match(text, / {2}علب × 3 @ 500 = 1,500/);
  assert.match(text, /الدفعات:\n {2}الأربعاء 2\/12\/2026 {2}دفعة مدفوعة: 200 IQD/);
  assert.match(text, /رصيد افتتاحي: 3,000 IQD/);
  assert.match(text, /المدفوع على هذه الفواتير: 500 IQD/);
  assert.match(text, /الرصيد المتبقي لكم: 3,800 IQD/);
  assert.doesNotMatch(text, /purchase_bill/);
});

test("empty statement still reads cleanly", () => {
  const text = statementText({ shop: "محل", contactName: "س", side: "receivable", currency: "USD", decimals: 2, invoices: [], totals: { invoiced: 0n, paid: 0n, balance: 0n, opening: 0n, returned: 0n } });
  assert.match(text, /لا فواتير بيع/);
  assert.match(text, /الرصيد المتبقي عليكم: 0\.00 USD/);
});

/* ---------------- loadStatement against a fake client ---------------- */
type Result = { data: unknown; error: null | { message: string } };
type Call = { table: string; filters: Array<[string, ...unknown[]]>; range?: [number, number] };

function fakeClient(opts: {
  invoices: Array<Record<string, unknown>>;
  lines: Array<Record<string, unknown>>;
  rpc: () => Result | Promise<Result>;
  invoiceError?: string;
  returns?: Array<Record<string, unknown>>;
  returnsError?: string;
}) {
  const calls: Call[] = [];
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  function builder(table: string) {
    const call: Call = { table, filters: [] };
    calls.push(call);
    const resolve = (): Result => {
      const [s, e] = call.range ?? [0, 1e9];
      if (table === "v_invoices_safe") {
        if (opts.invoiceError) return { data: null, error: { message: opts.invoiceError } };
        return { data: opts.invoices.slice(s, e + 1), error: null };
      }
      if (table === "invoice_lines") {
        const ids = new Set((call.filters.find((f) => f[0] === "in")?.[2] ?? []) as string[]);
        return { data: opts.lines.filter((l) => ids.has(l.invoice_id as string)).slice(s, e + 1), error: null };
      }
      if (table === "sales_returns") {
        if (opts.returnsError) return { data: null, error: { message: opts.returnsError } };
        const ids = new Set((call.filters.find((f) => f[0] === "in")?.[2] ?? []) as string[]);
        return { data: (opts.returns ?? []).filter((r) => ids.has(r.invoice_id as string)).slice(s, e + 1), error: null };
      }
      return { data: null, error: { message: `unexpected table ${table}` } };
    };
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "in"]) b[m] = (...args: unknown[]) => { call.filters.push([m, ...args]); return b; };
    for (const m of ["insert", "update", "upsert", "delete"]) b[m] = () => { throw new Error(`write attempted: ${m}`); };
    b.range = (s: number, e: number) => { call.range = [s, e]; return b; };
    b.then = (ok: (r: Result) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(resolve).then(ok, bad);
    return b;
  }
  const sb = {
    from: (t: string) => builder(t),
    rpc: (name: string, args: Record<string, unknown>) => { rpcCalls.push({ name, args }); return Promise.resolve().then(opts.rpc); },
  } as unknown as SupabaseClient;
  return { sb, calls, rpcCalls };
}

const head = (i: number, total: string, paid: string) => ({
  id: `inv-${i}`, number: `S-${i}`, kind: "sales", issue_date: "2026-12-01", created_at: `2026-12-01T10:00:${String(i % 60).padStart(2, "0")}Z`,
  total_minor: total, paid_minor: paid,
});
const line = (invoiceId: string, name: string | null, qty: string, unit: string, extra: Record<string, unknown> = {}) => ({
  id: `${invoiceId}-${name}`, invoice_id: invoiceId, qty_milli: qty, unit_minor: unit, discount_bp: 0, tax_bp: 0,
  products: name === null ? null : [{ name }], ...extra,
});

test("loads invoices with their lines and exact sums; ledger gives balance and payments", async () => {
  const { sb, calls, rpcCalls } = fakeClient({
    invoices: [head(2, "750", "0"), head(1, "1000", "1000")],
    lines: [
      line("inv-1", "سكر", "2000", "250"), line("inv-1", "رز", "1000", "500"),
      line("inv-2", null, "1500", "500"), line("inv-2", "ضريبي", "1000", "1000", { discount_bp: 1000, tax_bp: 500, products: { name: "ضريبي" } }),
    ],
    rpc: () => ({ data: [
      { id: "m3", kind: "receipt", amount_minor: "1000", balance_after_minor: "2750", note: "payment", created_at: "c" },
      { id: "m2", kind: "sales_invoice", amount_minor: "1000", balance_after_minor: "3750", note: "invoice #inv-1", created_at: "b" },
      { id: "m1", kind: "opening_balance", amount_minor: "2750", balance_after_minor: "2750", note: "opening", created_at: "a" },
    ], error: null }),
  });
  const s = await loadStatement(sb, CTX, "c-1", "receivable");
  assert.equal(s.invoices.length, 2);
  assert.deepEqual(s.invoices[1].lines.map((l) => [l.name, l.qtyMilli, l.unitMinor, l.total]), [["سكر", 2000n, 250n, 500n], ["رز", 1000n, 500n, 500n]]);
  assert.equal(s.invoices[0].lines[0].name, "صنف");
  assert.equal(s.invoices[0].lines[0].total, 750n);
  assert.equal(s.invoices[0].lines[1].total, 945n);
  assert.equal(s.invoices[0].date, "2026-12-01");
  assert.deepEqual(s.totals, { invoiced: 1750n, paid: 1000n, balance: 2750n, opening: 2750n, returned: 0n });
  assert.equal(s.movements.length, 3);
  assert.equal(s.movementsFailed, false);
  assert.equal(s.truncated, false);

  const invCall = calls.find((c) => c.table === "v_invoices_safe")!;
  for (const f of [["eq", "org_id", "org-1"], ["eq", "contact_id", "c-1"], ["eq", "currency", "USD"], ["eq", "status", "posted"], ["eq", "kind", "sales"]]) {
    assert.ok(invCall.filters.some((x) => JSON.stringify(x) === JSON.stringify(f)), `missing filter ${f.join(" ")}`);
  }
  assert.ok(invCall.filters.some((x) => x[0] === "order" && x[1] === "created_at" && (x[2] as { ascending: boolean }).ascending === false));
  assert.deepEqual(rpcCalls.filter((c) => c.name !== "contact_invoice_rooms"), [{ name: "get_contact_statement", args: { p_org: "org-1", p_contact: "c-1", p_side: "receivable", p_currency: "USD" } }]);
});

test("purchases for suppliers", async () => {
  const { sb, calls, rpcCalls } = fakeClient({ invoices: [], lines: [], rpc: () => ({ data: [], error: null }) });
  const s = await loadStatement(sb, CTX, "sup", "payable");
  assert.ok(calls[0].filters.some((x) => x[0] === "eq" && x[1] === "kind" && x[2] === "purchase"));
  assert.equal(rpcCalls[0].args.p_side, "payable");
  assert.equal(calls.filter((c) => c.table === "invoice_lines").length, 0);
  assert.deepEqual(s.totals, { invoiced: 0n, paid: 0n, balance: 0n, opening: 0n, returned: 0n });
});

test("pages invoices by 1000 and requests lines in chunks of at most 100 ids", async () => {
  const n = 2345;
  const invoices = Array.from({ length: n }, (_, i) => head(i, "100", "40"));
  const lines = invoices.map((h) => line(h.id, "x", "1000", "100"));
  const { sb, calls } = fakeClient({ invoices, lines, rpc: () => ({ data: null, error: { message: "nope" } }) });
  const s = await loadStatement(sb, CTX, "c", "receivable");
  const pages = calls.filter((c) => c.table === "v_invoices_safe");
  assert.deepEqual(pages.map((c) => c.range), [[0, 999], [1000, 1999], [2000, 2999]]);
  const lineCalls = calls.filter((c) => c.table === "invoice_lines");
  assert.equal(lineCalls.length, Math.ceil(n / STATEMENT_ID_CHUNK));
  const requested = lineCalls.flatMap((c) => c.filters.find((f) => f[0] === "in")![2] as string[]);
  assert.ok(lineCalls.every((c) => (c.filters.find((f) => f[0] === "in")![2] as string[]).length <= 100));
  assert.equal(new Set(requested).size, n);
  assert.ok(lineCalls.every((c) => c.filters.some((f) => f[0] === "eq" && f[1] === "org_id" && f[2] === "org-1")));
  assert.equal(s.invoices.length, n);
  assert.ok(s.invoices.every((i) => i.lines.length === 1 && i.lines[0].total === 100n));
  // RPC failed: totals fall back to the invoices.
  assert.deepEqual(s.totals, { invoiced: 234_500n, paid: 93_800n, balance: 140_700n, opening: 0n, returned: 0n });
  assert.equal(s.movementsFailed, true);
  assert.deepEqual(s.movements, []);
});

test("a chunk with more lines than one page is paged too", async () => {
  const invoices = [head(1, "1200", "0")];
  const lines = Array.from({ length: 1200 }, (_, i) => ({ ...line("inv-1", `i${i}`, "1000", "1"), id: `l${i}` }));
  const { sb, calls } = fakeClient({ invoices, lines, rpc: () => ({ data: [], error: null }) });
  const s = await loadStatement(sb, CTX, "c", "receivable");
  assert.deepEqual(calls.filter((c) => c.table === "invoice_lines").map((c) => c.range), [[0, 999], [1000, 1999]]);
  assert.equal(s.invoices[0].lines.length, 1200);
  assert.equal(s.invoices[0].lines.reduce((t, l) => t + l.total, 0n), 1200n);
});

test("caps invoice paging and flags truncation", async () => {
  const total = STATEMENT_PAGE_SIZE * STATEMENT_MAX_PAGES + 5;
  const invoices = Array.from({ length: total }, (_, i) => head(i, "1", "0"));
  const { sb, calls } = fakeClient({ invoices, lines: [], rpc: () => ({ data: [], error: null }) });
  const s = await loadStatement(sb, CTX, "c", "receivable");
  assert.equal(calls.filter((c) => c.table === "v_invoices_safe").length, STATEMENT_MAX_PAGES);
  assert.equal(s.invoices.length, STATEMENT_PAGE_SIZE * STATEMENT_MAX_PAGES);
  assert.equal(s.truncated, true);
});

test("a throwing or malformed ledger does not lose the invoices", async () => {
  const a = fakeClient({ invoices: [head(1, "500", "100")], lines: [], rpc: () => { throw new Error("network down"); } });
  const s1 = await loadStatement(a.sb, CTX, "c", "receivable");
  assert.equal(s1.movementsFailed, true);
  assert.equal(s1.totals.balance, 400n);
  const b = fakeClient({ invoices: [head(1, "500", "100")], lines: [], rpc: () => ({ data: [{ id: "x", kind: "receipt", amount_minor: "1.5", balance_after_minor: "0", note: null, created_at: "" }], error: null }) });
  const s2 = await loadStatement(b.sb, CTX, "c", "receivable");
  assert.equal(s2.movementsFailed, true);
  assert.equal(s2.totals.balance, 400n);
});

test("invoice errors fail with an Arabic message", async () => {
  const { sb } = fakeClient({ invoices: [], lines: [], invoiceError: "permission denied", rpc: () => ({ data: [], error: null }) });
  await assert.rejects(loadStatement(sb, CTX, "c", "receivable"), /^Error: تعذر تحميل فواتير كشف الحساب: permission denied$/);
  await assert.rejects(loadStatement(sb, CTX, "", "receivable"), /اختر الزبون أو المورد/);
});

test("returns: credited part lowers what is still owed, refunds do not", async () => {
  const { invoiceRemaining, invoiceReturned, sumInvoices, statementText } = await import("../src/lib/statement.ts");
  const inv = {
    id: "i1", number: "S2026-000001", kind: "sales" as const, date: "2026-04-05", createdAt: "2026-04-05T10:00:00Z",
    total: 5000n, paid: 1500n, lines: [{ name: "Kettle", qtyMilli: 5000n, unitMinor: 1000n, discountBp: 0, taxBp: 0, total: 5000n }],
    returns: [
      { number: "R2026-000001", date: "2026-04-06", total: 2000n, refund: 0n, credit: 2000n },
      { number: "R2026-000002", date: "2026-04-06", total: 3000n, refund: 1500n, credit: 1500n },
    ],
  };
  assert.deepEqual(invoiceReturned(inv), { returned: 5000n, credited: 3500n });
  assert.equal(invoiceRemaining(inv), 0n);
  assert.equal(invoiceRemaining({ total: 5000n, paid: 1500n }), 3500n);
  const sums = sumInvoices([inv]);
  assert.equal(sums.returned, 5000n);
  assert.equal(sums.remaining, 0n);
  const text = statementText({ shop: "Shop", contactName: "Rana", side: "receivable", currency: "USD", decimals: 2, invoices: [inv],
    totals: { invoiced: 5000n, paid: 1500n, balance: 0n, opening: 0n, returned: 5000n }, now: new Date(2026, 3, 7) });
  assert.match(text, /مرتجع R2026-000001/);
  assert.match(text, /إجمالي المرتجع: 50\.00 USD/);
  assert.match(text, /الباقي: 0\.00 USD/);
});

test("statement loads each invoice's returns; a failed read is flagged, never fatal", async () => {
  const rpc = (): Result => ({ data: [], error: null });
  const ok = fakeClient({
    invoices: [head(1, "5000", "1500")], lines: [line("inv-1", "Kettle", "5000", "1000")], rpc,
    returns: [{ invoice_id: "inv-1", number: "R2026-000001", return_date: "2026-04-06", total_minor: "2000", refund_minor: "0", credit_minor: "2000" }],
  });
  const s1 = await loadStatement(ok.sb, CTX, "c-1", "receivable");
  assert.equal(s1.invoices[0].returns?.length, 1);
  assert.equal(invoiceRemaining(s1.invoices[0]), 1500n);
  assert.equal(s1.totals.returned, 2000n);
  assert.equal(s1.returnsFailed, false);

  const bad = fakeClient({ invoices: [head(1, "5000", "1500")], lines: [], rpc, returnsError: "relation does not exist" });
  const s2 = await loadStatement(bad.sb, CTX, "c-1", "receivable");
  assert.equal(s2.returnsFailed, true);
  assert.equal(s2.invoices.length, 1);

  const sup = fakeClient({ invoices: [{ ...head(1, "100", "0"), kind: "purchase" }], lines: [], rpc });
  await loadStatement(sup.sb, CTX, "c-1", "payable");
  assert.equal(sup.calls.filter((c) => c.table === "sales_returns").length, 0, "suppliers have no sales returns");
});

test("a dollar-linked customer's shared statement asks for today's value and shows the rate difference", () => {
  const base = { shop: "م", contactName: "ع", side: "receivable" as const, currency: "USD", decimals: 2, invoices: TWO, totals: TOTALS };
  const up = statementText({ ...base, dueToday: 900n }).split("\n");
  assert.ok(up.includes("فرق سعر الصرف: 1.50 USD"));
  assert.ok(up.includes("الرصيد المتبقي عليكم: 9.00 USD"));
  const same = statementText({ ...base, dueToday: 750n });
  assert.ok(!same.includes("فرق سعر الصرف"));
  assert.ok(statementText(base).includes("الرصيد المتبقي عليكم: 7.50 USD"));
});

test("what is left on an invoice counts later payments, cancelled ones and supplier returns", async () => {
  const { invoiceRemaining, paidLater, sumInvoices } = await import("../src/lib/statement.ts");
  const row = { total: 9000n, paid: 0n, returns: [] };
  assert.equal(invoiceRemaining(row), 9000n, "an older server: as at the invoice");
  assert.equal(paidLater(row), 0n);
  assert.equal(invoiceRemaining({ ...row, left: 0n }), 0n);
  assert.equal(paidLater({ ...row, left: 0n }), 9000n);
  assert.equal(paidLater({ ...row, left: 0n, revalued: true }), 0n, "a drop by the rate is not a payment");
  const back = { ...row, returns: [{ number: "R", date: "2026-12-26", total: 4000n, refund: 0n, credit: 4000n }], left: 2000n };
  assert.equal(paidLater(back), 3000n);
  const full = { ...back, id: "a", number: "S", kind: "sales" as const, date: "2026-12-26", createdAt: "", lines: [] };
  assert.deepEqual(sumInvoices([full]), { invoiced: 9000n, paid: 3000n, remaining: 2000n, returned: 4000n });
  // A cancelled payment is neither a payment nor lost from the list.
  const moves = mapMovements([
    { id: "2", kind: "adjustment", amount_minor: "9000", balance_after_minor: "9000", note: "payment_cancel #x", created_at: "b" },
    { id: "1", kind: "receipt", amount_minor: "9000", balance_after_minor: "0", note: "payment", created_at: "a" },
    { id: "0", kind: "sales_invoice", amount_minor: "9000", balance_after_minor: "9000", note: "invoice", created_at: "0" },
  ], new Map());
  assert.deepEqual(moves.map((m) => [m.kind, m.direction]), [["payment_cancel", 1], ["receipt", -1], ["sales_invoice", 1]]);
  assert.equal(movementLabel("payment_cancel"), "إلغاء دفعة");
});
