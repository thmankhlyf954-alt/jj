// Pure helpers for dates, WhatsApp links and receipts in the shop interface (no network, unit-tested).
import { computeLine } from "./invoice.ts";
import { formatMinor } from "./money.ts";
import { formatRate } from "./fx.ts";

const DAYS = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

export function arabicWeekday(d: Date): string {
  return DAYS[d.getDay()];
}

/** «الثلاثاء 1/12/2026»: day name plus a numeric date, which reads the same in every Arabic country. */
export function arabicDate(d: Date): string {
  return `${arabicWeekday(d)} ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
}

export function clock(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Country calling code guessed from the shop currency, used only for local numbers that start with 0. */
const DIAL: Record<string, string> = {
  SYP: "963", IQD: "964", JOD: "962", LBP: "961", EGP: "20", SAR: "966", AED: "971",
  TRY: "90", KWD: "965", QAR: "974", BHD: "973", OMR: "968", YER: "967", LYD: "218",
  TND: "216", DZD: "213", MAD: "212", SDG: "249",
};

/** Currencies whose fraction is not used in shops: a zero fraction is not shown. */
const WHOLE = new Set(["SYP", "IQD", "LBP", "YER", "IRR", "SDG", "SOS"]);

/** Amount for display. Whole-number currencies (SYP, IQD, LBP…) drop a zero fraction; nothing else changes. */
export function showMoney(v: bigint, decimals: number, currency: string): string {
  const t = formatMinor(v, decimals);
  return WHOLE.has(currency.toUpperCase()) ? t.replace(/\.0+$/, "") : t;
}

/** Short Arabic symbol for a currency code, as people write it on a receipt. */
export function curShort(code: string): string {
  return ({ SYP: "ل.س", USD: "$", IQD: "د.ع", TRY: "ل.ت", EUR: "€", AED: "د.إ", SAR: "ر.س", JOD: "د.أ", EGP: "ج.م", LBP: "ل.ل" } as Record<string, string>)[code] ?? code;
}

export function dialCodeFor(currency: string): string | null {
  return DIAL[currency.toUpperCase()] ?? null;
}

/** Digits for wa.me (country code, no +), or null when the number cannot be made international. */
export function normalizePhone(raw: string | null | undefined, dialCode: string | null): string | null {
  if (!raw) return null;
  let s = "";
  for (const ch of raw.trim()) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x0660 && cp <= 0x0669) s += String(cp - 0x0660);
    else if (cp >= 0x06f0 && cp <= 0x06f9) s += String(cp - 0x06f0);
    else if (/[0-9+]/.test(ch)) s += ch;
  }
  if (s.startsWith("+")) s = s.slice(1);
  else if (s.startsWith("00")) s = s.slice(2);
  else if (s.startsWith("0")) {
    if (!dialCode) return null;
    s = dialCode + s.replace(/^0+/, "");
  }
  s = s.replace(/\+/g, "");
  return s.length >= 8 && s.length <= 15 ? s : null;
}

export function whatsappLink(phone: string | null, text: string): string {
  const q = `text=${encodeURIComponent(text)}`;
  return phone ? `https://wa.me/${phone}?${q}` : `https://wa.me/?${q}`;
}

export function debtReminderText(p: { name: string; shop: string; amount: bigint; currency: string; decimals: number }): string {
  return `مرحباً ${p.name}،\nتذكير من ${p.shop}: المبلغ المتبقي عليك ${showMoney(p.amount, p.decimals, p.currency)} ${curShort(p.currency)}.\nشكراً لك.`;
}

export type ReceiptLine = { name: string; qtyMilli: bigint; unitMinor: bigint; discountBp?: number; taxBp?: number; refUnitMinor?: bigint | null };
export type Receipt = {
  id: string; number: string; kind: "sales" | "purchase"; createdAt: string;
  partyName: string | null; partyPhone: string | null; currency: string;
  lines: ReceiptLine[]; total: bigint; paid: bigint;
  /** Exchange rate the invoice was made with (1 base = rate shop currency). */
  fx?: { base: string; rate: string } | null;
};

export function lineTotal(l: ReceiptLine): bigint {
  return computeLine({ qtyMilli: l.qtyMilli, unitMinor: l.unitMinor, discountBp: l.discountBp ?? 0, taxBp: l.taxBp ?? 0 }).total;
}

/** Quantity without trailing zeros: 2000 milli -> "2", 1500 -> "1.5". */
export function qtyText(qtyMilli: bigint): string {
  return formatMinor(qtyMilli, 3).replace(/,/g, "").replace(/\.?0+$/, "");
}

export function receiptText(r: Receipt, shop: string, decimals: number): string {
  const d = new Date(r.createdAt);
  const m = (v: bigint) => showMoney(v, decimals, r.currency);
  const rule = "------------------------";
  const out = [
    shop,
    r.kind === "sales" ? `فاتورة بيع ${r.number}` : `فاتورة شراء ${r.number}`,
    `${arabicDate(d)}  ${clock(d)}`,
  ];
  if (r.partyName) out.push(`${r.kind === "sales" ? "الزبون" : "المورد"}: ${r.partyName}`);
  out.push(rule);
  for (const l of r.lines) {
    out.push(l.name);
    const usd = r.fx && l.refUnitMinor !== null && l.refUnitMinor !== undefined ? ` (${formatMinor(l.refUnitMinor, 2)}${curShort(r.fx.base)})` : "";
    out.push(`  ${qtyText(l.qtyMilli)} × ${m(l.unitMinor)}${usd} = ${m(lineTotal(l))}`);
  }
  out.push(rule);
  out.push(`المجموع: ${m(r.total)} ${curShort(r.currency)}`);
  if (r.paid < r.total) {
    out.push(`المدفوع: ${m(r.paid)} ${curShort(r.currency)}`);
    out.push(`الباقي دَين: ${m(r.total - r.paid)} ${curShort(r.currency)}`);
  }
  if (r.fx) {
    out.push(`سعر الصرف: 1${curShort(r.fx.base)} = ${formatRate(r.fx.rate)} ${curShort(r.currency)}`);
    const refTotal = refTotalOf(r);
    if (refTotal !== null) out.push(`المجموع بالدولار: ${formatMinor(refTotal, 2)}${curShort(r.fx.base)}`);
  }
  out.push(rule);
  out.push(r.kind === "sales" ? "شكراً لزيارتكم" : "شكراً لتعاملكم");
  return out.join("\n");
}

/** Dollar total of a receipt when every line was priced in dollars (exact, line by line), else null. */
export function refTotalOf(r: Receipt): bigint | null {
  if (!r.fx || !r.lines.length || r.lines.some((l) => l.refUnitMinor === null || l.refUnitMinor === undefined)) return null;
  return r.lines.reduce((t, l) => t + computeLine({ qtyMilli: l.qtyMilli, unitMinor: l.refUnitMinor as bigint, discountBp: l.discountBp ?? 0, taxBp: l.taxBp ?? 0 }).total, 0n);
}
