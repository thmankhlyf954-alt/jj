import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  pctChange, toMinor, periodRange, bucketize, profitFromSummary, loadDashboard,
  type PeriodRange,
} from "../src/lib/dashboard.ts";
import type { ShopContext } from "../src/lib/shop.ts";

/* ---------------- pctChange ---------------- */
test("pctChange: increase, decrease and no change", () => {
  assert.equal(pctChange(150n, 100n), 50);
  assert.equal(pctChange(50n, 100n), -50);
  assert.equal(pctChange(100n, 100n), 0);
  assert.equal(pctChange(0n, 100n), -100);
});

test("pctChange: zero previous never divides by zero", () => {
  assert.equal(pctChange(100n, 0n), null);
  assert.equal(pctChange(0n, 0n), null);
  assert.equal(pctChange(-5n, 0n), null);
});

test("pctChange: negative previous uses its absolute value", () => {
  // loss of 100 -> profit of 50: (50 - -100) / 100 = +150%
  assert.equal(pctChange(50n, -100n), 150);
  // loss grows from 100 to 200: (-200 - -100) / 100 = -100%
  assert.equal(pctChange(-200n, -100n), -100);
});

test("pctChange: rounds half away from zero to one decimal, exactly for huge amounts", () => {
  assert.equal(pctChange(1n, 3n), -66.7); // -66.666…
  assert.equal(pctChange(2n, 3n), -33.3);
  assert.equal(pctChange(4n, 3n), 33.3);
  assert.equal(pctChange(1001n, 1000n), 0.1);
  assert.equal(pctChange(10005n, 10000n), 0.1); // 0.05 -> 0.1
  assert.equal(pctChange(9995n, 10000n), -0.1); // -0.05 -> -0.1
  assert.equal(pctChange(100000n, 100001n), 0); // tiny change rounds to 0 (not -0)
  assert.ok(!Object.is(pctChange(100000n, 100001n), -0));
  const big = 9_000_000_000_000_000_000n;
  assert.equal(pctChange(big * 2n, big), 100);
});

/* ---------------- toMinor ---------------- */
test("toMinor parses exact numeric text and safe integers", () => {
  assert.equal(toMinor("12345"), 12345n);
  assert.equal(toMinor("-7"), -7n);
  assert.equal(toMinor("12.000"), 12n);
  assert.equal(toMinor("-3.0"), -3n);
  assert.equal(toMinor("0"), 0n);
  assert.equal(toMinor("123456789012345678901234567890"), 123456789012345678901234567890n);
  assert.equal(toMinor(42), 42n);
  assert.equal(toMinor(-42), -42n);
  assert.equal(toMinor(null), 0n);
  assert.equal(toMinor(undefined), 0n);
});

test("toMinor rejects fractions, garbage and unsafe numbers", () => {
  assert.throws(() => toMinor("1.5"));
  assert.throws(() => toMinor("1.0001"));
  assert.throws(() => toMinor("abc"));
  assert.throws(() => toMinor("12abc"));
  assert.throws(() => toMinor(""));
  assert.throws(() => toMinor("1e3"));
  assert.throws(() => toMinor("--1"));
  assert.throws(() => toMinor(1.5));
  assert.throws(() => toMinor(Number.MAX_SAFE_INTEGER + 1));
  assert.throws(() => toMinor(Number.NaN));
  assert.throws(() => toMinor(Number.POSITIVE_INFINITY));
});

/* ---------------- periodRange ---------------- */
// Thursday 3 December 2026, mid-morning local time.
const NOW = new Date(2026, 11, 3, 10, 30);

