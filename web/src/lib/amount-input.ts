/**
 * Normalises a user-typed number to plain ASCII before it is validated.
 *
 * The app is Arabic, so amounts reach the parsers from Arabic keyboards, pasted text,
 * OCR of Arabic receipts and AI output, all of which commonly use Arabic-Indic digits
 * and the Arabic separators. Only unambiguous characters are mapped:
 *   U+0660..U+0669  Arabic-Indic digits            -> 0..9
 *   U+06F0..U+06F9  Extended Arabic-Indic digits   -> 0..9
 *   U+066B          Arabic decimal separator       -> "."
 *   U+066C          Arabic thousands separator     -> ","
 *   U+200E U+200F U+061C  invisible bidi marks     -> removed
 * The Arabic comma (U+060C) is deliberately NOT mapped: it is ambiguous between a
 * decimal and a thousands separator, so such input stays invalid instead of being guessed.
 * Any other character is left untouched so the caller's strict validation still rejects it.
 */
export function normalizeAmountInput(input: string): string {
  let out = "";
  for (const ch of input) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x0660 && cp <= 0x0669) out += String(cp - 0x0660);
    else if (cp >= 0x06f0 && cp <= 0x06f9) out += String(cp - 0x06f0);
    else if (cp === 0x066b) out += ".";
    else if (cp === 0x066c) out += ",";
    else if (cp === 0x200e || cp === 0x200f || cp === 0x061c) continue;
    else out += ch;
  }
  return out;
}
