// Read-only data layer for the premium dashboard. Nothing here writes: it only reads existing
// views and calls existing read-only database functions. Money stays bigint minor units throughout.
import type { SupabaseClient } from "@supabase/supabase-js";
import { listBalances, type ShopContext } from "./shop.ts";
import { sharedRead } from "./read-memo.ts";

export type Period = "7d" | "30d" | "12m";
export type DashLang = "ar" | "en";
type Bucket = {
  /** YYYY-MM-DD (daily) or YYYY-MM (monthly). */
  key: string;
  label: string;
  /** Full readable date or month, for tooltips. */
  title: string;
  /** Inclusive ISO dates. */
  from: string;
  to: string;
};
export type PeriodRange = { from: string; to: string; prevFrom: string; prevTo: string; buckets: Bucket[]; monthly: boolean };

const MONTHS: Record<DashLang, string[]> = {
  ar: ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"],
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
};
const WEEKDAYS: Record<DashLang, string[]> = {
  ar: ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"],
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
};

function fail(prefix: string, message?: string): never {
  throw new Error(message ? `${prefix}: ${message}` : prefix);
}

/*
 * Calendar arithmetic. The calendar date is taken from `now` in local time (like todayISO in
 * shop.ts); all stepping is then done on a UTC date so daylight-saving shifts cannot skip a day.
 */
type Day = Date; // a UTC midnight

function day(y: number, m0: number, d: number): Day {
  return new Date(Date.UTC(y, m0, d));
}
function addDays(d: Day, n: number): Day {
  return day(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + n);
}
function iso(d: Day): string {
  const y = String(d.getUTCFullYear()).padStart(4, "0");
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}
function lastOfMonth(y: number, m0: number): Day {
  return day(y, m0 + 1, 0);
}
/** Same day of month one year earlier, clamped to the month's end (29 Feb -> 28 Feb). */
function minusYear(d: Day): Day {
  const y = d.getUTCFullYear() - 1, m0 = d.getUTCMonth();
  return day(y, m0, Math.min(d.getUTCDate(), lastOfMonth(y, m0).getUTCDate()));
}

function dailyBucket(d: Day, lang: DashLang): Bucket {
  const dd = d.getUTCDate(), m = d.getUTCMonth(), y = d.getUTCFullYear();
  const wd = WEEKDAYS[lang][d.getUTCDay()];
  const key = iso(d);
  return {
    key, from: key, to: key,
    label: `${dd}/${m + 1}`,
    title: lang === "ar" ? `${wd} ${dd}/${m + 1}/${y}` : `${wd} ${dd} ${MONTHS.en[m]} ${y}`,
  };
}

export function periodRange(period: Period, lang: DashLang = "ar", now: Date = new Date()): PeriodRange {
  const today = day(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === "7d" || period === "30d") {
    const n = period === "7d" ? 7 : 30;
    const first = addDays(today, -(n - 1));
    const buckets: Bucket[] = [];
    for (let i = 0; i < n; i++) buckets.push(dailyBucket(addDays(first, i), lang));
    return {
      from: iso(first), to: iso(today),
      prevFrom: iso(addDays(first, -n)), prevTo: iso(addDays(first, -1)),
      buckets, monthly: false,
    };
  }
  if (period !== "12m") throw new Error("فترة غير معروفة");
  const y = today.getUTCFullYear(), m0 = today.getUTCMonth();
  const buckets: Bucket[] = [];
  for (let i = 11; i >= 0; i--) {
    const start = day(y, m0 - i, 1);
    const sy = start.getUTCFullYear(), sm = start.getUTCMonth();
    const end = i === 0 ? today : lastOfMonth(sy, sm);
    buckets.push({
      key: iso(start).slice(0, 7),
      label: MONTHS[lang][sm],
      title: `${MONTHS[lang][sm]} ${sy}`,
      from: iso(start), to: iso(end),
    });
  }
  const first = day(y, m0 - 11, 1);
  return {
    from: iso(first), to: iso(today),
    prevFrom: iso(minusYear(first)), prevTo: iso(minusYear(today)),
    buckets, monthly: true,
  };
}