test("periodRange 7d: seven daily buckets ending today, previous seven days before", () => {
  const r = periodRange("7d", "ar", NOW);
  assert.equal(r.monthly, false);
  assert.equal(r.from, "2026-11-27");
  assert.equal(r.to, "2026-12-03");
  assert.equal(r.prevFrom, "2026-11-20");
  assert.equal(r.prevTo, "2026-11-26");
  assert.equal(r.buckets.length, 7);
  assert.deepEqual(r.buckets.map((b) => b.key), ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.deepEqual(r.buckets.map((b) => b.label), ["27/11", "28/11", "29/11", "30/11", "1/12", "2/12", "3/12"]);
  const last = r.buckets[6];
  assert.equal(last.from, "2026-12-03");
  assert.equal(last.to, "2026-12-03");
  assert.equal(last.title, "الخميس 3/12/2026");
  assert.equal(periodRange("7d", "en", NOW).buckets[6].title, "Thu 3 Dec 2026");
  assert.equal(periodRange("7d", "en", NOW).buckets[0].title, "Fri 27 Nov 2026");
});

test("periodRange defaults to Arabic", () => {
  assert.deepEqual(periodRange("7d", undefined, NOW), periodRange("7d", "ar", NOW));
});

test("periodRange 30d: thirty days ending today, previous thirty days before", () => {
  const r = periodRange("30d", "en", NOW);
  assert.equal(r.buckets.length, 30);
  assert.equal(r.from, "2026-11-04");
  assert.equal(r.to, "2026-12-03");
  assert.equal(r.prevFrom, "2026-10-05");
  assert.equal(r.prevTo, "2026-11-03");
  assert.equal(r.buckets[0].key, "2026-11-04");
  assert.equal(r.buckets[29].key, "2026-12-03");
  // every day appears exactly once, consecutively
  assert.equal(new Set(r.buckets.map((b) => b.key)).size, 30);
});

test("periodRange 30d crosses a year boundary and leap day", () => {
  const r = periodRange("30d", "ar", new Date(2028, 0, 10, 0, 5));
  assert.equal(r.from, "2027-12-12");
  assert.equal(r.to, "2028-01-10");
  assert.equal(r.prevTo, "2027-12-11");
  assert.equal(r.prevFrom, "2027-11-12");
  const leap = periodRange("7d", "ar", new Date(2028, 2, 2, 23, 59));
  assert.deepEqual(leap.buckets.map((b) => b.key), ["2028-02-25", "2028-02-26", "2028-02-27", "2028-02-28", "2028-02-29", "2028-03-01", "2028-03-02"]);
});

test("periodRange 12m: current month and eleven before, crossing a year boundary", () => {
  const r = periodRange("12m", "ar", new Date(2026, 2, 15, 12)); // 15 March 2026
  assert.equal(r.monthly, true);
  assert.equal(r.buckets.length, 12);
  assert.equal(r.from, "2025-04-01");
  assert.equal(r.to, "2026-03-15");
  assert.equal(r.prevFrom, "2024-04-01");
  assert.equal(r.prevTo, "2025-03-15");
  assert.deepEqual(r.buckets.map((b) => b.key), [
    "2025-04", "2025-05", "2025-06", "2025-07", "2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03",
  ]);
  assert.deepEqual(r.buckets.map((b) => b.label), [
    "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر", "يناير", "فبراير", "مارس",
  ]);
  assert.equal(r.buckets[8].title, "ديسمبر 2025");
  assert.equal(r.buckets[9].title, "يناير 2026");
  assert.equal(r.buckets[10].from, "2026-02-01");
  assert.equal(r.buckets[10].to, "2026-02-28");
  assert.equal(r.buckets[11].from, "2026-03-01");
  assert.equal(r.buckets[11].to, "2026-03-15"); // current month ends today

  const en = periodRange("12m", "en", new Date(2026, 2, 15, 12));
  assert.deepEqual(en.buckets.map((b) => b.label), ["Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb", "Mar"]);
  assert.equal(en.buckets[8].title, "Dec 2025");
});

test("periodRange 12m in December and on a leap day", () => {
  const dec = periodRange("12m", "en", NOW);
  assert.equal(dec.from, "2026-01-01");
  assert.equal(dec.buckets[0].key, "2026-01");
  assert.equal(dec.buckets[11].key, "2026-12");
  const leap = periodRange("12m", "ar", new Date(2028, 1, 29, 9));
  assert.equal(leap.to, "2028-02-29");
  assert.equal(leap.prevTo, "2027-02-28");
  assert.equal(leap.from, "2027-03-01");
  assert.equal(leap.prevFrom, "2026-03-01");
});

/* ---------------- bucketize ---------------- */
test("bucketize sums exact bigint amounts per day and previous totals", () => {
  const r = periodRange("7d", "ar", NOW); // 2026-11-27 .. 2026-12-03, prev 2026-11-20 .. 2026-11-26
  const out = bucketize([
    { issue_date: "2026-11-27", kind: "sales", total_minor: "100" },
    { issue_date: "2026-11-27", kind: "sales", total_minor: "9007199254740993" }, // beyond float precision
    { issue_date: "2026-12-03", kind: "sales", total_minor: 5 },
    { issue_date: "2026-12-01", kind: "purchase", total_minor: "70.000" },
    { issue_date: "2026-11-20", kind: "sales", total_minor: "11" }, // prev
    { issue_date: "2026-11-26", kind: "purchase", total_minor: "22" }, // prev
    { issue_date: "2026-11-19", kind: "sales", total_minor: "999" }, // too old
    { issue_date: "2026-12-04", kind: "sales", total_minor: "999" }, // future
    { issue_date: "2026-12-02", kind: "sales_return", total_minor: "999" }, // unknown kind
    { issue_date: "2026-12-02", kind: "sales", total_minor: null },
  ], r);
  assert.deepEqual(out.sales, [9007199254741093n, 0n, 0n, 0n, 0n, 0n, 5n]);
  assert.deepEqual(out.purchases, [0n, 0n, 0n, 0n, 70n, 0n, 0n]);
  assert.equal(out.salesTotal, 9007199254741098n);
  assert.equal(out.purchasesTotal, 70n);
  assert.equal(out.salesCount, 4); // the null-total sale counts, prev/out-of-range ones do not
  assert.equal(out.salesPrev, 11n);
  assert.equal(out.purchasesPrev, 22n);
});

test("bucketize groups by month for the 12 month range", () => {
  const r: PeriodRange = periodRange("12m", "ar", new Date(2026, 2, 15, 12));
  const out = bucketize([
    { issue_date: "2025-04-01", kind: "sales", total_minor: "1" },
    { issue_date: "2025-04-30", kind: "sales", total_minor: "2" },
    { issue_date: "2025-12-31", kind: "purchase", total_minor: "3" },
    { issue_date: "2026-01-01", kind: "purchase", total_minor: "4" },
    { issue_date: "2026-03-15", kind: "sales", total_minor: "8" },
    { issue_date: "2026-03-16", kind: "sales", total_minor: "1000" }, // after today
    { issue_date: "2025-03-31", kind: "sales", total_minor: "1000" }, // in neither range (after prevTo)
    { issue_date: "2025-03-15", kind: "sales", total_minor: "16" }, // prevTo
    { issue_date: "2024-04-01", kind: "purchase", total_minor: "32" }, // prevFrom
    { issue_date: "2024-03-31", kind: "purchase", total_minor: "1000" }, // too old
  ], r);
  assert.equal(out.sales[0], 3n);
  assert.equal(out.sales[11], 8n);
  assert.equal(out.purchases[8], 3n);
  assert.equal(out.purchases[9], 4n);
  assert.equal(out.salesTotal, 11n);
  assert.equal(out.purchasesTotal, 7n);
  assert.equal(out.salesCount, 3);
  assert.equal(out.salesPrev, 16n);
  assert.equal(out.purchasesPrev, 32n);
});

test("bucketize rejects an invoice total with a fraction instead of rounding it", () => {
  const r = periodRange("7d", "ar", NOW);
  assert.throws(() => bucketize([{ issue_date: "2026-12-03", kind: "sales", total_minor: "1.5" }], r));
});

/* ---------------- profitFromSummary ---------------- */
const SUMMARY = {
  total_entries: 4,
  accounts: [
    { code: "4000", type: "revenue", currency: "USD", debit: "100", credit: "10100" },
    { code: "4100", type: "revenue", currency: "USD", debit: "0", credit: "500.000" },
    { code: "5000", type: "expense", currency: "USD", debit: "6000", credit: "0" },
    { code: "5100", type: "expense", currency: "USD", debit: "1200", credit: "200" },
    { code: "1000", type: "asset", currency: "USD", debit: "99999", credit: "0" },
    { code: "4000", type: "revenue", currency: "EUR", debit: "0", credit: "77777" },
    { code: "5000", type: "expense", currency: "EUR", debit: "88888", credit: "0" },
  ],
};

test("profitFromSummary follows loadToday rules and filters by currency", () => {
  assert.deepEqual(profitFromSummary(SUMMARY, "USD"), { revenue: 10500n, cogs: 6000n, expenses: 1000n, net: 3500n });
  assert.deepEqual(profitFromSummary(SUMMARY, "EUR"), { revenue: 77777n, cogs: 88888n, expenses: 0n, net: -11111n });
  assert.deepEqual(profitFromSummary({ accounts: [] }, "USD"), { revenue: 0n, cogs: 0n, expenses: 0n, net: 0n });
  assert.deepEqual(profitFromSummary(SUMMARY, "SAR"), { revenue: 0n, cogs: 0n, expenses: 0n, net: 0n });
});

test("profitFromSummary returns null for garbage input", () => {
  assert.equal(profitFromSummary(null, "USD"), null);
  assert.equal(profitFromSummary(undefined, "USD"), null);
  assert.equal(profitFromSummary("nope", "USD"), null);
  assert.equal(profitFromSummary(42, "USD"), null);
  assert.equal(profitFromSummary({}, "USD"), null);
  assert.equal(profitFromSummary({ accounts: "x" }, "USD"), null);
  assert.equal(profitFromSummary({ accounts: [null] }, "USD"), null);
  assert.equal(profitFromSummary({ accounts: [{ code: "4000", type: "revenue", currency: "USD", debit: "0", credit: "abc" }] }, "USD"), null);
  assert.equal(profitFromSummary({ accounts: [{ code: "4000", type: "revenue", currency: "USD", debit: "0", credit: "1.5" }] }, "USD"), null);
});

/* ---------------- loadDashboard with a fake client ---------------- */
type Result = { data: unknown; error: null | { message: string } };
type Call = { table: string; filters: Array<[string, ...unknown[]]>; range?: [number, number] };

function fakeClient(opts: {
  invoicePage: (start: number, end: number) => Result;
  rpc: (name: string, args: Record<string, unknown>) => Result;
  balances?: Result;
}) {
  const calls: Call[] = [];
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const forbidden = new Set(["insert", "update", "upsert", "delete"]);
  function builder(table: string) {
    const call: Call = { table, filters: [] };
    calls.push(call);
    const resolve = (): Result => {
      if (table === "v_invoices_safe") return opts.invoicePage(call.range![0], call.range![1]);
      if (table === "v_contact_balances") return opts.balances ?? { data: [], error: null };
      return { data: null, error: { message: `unexpected table ${table}` } };
    };
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "gte", "lte", "order", "not", "in", "limit"]) {
      b[m] = (...args: unknown[]) => { call.filters.push([m, ...args]); return b; };
    }
    for (const m of forbidden) b[m] = () => { throw new Error(`write attempted: ${m}`); };
    b.range = (s: number, e: number) => { call.range = [s, e]; return b; };
    b.then = (ok: (r: Result) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(resolve).then(ok, bad);
    return b;
  }
  const sb = {
    from: (t: string) => builder(t),
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return Promise.resolve(opts.rpc(name, args));
    },
  } as unknown as SupabaseClient;
  return { sb, calls, rpcCalls };
}

