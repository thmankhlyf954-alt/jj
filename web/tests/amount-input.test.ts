import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMinor } from "../src/lib/money.ts";
import { parsePercentToBp } from "../src/lib/invoice.ts";

// ---- Existing behaviour that must not change ------------------------------------------------

test("parseMinor keeps parsing Latin-digit amounts exactly", () => {
  assert.equal(parseMinor("12.5", 2), 1250n);
  assert.equal(parseMinor("1,234.56", 2), 123456n);
  assert.equal(parseMinor("0", 2), 0n);
  assert.equal(parseMinor("  7  ", 0), 7n);
  assert.equal(parseMinor("", 2), 0n);
  assert.equal(parseMinor("9007199254740993.99", 2), 900719925474099399n);
});

test("parseMinor keeps rejecting malformed Latin-digit amounts", () => {
  assert.throws(() => parseMinor("1,2", 2)); // never reinterpret 1,2 as 12
  assert.throws(() => parseMinor("-5", 2)); // amounts are non-negative
  assert.throws(() => parseMinor("1e3", 2)); // no exponents
  assert.throws(() => parseMinor("1.2.3", 2));
  assert.throws(() => parseMinor("12.345", 2)); // more decimals than the currency allows
  assert.throws(() => parseMinor("12,34", 2));
});

test("parsePercentToBp keeps its Latin-digit behaviour", () => {
  assert.equal(parsePercentToBp("15.5"), 1550);
  assert.equal(parsePercentToBp("100"), 10000);
  assert.equal(parsePercentToBp(""), 0);
  assert.throws(() => parsePercentToBp("100.01"));
  assert.throws(() => parsePercentToBp("1.234"));
});

// ---- Arabic input: keyboards, OCR and AI output on an Arabic app -----------------------------

test("parseMinor accepts Arabic-Indic digits with the Arabic decimal separator", () => {
  assert.equal(parseMinor("١٢٫٥", 2), 1250n);
  assert.equal(parseMinor("٠", 2), 0n);
  assert.equal(parseMinor("٥٠٠", 0), 500n);
});

test("parseMinor accepts the Arabic thousands separator", () => {
  assert.equal(parseMinor("١٬٢٣٤٫٥٦", 2), 123456n);
  assert.equal(parseMinor("١٬٢٣٤", 2), 123400n);
});

test("parseMinor accepts Persian/Urdu extended Arabic-Indic digits", () => {
  assert.equal(parseMinor("۱۲.۵", 2), 1250n);
});

test("parseMinor accepts mixed Latin and Arabic characters in one amount", () => {
  assert.equal(parseMinor("12٫5", 2), 1250n);
  assert.equal(parseMinor("١2.50", 2), 1250n);
});

test("parseMinor ignores invisible bidi marks pasted from right-to-left text", () => {
  assert.equal(parseMinor("‏١٢٫٥‎", 2), 1250n);
  assert.equal(parseMinor("؜12.5", 2), 1250n);
});

test("parseMinor applies the same strict rules to Arabic input", () => {
  assert.throws(() => parseMinor("١,٢", 2)); // misplaced thousands separator
  assert.throws(() => parseMinor("-٥", 2)); // negative
  assert.throws(() => parseMinor("١٢٫٣٤٥", 2)); // too many decimals for the currency
  assert.throws(() => parseMinor("١٫٢٫٣", 2));
  assert.throws(() => parseMinor("١٢أ", 2)); // letters are never silently dropped
});

test("parseMinor does not guess the ambiguous Arabic comma", () => {
  assert.throws(() => parseMinor("١،٢٣٤", 2));
});

test("parsePercentToBp accepts Arabic digits and the Arabic decimal separator", () => {
  assert.equal(parsePercentToBp("١٥٫٥"), 1550);
  assert.equal(parsePercentToBp("١٠٠"), 10000);
  assert.throws(() => parsePercentToBp("١٠٠٫٠١"));
});
