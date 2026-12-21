// Barcodes as the shop means them, whichever phone reads them. Pure functions, no React.

/** What a scanner returns, cleaned: no control characters, no "]E0" symbology prefix, Latin digits. */
export function cleanCode(raw: string): string {
  return raw
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/^\][A-Za-z][0-9A-Za-z]/, "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .trim();
}

/**
 * One product code printed one way is read as 12 digits (UPC-A) by some phones and as 13 digits
 * with a leading zero (EAN-13) by others. Both give the same key.
 */
export function codeKey(code: string): string {
  const c = cleanCode(code);
  return /^\d{13,14}$/.test(c) ? c.replace(/^0{1,2}(?=\d{12}$)/, "") : c;
}

/** The item with this code: the very same text first, then the same code read the other way. */
export function findByCode<T extends { sku: string }>(items: readonly T[], code: string): T | undefined {
  const c = cleanCode(code);
  if (!c) return undefined;
  const exact = items.find((i) => i.sku === c);
  if (exact) return exact;
  const k = codeKey(c);
  return items.find((i) => codeKey(i.sku) === k);
}

export type Read = { rawValue?: string; format?: string; boundingBox?: { x: number; y: number; width: number; height: number } };

/** With several codes in the picture, the one nearest the middle (where the frame is drawn). */
export function pickRead(found: readonly Read[], width: number, height: number): Read | null {
  let best: Read | null = null;
  let bestD = Infinity;
  for (const f of found) {
    if (!f.rawValue || !cleanCode(f.rawValue)) continue;
    const b = f.boundingBox;
    const d = b && width > 0 && height > 0 ? Math.hypot((b.x + b.width / 2 - width / 2) / width, (b.y + b.height / 2 - height / 2) / height) : 1;
    if (d < bestD) { best = f; bestD = d; }
  }
  return best;
}

// These carry their own check digit or error correction: one read is enough.
const CHECKED = new Set(["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_93", "qr_code", "data_matrix"]);

/** Accepts a code at once when its format checks itself; otherwise only after two equal reads in a row. */
export function createReadGuard(): (code: string, format?: string) => string | null {
  let last = "";
  return (code, format) => {
    const c = cleanCode(code);
    if (!c) return null;
    if (format && CHECKED.has(format.toLowerCase())) return c;
    if (c === last) return c;
    last = c;
    return null;
  };
}

/** Average brightness (0–255) of RGBA pixels under which the camera needs the torch. */
export const DARK_BELOW = 55;
export function brightness(rgba: ArrayLike<number>): number {
  let sum = 0;
  const n = Math.floor(rgba.length / 4);
  if (!n) return 255;
  for (let i = 0; i < n * 4; i += 4) sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  return sum / n;
}