const CTX: ShopContext = {
  userId: "u", email: "a@b.c", orgId: "org-1", orgName: "محل", role: "owner", currency: "USD", decimals: 2,
  branchId: "br", cashboxId: "cb", planCode: "shop", periodEnd: null, isPlatformOwner: false,
};

const DASH = {
  store_financials: [
    { currency: "EUR", cash: "1", inventory_value: "2" },
    { currency: "USD", cash: "123456789012345678901", inventory_value: "4500.000" },
  ],
  stagnant_draft_invoices: 0,
};

let LINKED: unknown[] = [];
function ownerRpc(name: string, args: Record<string, unknown>): Result {
  if (name === "get_executive_dashboard") return { data: DASH, error: null };
  // Databases without migration 0052: the dashboard falls back to paging invoices.
  if (name === "get_dashboard_series") return { data: null, error: { message: "Could not find the function public.get_dashboard_series in the schema cache", code: "PGRST202" } as never };
  if (name === "get_financial_summary") {
    // current period: profit 3500; previous period: smaller revenue
    const isPrev = args.p_to !== periodRange("7d").to;
    return isPrev
      ? { data: { accounts: [{ code: "4000", type: "revenue", currency: "USD", debit: "0", credit: "1000" }] }, error: null }
      : { data: SUMMARY, error: null };
  }
  if (name === "list_linked_debts") return { data: LINKED, error: null };
  return { data: null, error: { message: `unexpected rpc ${name}` } };
}

