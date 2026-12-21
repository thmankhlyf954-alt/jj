// Dollar-linked customer debt (دَين مربوط بالدولار): the customer owes a dollar balance; what that
// is in the shop currency today comes from the server (0058) at the shared exchange rate.

export type LinkedDebt = {
  contactId: string;
  /** Usually "USD". */
  linkCurrency: string;
  /** Shop currency of the debt (e.g. "SYP"). */
  currency: string;
  /** Linked balance in minor units of linkCurrency (cents), rounded for display. */
  linked: bigint;
  /** Today's rate (1 linkCurrency = rate currency) as exact text; null when none is set. */
  rate: string | null;
  /** Receivable as booked in the shop currency (last revaluation). */
  book: bigint;
  /** What the customer owes today in the shop currency; null without a rate. */
  due: bigint | null;
};

function big(v: unknown, what: string): bigint {
  const s = v === null || v === undefined ? "" : String(v).trim();
  if (!/^-?\d+$/.test(s)) throw new Error(`قيمة غير صالحة في الدَّين المربوط (${what})`);
  return BigInt(s);
}

export function parseLinkedDebt(raw: unknown): LinkedDebt | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r.contact_id !== "string" || typeof r.link_currency !== "string" || !r.link_currency) return null;
  return {
    contactId: r.contact_id,
    linkCurrency: r.link_currency,
    currency: String(r.currency ?? ""),
    linked: big(r.linked_minor ?? "0", "linked"),
    rate: typeof r.rate === "string" ? r.rate : null,
    book: big(r.book_minor ?? "0", "book"),
    due: r.due_minor === null || r.due_minor === undefined || r.due_minor === "" ? null : big(r.due_minor, "due"),
  };
}

export function parseLinkedDebts(raw: unknown): Map<string, LinkedDebt> {
  const out = new Map<string, LinkedDebt>();
  for (const row of Array.isArray(raw) ? raw : []) {
    const d = parseLinkedDebt(row);
    if (d) out.set(d.contactId, d);
  }
  return out;
}

/** The amount to show and to collect for a customer: today's value when linked, else the booked balance. */
export function amountDueToday(book: bigint, linked: LinkedDebt | undefined): bigint {
  return linked && linked.due !== null ? linked.due : book;
}

/** Change since the last revaluation: positive when the shop currency weakened (customer owes more). */
export function revaluationPreview(d: LinkedDebt): bigint {
  return d.due === null ? 0n : d.due - d.book;
}

/**
 * Balances with every dollar-linked customer at today's value, then only what is really owed. The
 * booked part of a linked debt can be zero while dollars are still owed (the rate rose after the
 * last payment), so settled rows are dropped after the revaluation, not before.
 */
export function debtsToday<T extends { contactId: string; side: "receivable" | "payable"; amount: bigint }>(
  rows: T[], linked: Map<string, LinkedDebt>, currency: string,
): T[] {
  return rows.map((b) => {
    const d = b.side === "receivable" ? linked.get(b.contactId) : undefined;
    return d && d.currency === currency ? { ...b, amount: amountDueToday(b.amount, d) } : b;
  }).filter((b) => b.amount > 0n);
}

/** What today's rate adds to (or takes from) the booked receivables in one currency. */
export function unbookedDifference(linked: Map<string, LinkedDebt>, currency: string): bigint {
  let t = 0n;
  for (const d of linked.values()) if (d.currency === currency) t += revaluationPreview(d);
  return t;
}

/* ---------------- أعمار الديون ---------------- */
const BUCKETS = ["overdue_60_plus", "overdue_31_60", "overdue_1_30", "current_minor"] as const;
type Bucket = (typeof BUCKETS)[number];
export type AgingTotals = Record<Bucket, string> & {
  account_side: "receivable" | "payable"; currency: string; total_minor: string; debtors_count: number;
};
export type AgingContact = Partial<Record<Bucket, string>> & {
  id: string; account_side: "receivable" | "payable"; currency: string; balance_minor: string;
  credit_limit_minor: string; utilization_pct: number;
};

/**
 * The aging report (booked values) with dollar-linked customers at today's value. Each of the
 * customer's age buckets moves in proportion; the rounding remainder goes to the oldest one in use,
 * so the buckets always add up to the total.
 */
export function agingToday<S extends AgingTotals, C extends AgingContact>(
  summary: S[], contacts: C[], linked: Map<string, LinkedDebt>,
): { summary: S[]; contacts: C[] } {
  const sums = summary.map((s) => ({ ...s }));
  const rows = contacts.map((c) => {
    const d = c.account_side === "receivable" ? linked.get(c.id) : undefined;
    if (!d || d.due === null || d.currency !== c.currency) return c;
    const old = BigInt(c.balance_minor);
    const now = d.due > 0n ? d.due : 0n;
    if (now === old) return c;

    const before = BUCKETS.map((k) => BigInt(c[k] ?? "0"));
    const aged = old > 0n && before.reduce((t, x) => t + x, 0n) === old;
    const after = aged ? before.map((x) => (x * now) / old) : [0n, 0n, 0n, now];
    if (aged) after[before.findIndex((x) => x > 0n)] += now - after.reduce((t, x) => t + x, 0n);

    let s = sums.find((x) => x.account_side === "receivable" && x.currency === c.currency);
    if (!s) {
      s = { account_side: "receivable", currency: c.currency, total_minor: "0", current_minor: "0",
        overdue_1_30: "0", overdue_31_60: "0", overdue_60_plus: "0", debtors_count: 0 } as S;
      sums.push(s);
    }
    const total: AgingTotals = s;
    total.total_minor = (BigInt(total.total_minor) + now - old).toString();
    BUCKETS.forEach((k, i) => { total[k] = (BigInt(total[k]) + after[i] - before[i]).toString(); });
    total.debtors_count += (now > 0n ? 1 : 0) - (old > 0n ? 1 : 0);

    const limit = BigInt(c.credit_limit_minor);
    return {
      ...c, balance_minor: now.toString(), ...Object.fromEntries(BUCKETS.map((k, i) => [k, after[i].toString()])),
      utilization_pct: limit > 0n ? Number((now * 200n + limit) / (limit * 2n)) : 0,
    };
  });
  return { summary: sums, contacts: rows };
}
