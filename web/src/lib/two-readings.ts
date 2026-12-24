// Two independent readings of the same page or recording, put side by side. What they agree on is
// kept; a number they differ on is left empty with both readings shown as a hint, never picked.
import { plainName } from "./mistake-guard.ts";

/** Western digits for Arabic-Indic and Persian ones. */
export const westernDigits = (s: string) =>
  s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

/**
 * A written amount as plain digits ("1,750" and «١٧٥٠» → "1750"; "12.50" stays), or null when it can
 * be read in more than one way. «1.500» may be fifteen hundred or one and a half, and «1500 500» a debt
 * and a payment: null.
 */
export function readAmount(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = westernDigits(raw).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim().replace(/٬/g, ",").replace(/٫/g, ".").replace(/،/g, ",");
  let out: string;
  if (/^\d{1,12}$/.test(s)) out = s;
  else if (/^\d{1,3}(,\d{3}){1,3}$/.test(s)) out = s.replace(/,/g, "");
  else if (/^\d{1,3}(,\d{3}){1,3}\.\d{2}$/.test(s) || /^\d{1,12}\.\d{1,2}$/.test(s)) out = s.replace(/,/g, "");
  else return null;
  out = out.replace(/^0+(?=\d)/, "");
  return /^0+(\.0+)?$/.test(out) ? null : out;
}

/** A spoken quantity: "2", "0.5", "1.250"; null for anything else, zero included. */
export function readQuantity(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = westernDigits(raw).trim().replace(/٫/g, ".");
  if (!/^\d{1,5}(\.\d{1,3})?$/.test(s) || /^0+(\.0+)?$/.test(s)) return null;
  return s.replace(/^0+(?=\d)/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

/** 0 to 1: how alike two names are once written the same way. */
export function alike(a: string, b: string): number {
  const x = plainName(a), y = plainName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const row = [i];
    for (let j = 1; j <= y.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = row;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

/**
 * Pairs the rows of two readings in order (a row missed by one reading is paired with nothing).
 * `score` is above zero only for rows that can be the same one.
 */
export function pairUp<T>(a: T[], b: T[], score: (x: T, y: T) => number): Array<[T | null, T | null]> {
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    const s = score(a[i], b[j]);
    best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], s > 0 ? s + best[i + 1][j + 1] : 0);
  }
  const out: Array<[T | null, T | null]> = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const s = score(a[i], b[j]);
    if (s > 0 && best[i][j] === s + best[i + 1][j + 1]) out.push([a[i++], b[j++]]);
    else if (best[i][j] === best[i + 1][j]) out.push([a[i++], null]);
    else out.push([null, b[j++]]);
  }
  while (i < a.length) out.push([a[i++], null]);
  while (j < b.length) out.push([null, b[j++]]);
  return out;
}