const BALANCES: Result = {
  data: [
    { contact_id: "c1", name: "زبون", phone: null, account_side: "receivable", currency: "USD", balance_minor: "300" },
    { contact_id: "c2", name: "زبون2", phone: null, account_side: "receivable", currency: "USD", balance_minor: "200" },
    { contact_id: "s1", name: "مورد", phone: null, account_side: "payable", currency: "USD", balance_minor: "150" },
    { contact_id: "s2", name: "مورد2", phone: null, account_side: "payable", currency: "USD", balance_minor: "-50" }, // ignored by listBalances
  ],
  error: null,
};

function rowsOn(date: string, n: number, kind = "sales", total = "1") {
  return Array.from({ length: n }, () => ({ issue_date: date, kind, total_minor: total }));
}

test("loadDashboard aggregates everything for an owner and stops paging on a short page", async () => {
  const r = periodRange("7d");
  const pages = [
    [...rowsOn(r.prevFrom, 400, "sales", "2"), ...rowsOn(r.from, 600, "sales", "3")],
    [...rowsOn(r.to, 10, "purchase", "7"), ...rowsOn(r.to, 5, "sales", "100")],
  ];
  const { sb, calls, rpcCalls } = fakeClient({
    invoicePage: (start) => ({ data: pages[start / 1000] ?? [], error: null }),
    rpc: ownerRpc,
    balances: BALANCES,
  });
  const d = await loadDashboard(sb, CTX, "7d", "en");

  const inv = calls.filter((c) => c.table === "v_invoices_safe");
  assert.equal(inv.length, 2);
  assert.deepEqual(inv.map((c) => c.range), [[0, 999], [1000, 1999]]);
  assert.deepEqual(inv[0].filters, [
    ["select", "issue_date, kind, total_minor"],
    ["eq", "org_id", "org-1"], ["eq", "status", "posted"], ["eq", "currency", "USD"],
    ["gte", "issue_date", r.prevFrom], ["lte", "issue_date", r.to],
    ["order", "issue_date"], ["order", "id"],
  ]);

  assert.equal(d.period, "7d");
  assert.equal(d.truncated, false);
  assert.equal(d.sales, 600n * 3n + 500n);
  assert.equal(d.salesCount, 605);
  assert.equal(d.salesPrev, 800n);
  assert.equal(d.purchases, 70n);
  assert.equal(d.purchasesPrev, 0n);
  assert.deepEqual(d.series.sales, [1800n, 0n, 0n, 0n, 0n, 0n, 500n]);
  assert.deepEqual(d.series.purchases, [0n, 0n, 0n, 0n, 0n, 0n, 70n]);
  assert.equal(d.series.labels.length, 7);
  assert.deepEqual(d.series.labels, periodRange("7d", "en").buckets.map((b) => b.label));
  assert.deepEqual(d.series.titles, periodRange("7d", "en").buckets.map((b) => b.title));
  assert.match(d.series.titles[6], /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{1,2} [A-Z][a-z]{2} \d{4}$/);

  assert.deepEqual(d.profit, { revenue: 10500n, cogs: 6000n, expenses: 1000n, net: 3500n, netPrev: 1000n });
  assert.equal(d.cash, 123456789012345678901n);
  assert.equal(d.inventoryValue, 4500n);
  assert.equal(d.receivables, 500n);
  assert.equal(d.payables, 150n);

  const sums = rpcCalls.filter((c) => c.name === "get_financial_summary").map((c) => c.args);
  assert.deepEqual(sums, [
    { p_org: "org-1", p_from: r.from, p_to: r.to },
    { p_org: "org-1", p_from: r.prevFrom, p_to: r.prevTo },
  ]);
  assert.deepEqual(rpcCalls.find((c) => c.name === "get_executive_dashboard")?.args, { p_org: "org-1", p_stagnant_days: 30 });
  assert.equal(rpcCalls.length, 5);
});

