// «انقل دفترك القديم»: the exact arithmetic of the amounts typed from an old debt book.
import { parseMinor } from "./money.ts";
import { readAmount } from "./two-readings.ts";

export const MAX_ROWS = 80;

/**
 * The amount in the shop's minor units, or null when it is not a complete number. A book kept in the
 * old lira is divided by 100 exactly; an amount that does not divide exactly is refused, not rounded.
 */
export function rowMinor(text: string, oldLira: boolean, decimals: number): bigint | null {
  const digits = readAmount(text);
  if (digits === null) return null;
  let v: bigint;
  try { v = parseMinor(digits, decimals); } catch { return null; }
  if (v <= 0n) return null;
  if (!oldLira) return v;
  return v % 100n === 0n ? v / 100n : null;
}

/** «٥٦٠ ألف» typed as 560: the same number with its three zeros, or null when it cannot be done exactly. */
export function thousands(text: string): string | null {
  const n = readAmount(text);
  return n !== null && /^\d{1,9}$/.test(n) ? `${n}000` : null;
}
