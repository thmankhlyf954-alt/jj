// The four boxes of the shop, as the owner sees the money (get_shop_boxes, 0083):
//   cash   — the money in the cash boxes;
//   stock  — the value of the goods on the shelf (goes up when goods come in, down at cost when sold);
//   profit — sales less the cost of what was sold; split into collected and still in customers' debts
//            (a credit sale's profit comes in with each payment, in proportion);
//   general — what the shop is worth: cash + goods + what customers owe − what the shop owes.
// Exact BigInt minor units; nothing is rounded here.

export type ShopBoxes = {
  currency: string;
  cash: bigint;
  otherCash: Array<{ currency: string; minor: bigint }>;
  stock: bigint;
  receivable: bigint;
  payable: bigint;
  profit: bigint;
  collected: bigint;
  pending: bigint;
  expenses: bigint;
  worth: bigint;
  other: bigint;
};

const DIGITS = /^-?\d{1,20}$/;
function big(v: unknown, what: string): bigint {
  const s = typeof v === "string" ? v.trim() : typeof v === "number" && Number.isSafeInteger(v) ? String(v) : "";
  if (!DIGITS.test(s)) throw new Error(`رقم غير صالح في صناديق المحل (${what})`);
  return BigInt(s);
}

/** Refuses a missing or malformed figure instead of showing a zero that would look right. */
export function parseShopBoxes(raw: unknown): ShopBoxes {
  if (!raw || typeof raw !== "object") throw new Error("صناديق المحل غير صالحة");
  const o = raw as Record<string, unknown>;
  const currency = String(o.currency ?? "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("عملة المحل غير صالحة في الصناديق");
  const otherRaw = Array.isArray(o.other_cash) ? o.other_cash : [];
  const b: ShopBoxes = {
    currency,
    cash: big(o.cash_minor, "cash"),
    otherCash: otherRaw.map((x) => {
      const r = x as Record<string, unknown>;
      return { currency: String(r.currency ?? "").toUpperCase(), minor: big(r.minor, "other cash") };
    }).filter((x) => x.minor !== 0n),
    stock: big(o.stock_minor, "stock"),
    receivable: big(o.receivable_minor, "receivable"),
    payable: big(o.payable_minor, "payable"),
    profit: big(o.profit_minor, "profit"),
    collected: big(o.collected_profit_minor, "collected"),
    pending: big(o.pending_profit_minor, "pending"),
    expenses: big(o.expenses_minor, "expenses"),
    worth: big(o.worth_minor, "worth"),
    other: big(o.other_minor, "other"),
  };
  // The server builds these to add up; if they ever do not, refuse rather than show wrong boxes.
  if (b.collected + b.pending !== b.profit) throw new Error("أرقام الأرباح لا تتطابق");
  if (b.cash + b.stock + b.receivable - b.payable + b.other !== b.worth) throw new Error("مجموع الصناديق لا يطابق قيمة المحل");
  return b;
}

/** Share of the profit already collected, in whole percent (0–100), for the progress bar. */
export function collectedPercent(b: Pick<ShopBoxes, "profit" | "collected">): number {
  if (b.profit <= 0n) return b.collected > 0n ? 100 : 0;
  const c = b.collected < 0n ? 0n : b.collected > b.profit ? b.profit : b.collected;
  return Number((c * 100n) / b.profit);
}

/** Net profit after expenses. */
export function netProfit(b: Pick<ShopBoxes, "profit" | "expenses">): bigint {
  return b.profit - b.expenses;
}

/**
 * The boxes with dollar-linked debts at today's rate instead of their last booked value.
 * A gain is profit still in the debts, as the server counts it once booked. A loss is taken from the
 * profit still in the debts first, then from the rest; the server, once it is booked, may split the
 * same total differently between "in debts" and "collected". Total profit and worth always agree.
 */
export function revalueBoxes(b: ShopBoxes, difference: bigint): ShopBoxes {
  if (difference === 0n) return b;
  const floor = b.pending < 0n ? b.pending : 0n;
  const pending = b.pending + difference < floor ? floor : b.pending + difference;
  const profit = b.profit + difference;
  return { ...b, receivable: b.receivable + difference, worth: b.worth + difference, profit, pending, collected: profit - pending };
}