test("loadDashboard uses the server aggregate and loads no invoice rows", async () => {
  const r = periodRange("7d");
  const { sb, calls, rpcCalls } = fakeClient({
    invoicePage: () => ({ data: [], error: null }),
    rpc: (name, args) => name === "get_dashboard_series"
      ? { data: { buckets: [{ k: r.to, sales: "123456789012345678901", purchases: "70" }, { k: "1999-01-01", sales: "5", purchases: "5" }],
          sales: "123456789012345678901", purchases: "70", sales_count: 9, sales_prev: "800", purchases_prev: "0" }, error: null }
      : ownerRpc(name, args),
    balances: BALANCES,
  });
  const d = await loadDashboard(sb, CTX, "7d", "en");
  assert.equal(calls.filter((c) => c.table === "v_invoices_safe").length, 0, "no invoice pages requested");
  assert.equal(d.sales, 123456789012345678901n);
  assert.equal(d.salesCount, 9);
  assert.equal(d.salesPrev, 800n);
  assert.deepEqual(d.series.sales, [0n, 0n, 0n, 0n, 0n, 0n, 123456789012345678901n], "unknown bucket keys are ignored");
  assert.equal(d.truncated, false);
  const arg = rpcCalls.find((c) => c.name === "get_dashboard_series")?.args;
  assert.deepEqual(arg, { p_org: "org-1", p_currency: "USD", p_from: r.from, p_to: r.to, p_prev_from: r.prevFrom, p_prev_to: r.prevTo, p_monthly: false });
});