/**
 * Exact parse of a database numeric rendered as text ("12345", "-7", "12.000") or a safe
 * integer number. null/undefined -> 0n. Throws on a non-zero fraction, garbage or an unsafe number.
 */
export function toMinor(v: string | number | null | undefined): bigint {
  if (v === null || v === undefined) return 0n;
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("قيمة مالية رقمية غير صحيحة أو تجاوزت الدقة الآمنة");
    return BigInt(v);
  }
  if (typeof v !== "string") throw new Error("قيمة مالية غير صالحة");
  const m = /^(-?\d+)(?:\.(\d+))?$/.exec(v.trim());
  if (!m) throw new Error(`قيمة مالية غير صالحة: ${v}`);
  if (m[2] && /[^0]/.test(m[2])) throw new Error(`قيمة مالية فيها كسر أصغر من الوحدة الصغرى: ${v}`);
  return BigInt(m[1]);
}

/**
 * Percentage change = (current - previous) / |previous| × 100, rounded half away from zero to one
 * decimal. Computed in bigint so large amounts lose no precision. null when previous is zero
 * (no division by zero: the UI shows "not available").
 */
export function pctChange(current: bigint, previous: bigint): number | null {
  if (previous === 0n) return null;
  const denom = previous < 0n ? -previous : previous;
  const scaled = (current - previous) * 1000n; // tenths of a percent
  const neg = scaled < 0n;
  const abs = neg ? -scaled : scaled;
  const tenths = (abs * 2n + denom) / (2n * denom);
  if (tenths === 0n) return 0;
  return (neg ? -Number(tenths) : Number(tenths)) / 10;
}

/** Profit from get_financial_summary with the same rules as loadToday in shop.ts. null on malformed input. */
export function profitFromSummary(summary: unknown, currency: string): null | { revenue: bigint; cogs: bigint; expenses: bigint; net: bigint } {
  if (!summary || typeof summary !== "object") return null;
  const accounts = (summary as { accounts?: unknown }).accounts;
  if (!Array.isArray(accounts)) return null;
  let revenue = 0n, cogs = 0n, expenses = 0n;
  try {
    for (const a of accounts as unknown[]) {
      if (!a || typeof a !== "object") return null;
      const acc = a as { code?: unknown; type?: unknown; currency?: unknown; debit?: unknown; credit?: unknown };
      if (acc.currency !== currency) continue;
      const num = (x: unknown) => toMinor(x === "" ? null : (x as string | number | null | undefined));
      const dr = num(acc.debit), cr = num(acc.credit);
      if (acc.type === "revenue") revenue += cr - dr;
      else if (acc.type === "expense" && acc.code === "5000") cogs += dr - cr;
      else if (acc.type === "expense") expenses += dr - cr;
    }
  } catch {
    return null;
  }
  return { revenue, cogs, expenses, net: revenue - cogs - expenses };
}

export type DashboardData = {
  period: Period; range: PeriodRange;
  sales: bigint; salesPrev: bigint; salesCount: number;
  purchases: bigint; purchasesPrev: bigint;
  /** null when the role may not read the summary (cashier) or on error. */
  profit: null | { revenue: bigint; cogs: bigint; expenses: bigint; net: bigint; netPrev: bigint };
  cash: bigint; inventoryValue: bigint; receivables: bigint; payables: bigint;
  series: { labels: string[]; titles: string[]; sales: bigint[]; purchases: bigint[] };
};

type Totals = {
  sales: bigint[]; purchases: bigint[]; salesTotal: bigint; purchasesTotal: bigint;
  salesCount: number; salesPrev: bigint; purchasesPrev: bigint;
};

