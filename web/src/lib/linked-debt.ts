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