test("loadDashboard surfaces a real server error instead of guessing", async () => {
  const { sb } = fakeClient({
    invoicePage: () => ({ data: [], error: null }),
    rpc: (name, args) => name === "get_dashboard_series" ? { data: null, error: { message: "forbidden" } } : ownerRpc(name, args),
    balances: BALANCES,
  });
  await assert.rejects(loadDashboard(sb, CTX, "7d"), /forbidden/);
});

test("loadDashboard stops at 25 full pages and flags the result as truncated", async () => {
  const r = periodRange("30d");
  let pagesServed = 0;
  const { sb, calls } = fakeClient({
    invoicePage: () => { pagesServed++; return { data: rowsOn(r.to, 1000), error: null }; },
    rpc: ownerRpc,
  });
  const d = await loadDashboard(sb, CTX, "30d");
  assert.equal(pagesServed, 25);
  assert.equal(calls.filter((c) => c.table === "v_invoices_safe").at(-1)?.range?.[0], 24_000);
  assert.equal(d.truncated, true);
  assert.equal(d.salesCount, 25_000);
  assert.equal(d.sales, 25_000n);
});

test("loadDashboard: exactly one full page followed by an empty page is not truncated", async () => {
  const r = periodRange("7d");
  const { sb } = fakeClient({
    invoicePage: (start) => ({ data: start === 0 ? rowsOn(r.to, 1000) : [], error: null }),
    rpc: ownerRpc,
  });
  const d = await loadDashboard(sb, CTX, "7d");
  assert.equal(d.truncated, false);
  assert.equal(d.salesCount, 1000);
});

