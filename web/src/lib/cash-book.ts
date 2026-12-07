// «الصندوق»: the daily cash book (get_cash_book, 0071). The shop currency is the only booking
// currency; the dollar figures are equivalents at the rate saved with each operation (today's box)
// or at that day's rate (the general box). Money is bigint minor units; nothing is rounded here.

export type CashDay = {
  day: string;
  /** 1 USD = rate in the shop currency on that day; null before any rate was set. */
  rate: string | null;
  cashIn: bigint;
  cashOut: bigint;
  /** Dollar cents; null when an operation of the day has no rate. */
  inUsd: bigint | null;
  outUsd: bigint | null;
  operations: number;
  /** «الصندوق العام» at the end of the day. */
  closing: bigint;
  closingUsd: bigint | null;
};

export type CashBook = {
  currency: string; decimals: number; today: string; rate: string | null;
  /** Date the current rate was set for; today's rate is missing when it is before today. */
  rateDate: string | null;
  days: CashDay[];
};

const INT = /^-?\d{1,19}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RATE = /^\d{1,18}(\.\d{1,10})?$/;

function big(v: unknown, what: string): bigint {
  if (typeof v !== "string" || !INT.test(v)) throw new Error(`قيمة غير صالحة في دفتر الصندوق (${what})`);
  return BigInt(v);
}
function bigOrNull(v: unknown, what: string): bigint | null {
  return v === null || v === undefined ? null : big(v, what);
}
function rateOrNull(v: unknown): string | null {
  return typeof v === "string" && RATE.test(v) ? v : null;
}

export function parseCashBook(data: unknown): CashBook {
  const r = (data ?? {}) as Record<string, unknown>;
  if (typeof r.currency !== "string" || !Array.isArray(r.days) || typeof r.today !== "string" || !DAY.test(r.today)) {
    throw new Error("تعذر قراءة دفتر الصندوق");
  }
  const decimals = Number(r.decimals);
  return {
    currency: r.currency,
    decimals: Number.isSafeInteger(decimals) && decimals >= 0 && decimals <= 18 ? decimals : 2,
    today: r.today,
    rate: rateOrNull(r.rate),
    rateDate: typeof r.rate_date === "string" && DAY.test(r.rate_date.slice(0, 10)) ? r.rate_date.slice(0, 10) : null,
    days: r.days.map((x) => {
      const d = (x ?? {}) as Record<string, unknown>;
      if (typeof d.day !== "string" || !DAY.test(d.day)) throw new Error("تعذر قراءة دفتر الصندوق");
      const ops = Number(d.operations);
      return {
        day: d.day,
        rate: rateOrNull(d.rate),
        cashIn: big(d.in_minor, "in"),
        cashOut: big(d.out_minor, "out"),
        inUsd: bigOrNull(d.in_usd_minor, "in usd"),
        outUsd: bigOrNull(d.out_usd_minor, "out usd"),
        operations: Number.isSafeInteger(ops) && ops >= 0 ? ops : 0,
        closing: big(d.closing_minor, "closing"),
        closingUsd: bigOrNull(d.closing_usd_minor, "closing usd"),
      };
    }),
  };
}

/** Today's row: the server always returns it first when today is in range. */
export function todayOf(book: CashBook): CashDay | null {
  return book.days.find((d) => d.day === book.today) ?? null;
}

/** True when no rate was saved for today yet (the shop should type today's rate). */
export function needsTodayRate(rateDate: string | null, today: string): boolean {
  return !rateDate || rateDate < today;
}

/** Dollar equivalent of a shop-currency amount at a rate, in cents, half away from zero (display only). */
export function usdCents(minor: bigint, rate: string | null, decimals: number): bigint | null {
  if (!rate || !RATE.test(rate)) return null;
  const [i, f = ""] = rate.split(".");
  const num = BigInt(i + f);
  if (num <= 0n) return null;
  // cents = minor × 10^(2 − decimals) / rate = minor × 10^(2 + scale) / (num × 10^decimals)
  const top = (minor < 0n ? -minor : minor) * 10n ** BigInt(2 + f.length);
  const bottom = num * 10n ** BigInt(decimals);
  const q = (2n * top + bottom) / (2n * bottom);
  return minor < 0n ? -q : q;
}