/** Maps the server aggregate (get_dashboard_series) onto the range buckets, exactly. */
function seriesFromServer(data: unknown, range: PeriodRange): Totals {
  const d = (data ?? {}) as { buckets?: Array<{ k?: string; sales?: string; purchases?: string }>; sales?: string; purchases?: string;
    sales_count?: number; sales_prev?: string; purchases_prev?: string };
  const byKey = new Map<string, { s: bigint; p: bigint }>();
  for (const b of Array.isArray(d.buckets) ? d.buckets : []) {
    if (typeof b?.k === "string") byKey.set(b.k, { s: toMinor(b.sales), p: toMinor(b.purchases) });
  }
  return {
    sales: range.buckets.map((x) => byKey.get(x.key)?.s ?? 0n),
    purchases: range.buckets.map((x) => byKey.get(x.key)?.p ?? 0n),
    salesTotal: toMinor(d.sales), purchasesTotal: toMinor(d.purchases),
    salesCount: Number.isSafeInteger(d.sales_count) ? (d.sales_count as number) : 0,
    salesPrev: toMinor(d.sales_prev), purchasesPrev: toMinor(d.purchases_prev),
  };
}

/** The figures of the charts, added up in the database. */
async function loadSeries(sb: SupabaseClient, ctx: ShopContext, range: PeriodRange): Promise<Totals> {
  const { data, error } = await sb.rpc("get_dashboard_series", {
    p_org: ctx.orgId, p_currency: ctx.currency, p_from: range.from, p_to: range.to,
    p_prev_from: range.prevFrom, p_prev_to: range.prevTo, p_monthly: range.monthly,
  });
  if (error) fail("تعذر تحميل المبيعات والمشتريات", error.message);
  return seriesFromServer(data, range);
}

export async function loadDashboard(sb: SupabaseClient, ctx: ShopContext, period: Period, lang: DashLang = "ar"): Promise<DashboardData> {
  const range = periodRange(period, lang);
  const [b, summary, summaryPrev, dash, balances] = await Promise.all([
    loadSeries(sb, ctx, range),
    sharedRead(`fin:${ctx.orgId}:${range.from}:${range.to}`, () => sb.rpc("get_financial_summary", { p_org: ctx.orgId, p_from: range.from, p_to: range.to })),
    sharedRead(`fin:${ctx.orgId}:${range.prevFrom}:${range.prevTo}`, () => sb.rpc("get_financial_summary", { p_org: ctx.orgId, p_from: range.prevFrom, p_to: range.prevTo })),
    sharedRead(`exec:${ctx.orgId}`, () => sb.rpc("get_executive_dashboard", { p_org: ctx.orgId, p_stagnant_days: 30 })),
    listBalances(sb, ctx),
  ]);
  if (dash.error) fail("تعذر تحميل الأرقام", dash.error.message);

  const financials = (dash.data as { store_financials?: unknown } | null)?.store_financials;
  const mine = (Array.isArray(financials) ? financials : [])
    .find((r: { currency?: unknown } | null) => r?.currency === ctx.currency) as
    { cash?: string | number | null; inventory_value?: string | number | null } | undefined;

  // Cashiers are not allowed to read the summary: that is not an error for the dashboard.
  let profit: DashboardData["profit"] = null;
  if (!summary.error && !summaryPrev.error) {
    const cur = profitFromSummary(summary.data, ctx.currency);
    const prev = profitFromSummary(summaryPrev.data, ctx.currency);
    if (cur && prev) profit = { ...cur, netPrev: prev.net };
  }

  return {
    period, range,
    sales: b.salesTotal, salesPrev: b.salesPrev, salesCount: b.salesCount,
    purchases: b.purchasesTotal, purchasesPrev: b.purchasesPrev,
    profit,
    cash: toMinor(mine?.cash),
    inventoryValue: toMinor(mine?.inventory_value),
    receivables: balances.filter((x) => x.side === "receivable").reduce((t, x) => t + x.amount, 0n),
    payables: balances.filter((x) => x.side === "payable").reduce((t, x) => t + x.amount, 0n),
    series: {
      labels: range.buckets.map((x) => x.label),
      titles: range.buckets.map((x) => x.title),
      sales: b.sales, purchases: b.purchases,
    },
  };
}