test("loadDashboard for a cashier: forbidden summary gives profit null, everything else loads", async () => {
  const { sb } = fakeClient({
    invoicePage: () => ({ data: [], error: null }),
    rpc: (name, args) => name === "get_financial_summary"
      ? { data: null, error: { message: "forbidden" } }
      : ownerRpc(name, args),
    balances: BALANCES,
  });
  const d = await loadDashboard(sb, CTX, "12m", "ar");
  assert.equal(d.profit, null);
  assert.equal(d.cash, 123456789012345678901n);
  assert.equal(d.receivables, 500n);
  assert.equal(d.series.sales.length, 12);
  assert.ok(d.series.sales.every((x) => x === 0n));
});

test("loadDashboard: a failing previous-period summary also hides profit", async () => {
  const { sb } = fakeClient({
    invoicePage: () => ({ data: [], error: null }),
    rpc: (name, args) => name === "get_financial_summary" && args.p_to !== periodRange("7d").to
      ? { data: null, error: { message: "boom" } }
      : ownerRpc(name, args),
  });
  assert.equal((await loadDashboard(sb, CTX, "7d")).profit, null);
});

test("loadDashboard: missing currency row gives zero cash and inventory", async () => {
  const { sb } = fakeClient({
    invoicePage: () => ({ data: [], error: null }),
    rpc: (name, args) => name === "get_executive_dashboard"
      ? { data: { store_financials: [{ currency: "EUR", cash: "9", inventory_value: "9" }] }, error: null }
      : ownerRpc(name, args),
  });
  const d = await loadDashboard(sb, CTX, "7d");
  assert.equal(d.cash, 0n);
  assert.equal(d.inventoryValue, 0n);
});

test("loadDashboard throws Arabic errors when invoices or the dashboard fail", async () => {
  const bad = fakeClient({
    invoicePage: () => ({ data: null, error: { message: "permission denied" } }),
    rpc: ownerRpc,
  });
  await assert.rejects(loadDashboard(bad.sb, CTX, "7d"), /^Error: تعذر تحميل المبيعات والمشتريات: permission denied$/);

  const badDash = fakeClient({
    invoicePage: () => ({ data: [], error: null }),
    rpc: (name, args) => name === "get_executive_dashboard" ? { data: null, error: { message: "forbidden" } } : ownerRpc(name, args),
  });
  await assert.rejects(loadDashboard(badDash.sb, CTX, "7d"), /^Error: تعذر تحميل الأرقام: forbidden$/);
});

test("the debts figure uses today's value of dollar-linked customers", async () => {
  LINKED = [{ contact_id: "c1", link_currency: "TRY", currency: "USD", linked_minor: "10", rate: "1", book_minor: "300", due_minor: "450" }];
  try {
    const { sb } = fakeClient({ invoicePage: () => ({ data: [], error: null }), rpc: ownerRpc, balances: BALANCES });
    const d = await loadDashboard(sb, { ...CTX, orgId: "org-linked" }, "7d", "en");
    assert.equal(d.receivables, 650n);
    assert.equal(d.payables, 150n);
  } finally { LINKED = []; }
});
