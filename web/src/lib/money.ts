import { normalizeAmountInput } from "./amount-input.ts";

export function parseMinor(input: string, decimals: number): bigint {
  if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new Error("إعداد عدد الخانات العشرية للعملة غير صالح");
  }
  const raw = normalizeAmountInput(input).trim();
  if (!raw) return 0n;

  // تقبل الأرقام غير المجزأة أو فواصل الآلاف الصحيحة فقط؛ لا تعِد تفسير 1,2 على أنها 12.
  const validNumber = /^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$/;
  if (!validNumber.test(raw)) {
    throw new Error("أدخل مبلغاً موجباً صحيح التنسيق؛ استخدم الفاصلة للآلاف والنقطة للكسور");
  }

  const cleaned = raw.replace(/,/g, "");
  const [intPart, fracPart = ""] = cleaned.split(".");
  if (fracPart.length > decimals) {
    throw new Error(`الحد الأقصى للخانات العشرية لهذه العملة هو ${decimals}`);
  }
  return BigInt(intPart + fracPart.padEnd(decimals, "0"));
}

/**
 * A quantity in thousandths. No thousands separators: «1,250» typed for a kilo and a quarter would be
 * read as 1,250 kilos.
 */
export function parseQty(input: string): bigint {
  if (normalizeAmountInput(input).includes(",")) throw new Error("اكتب الكمية بلا فاصلة: النقطة للكسور، مثل 1.25");
  return parseMinor(input, 3);
}

export function formatMinor(minor: bigint | number | string, decimals: number): string {
  if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new Error("إعداد عدد الخانات العشرية للعملة غير صالح");
  }
  if (typeof minor === "number" && !Number.isSafeInteger(minor)) {
    throw new Error("قيمة مالية رقمية تجاوزت الدقة الآمنة؛ استخدم نصاً عشرياً دقيقاً أو BigInt");
  }
  const val = typeof minor === "bigint" ? minor : BigInt(minor || 0);
  const neg = val < 0n;
  const abs = (neg ? -val : val).toString();
  if (decimals <= 0) {
    return (neg ? "-" : "") + abs.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  const padded = abs.padStart(decimals + 1, "0");
  const intPart = padded.slice(0, -decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fracPart = padded.slice(-decimals);
  return `${neg ? "-" : ""}${intPart}.${fracPart}`;
}

/** + and − beside a quantity. Minus never raises it and never goes to nothing: 1.5 → 0.5, and 0.5 stays. */
export function stepQty(now: bigint, by: bigint): bigint {
  const next = now + by;
  if (by > 0n) return next;
  return next > 0n ? next : now > 0n ? now : 1000n;
}
