// Exact currency conversion for the shop exchange rate. Mirrors public.fx_convert_minor:
// amount × rate × 10^(to decimals − from decimals), rounded half away from zero, in integers only.
import { roundDiv } from "./invoice.ts";

export function parseRate(rate: string): { mant: bigint; scale: number } {
  const s = rate.trim();
  if (!/^[0-9]{1,15}(\.[0-9]{1,8})?$/.test(s)) throw new Error("سعر الصرف غير صالح");
  const [i, f = ""] = s.split(".");
  const frac = f.replace(/0+$/, "");
  const mant = BigInt((i + frac).replace(/^0+(?=\d)/, ""));
  if (mant <= 0n) throw new Error("سعر الصرف غير صالح");
  return { mant, scale: frac.length };
}

export function convertMinor(amountMinor: bigint, fromDecimals: number, toDecimals: number, rate: string): bigint {
  const { mant, scale } = parseRate(rate);
  let n = amountMinor * mant;
  let d = 10n ** BigInt(scale);
  const diff = toDecimals - fromDecimals;
  if (diff >= 0) n *= 10n ** BigInt(diff);
  else d *= 10n ** BigInt(-diff);
  return roundDiv(n, d);
}

/** "12000.00000000" -> "12,000"; "11950.25000000" -> "11,950.25". */
export function formatRate(rate: string): string {
  const [i, f = ""] = rate.trim().split(".");
  const frac = f.replace(/0+$/, "");
  const int = i.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return frac ? `${int}.${frac}` : int;
}
