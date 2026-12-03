// سعر الصرف للتسعير المزدوج (دولار ↔ عملة محلية). دوال نقية بلا React ولا أعداد عشرية عائمة:
// السعر نص عشري يُحلَّل إلى bigint مع مقياس، والتحويل bigint بالوحدات الصغرى مع تقريب نصف بعيداً عن الصفر.
// المنتجات والفواتير تبقى بعملة المحل وحدها؛ هذا الملف يحوّل للعرض ولإدخال سعر مكتوب بالعملة الأخرى فقط.
import { normalizeAmountInput } from "./amount-input.ts";
import { roundDiv } from "./invoice.ts";
import { formatMinor } from "./money.ts";

export type FxSetting = { local: string; rate: string };
export type DecimalsMap = { [code: string]: number };

/** العملات المحلية المسموح بها؛ SYP هي الافتراضية. */
export const FX_LOCALS = ["SYP", "IQD", "LBP", "TRY", "EGP", "JOD", "AED", "SAR"] as const;
export const FX_DEFAULT_LOCAL = "SYP";
export const FX_MAX_RATE_DECIMALS = 6;
const FALLBACK_DECIMALS = 2;

export function fxStorageKey(orgId: string): string {
  return `sama-fx:${orgId}`;
}

/** يحلل سعر الصرف «1 USD = R» إلى عدد صحيح ومقياس: 13000.5 ← { num: 130005n, scale: 1 }. */
export function parseRate(s: string): { num: bigint; scale: number } {
  const raw = normalizeAmountInput(String(s ?? "")).trim();
  if (!raw) throw new Error("اكتب سعر الصرف");
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw)) {
    throw new Error("سعر الصرف يجب أن يكون رقماً موجباً؛ استخدم الفاصلة للآلاف والنقطة للكسور");
  }
  const [intPart, fracRaw = ""] = raw.replace(/,/g, "").split(".");
  if (fracRaw.length > FX_MAX_RATE_DECIMALS) {
    throw new Error(`الحد الأقصى لخانات سعر الصرف العشرية هو ${FX_MAX_RATE_DECIMALS}`);
  }
  const frac = fracRaw.replace(/0+$/, "");
  const num = BigInt(intPart + frac);
  if (num <= 0n) throw new Error("سعر الصرف يجب أن يكون أكبر من صفر");
  return { num, scale: frac.length };
}

/** الصيغة المخزنة للسعر: بلا فواصل ولا أصفار زائدة («13,000.50» ← «13000.5»). */
export function normalizeRate(s: string): string {
  const { num, scale } = parseRate(s);
  return formatMinor(num, scale).replace(/,/g, "");
}

/** السعر للعرض بفواصل الآلاف: «13000» ← «13,000». */
export function formatRate(s: string): string {
  const { num, scale } = parseRate(s);
  return formatMinor(num, scale);
}

/** عدد الخانات العشرية لعملة، مع قيمة احتياطية 2 إن لم تُعرف. */
export function decimalsOf(code: string, decimals: DecimalsMap): number {
  const d = decimals[code.toUpperCase()] ?? decimals[code];
  return Number.isSafeInteger(d) && d >= 0 && d <= 18 ? d : FALLBACK_DECIMALS;
}

/** يقرأ الإعداد المخزن ويتحقق منه؛ أي قيمة تالفة تعني «لا سعر». */
export function parseFxSetting(json: string | null | undefined): FxSetting | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as unknown;
    if (!v || typeof v !== "object") return null;
    const { local, rate } = v as { local?: unknown; rate?: unknown };
    if (typeof rate !== "string") return null;
    const code = typeof local === "string" && /^[A-Za-z]{3}$/.test(local) ? local.toUpperCase() : FX_DEFAULT_LOCAL;
    if (code === "USD") return null;
    return { local: code, rate: normalizeRate(rate) };
  } catch {
    return null;
  }
}

/**
 * العملة الأخرى المعروضة بجانب عملة المحل، أو null إن لم يكن التسعير المزدوج فعالاً:
 * يلزم سعر صالح وأن تكون عملة المحل USD أو العملة المحلية نفسها.
 */
export function otherCurrency(shopCurrency: string, fx: FxSetting | null): string | null {
  if (!fx) return null;
  try { parseRate(fx.rate); } catch { return null; }
  const local = String(fx.local ?? "").toUpperCase();
  const shop = String(shopCurrency ?? "").toUpperCase();
  if (!local || local === "USD") return null;
  if (shop === "USD") return local;
  if (shop === local) return "USD";
  return null;
}

/**
 * يحوّل مبلغاً بالوحدات الصغرى بين الدولار والعملة المحلية بدقة bigint.
 * USD ← محلية: يضرب بالسعر. محلية ← USD: يقسم عليه. التقريب نصف بعيداً عن الصفر مرة واحدة في النهاية.
 */
export function convertMinor(amountMinor: bigint, from: string, to: string, fx: FxSetting, decimals: DecimalsMap): bigint {
  if (typeof amountMinor !== "bigint") throw new Error("المبلغ يجب أن يكون عدداً صحيحاً دقيقاً");
  const src = String(from ?? "").toUpperCase();
  const dst = String(to ?? "").toUpperCase();
  if (src === dst) return amountMinor;
  const local = String(fx?.local ?? "").toUpperCase();
  if (!local || local === "USD") throw new Error("العملة المحلية لسعر الصرف غير صالحة");
  const { num, scale } = parseRate(fx.rate);
  const pow = (n: number) => 10n ** BigInt(n);
  const dSrc = pow(decimalsOf(src, decimals));
  const dDst = pow(decimalsOf(dst, decimals));
  if (src === "USD" && dst === local) {
    // minor_local = A × R × 10^dL / (10^dU × 10^scale)
    return roundDiv(amountMinor * num * dDst, dSrc * pow(scale));
  }
  if (src === local && dst === "USD") {
    // minor_usd = A × 10^scale × 10^dU / (10^dL × R)
    return roundDiv(amountMinor * pow(scale) * dDst, dSrc * num);
  }
  throw new Error(`لا يوجد سعر صرف بين ${src} و ${dst}`);
}

/**
 * نتيجة القبض النقدي مقابل المجموع (كلاهما بعملة المحل): الباقي للزبون أو النقص.
 * dust: النقص الذي يقل عن نصف أصغر وحدة من العملة الثانية (فرق تقريب الصرف) يُعدّ مدفوعاً بالكامل.
 */
export function cashOutcome(totalMinor: bigint, receivedMinor: bigint, isDust: (short: bigint) => boolean = () => false):
  { change: bigint; short: bigint; covered: boolean } {
  if (receivedMinor >= totalMinor) return { change: receivedMinor - totalMinor, short: 0n, covered: true };
  const short = totalMinor - receivedMinor;
  return { change: 0n, short, covered: isDust(short) };
}
