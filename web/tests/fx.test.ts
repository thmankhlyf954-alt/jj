import { test } from "node:test";
import assert from "node:assert/strict";
import {
  convertMinor, decimalsOf, formatRate, normalizeRate, otherCurrency, parseFxSetting, parseRate,
} from "../src/lib/fx.ts";

const DEC = { USD: 2, SYP: 2, IQD: 0, LBP: 0 };
const syp = (rate: string) => ({ local: "SYP", rate });

test("parseRate accepts plain, thousands-separated, decimal and Arabic-Indic input", () => {
  assert.deepEqual(parseRate("13000"), { num: 13000n, scale: 0 });
  assert.deepEqual(parseRate("13,000"), { num: 13000n, scale: 0 });
  assert.deepEqual(parseRate(" 1,234,567.25 "), { num: 123456725n, scale: 2 });
  assert.deepEqual(parseRate("١٣٠٠٠"), { num: 13000n, scale: 0 });
  assert.deepEqual(parseRate("١٣٬٠٠٠٫٥"), { num: 130005n, scale: 1 });
  assert.deepEqual(parseRate("0.000001"), { num: 1n, scale: 6 });
  assert.deepEqual(parseRate("13000.500000"), { num: 130005n, scale: 1 }, "trailing zeros are dropped");
});

test("parseRate rejects empty, zero, negative, malformed and over-precise rates with Arabic errors", () => {
  for (const bad of ["", "  ", "0", "0.000", "-5", "-13000", "1,2", "13,00", "abc", "1.2.3", "1e5", "0.0000001", "١٫١٢٣٤٥٦٧"]) {
    assert.throws(() => parseRate(bad), (e: unknown) => e instanceof Error && /[؀-ۿ]/.test(e.message), `"${bad}" should be rejected`);
  }
});

test("normalizeRate and formatRate give the stored and displayed forms", () => {
  assert.equal(normalizeRate("13,000.50"), "13000.5");
  assert.equal(normalizeRate("١٥٠٠"), "1500");
  assert.equal(formatRate("13000"), "13,000");
  assert.equal(formatRate("1234567.125"), "1,234,567.125");
});

test("otherCurrency is active only for USD shops or shops in the local currency", () => {
  assert.equal(otherCurrency("USD", syp("13000")), "SYP");
  assert.equal(otherCurrency("SYP", syp("13000")), "USD");
  assert.equal(otherCurrency("IQD", syp("13000")), null);
  assert.equal(otherCurrency("EUR", syp("13000")), null);
  assert.equal(otherCurrency("USD", null), null);
  assert.equal(otherCurrency("USD", syp("0")), null);
  assert.equal(otherCurrency("USD", syp("bad")), null);
  assert.equal(otherCurrency("USD", { local: "USD", rate: "1" }), null);
  assert.equal(otherCurrency("IQD", { local: "IQD", rate: "1310" }), "USD");
});

test("convertMinor USD -> local multiplies by the rate exactly", () => {
  assert.equal(convertMinor(10000n, "USD", "SYP", syp("13000"), DEC), 130000000n); // 100.00$ = 1,300,000.00
  assert.equal(convertMinor(1n, "USD", "SYP", syp("13000"), DEC), 13000n);          // 0.01$ = 130.00
  assert.equal(convertMinor(250n, "USD", "IQD", { local: "IQD", rate: "1310.5" }, DEC), 3276n); // 2.50 × 1310.5 = 3276.25 -> 3276
});

test("convertMinor local -> USD divides by the rate with half-away-from-zero rounding", () => {
  assert.equal(convertMinor(130000000n, "SYP", "USD", syp("13000"), DEC), 10000n);
  assert.equal(convertMinor(6500n, "SYP", "USD", syp("13000"), DEC), 1n);    // 65.00 SYP = 0.005$ -> 0.01 (half up)
  assert.equal(convertMinor(6499n, "SYP", "USD", syp("13000"), DEC), 0n);    // just under half -> 0.00
  assert.equal(convertMinor(-6500n, "SYP", "USD", syp("13000"), DEC), -1n);  // half away from zero for negatives
  assert.equal(convertMinor(19500n, "SYP", "USD", syp("13000"), DEC), 2n);   // 0.015 -> 0.02
});

test("convertMinor with 0-decimal currencies and fractional rates", () => {
  const iqd = { local: "IQD", rate: "1310" };
  assert.equal(convertMinor(100n, "USD", "IQD", iqd, DEC), 1310n);      // 1.00$ = 1,310 IQD
  assert.equal(convertMinor(1310n, "IQD", "USD", iqd, DEC), 100n);
  assert.equal(convertMinor(655n, "IQD", "USD", iqd, DEC), 50n);        // exactly 0.50$
  assert.equal(convertMinor(1n, "IQD", "USD", iqd, DEC), 0n);           // 0.00076$ -> 0.00
  const lbp = { local: "LBP", rate: "89500" };
  assert.equal(convertMinor(89500n * 3n, "LBP", "USD", lbp, DEC), 300n);
  assert.equal(convertMinor(1n, "USD", "LBP", { local: "LBP", rate: "0.000001" }, { USD: 2, LBP: 0 }), 0n);
});

test("convertMinor round-trips exactly when the target is at least as precise", () => {
  for (const usd of [0n, 1n, 99n, 12345n, 999999999n]) {
    const s = convertMinor(usd, "USD", "SYP", syp("13000"), DEC);
    assert.equal(convertMinor(s, "SYP", "USD", syp("13000"), DEC), usd);
  }
  for (const usd of [1n, 7n, 123456n]) {
    const s = convertMinor(usd, "USD", "SYP", syp("14725.375"), DEC);
    assert.equal(convertMinor(s, "SYP", "USD", syp("14725.375"), DEC), usd);
  }
});

test("convertMinor handles very large amounts without precision loss", () => {
  const big = 9_000_000_000_000_000n; // close to BIGINT max in minor units
  assert.equal(convertMinor(big, "USD", "SYP", syp("13000"), DEC), big * 13000n);
  assert.equal(convertMinor(big * 13000n, "SYP", "USD", syp("13000"), DEC), big);
  assert.equal(convertMinor(123456789012345678n, "SYP", "USD", syp("1"), DEC), 123456789012345678n);
});

test("convertMinor returns the input for the same currency and rejects unsupported pairs", () => {
  assert.equal(convertMinor(777n, "SYP", "SYP", syp("13000"), DEC), 777n);
  assert.equal(convertMinor(777n, "usd", "USD", syp("13000"), DEC), 777n);
  assert.throws(() => convertMinor(1n, "USD", "EUR", syp("13000"), DEC), /سعر صرف/);
  assert.throws(() => convertMinor(1n, "IQD", "USD", syp("13000"), DEC), /سعر صرف/);
  assert.throws(() => convertMinor(1n, "USD", "SYP", syp("-1"), DEC), Error);
  assert.throws(() => convertMinor(1n, "USD", "SYP", syp("0"), DEC), Error);
});

test("decimalsOf falls back to 2 for unknown or invalid entries", () => {
  assert.equal(decimalsOf("IQD", DEC), 0);
  assert.equal(decimalsOf("syp", DEC), 2);
  assert.equal(decimalsOf("XYZ", DEC), 2);
  assert.equal(decimalsOf("BAD", { BAD: 1.5 }), 2);
  // Unknown currency uses the fallback 2 decimals in conversions too.
  assert.equal(convertMinor(100n, "USD", "TRY", { local: "TRY", rate: "34.25" }, {}), 3425n);
});

test("parseFxSetting validates stored JSON and normalises it", () => {
  assert.deepEqual(parseFxSetting('{"local":"SYP","rate":"13000"}'), { local: "SYP", rate: "13000" });
  assert.deepEqual(parseFxSetting('{"local":"iqd","rate":"1,310.50"}'), { local: "IQD", rate: "1310.5" });
  assert.deepEqual(parseFxSetting('{"rate":"13000"}'), { local: "SYP", rate: "13000" });
  assert.equal(parseFxSetting(null), null);
  assert.equal(parseFxSetting("not json"), null);
  assert.equal(parseFxSetting('{"local":"SYP","rate":"-3"}'), null);
  assert.equal(parseFxSetting('{"local":"SYP","rate":13000}'), null);
  assert.equal(parseFxSetting('{"local":"USD","rate":"1"}'), null);
});

test("cashOutcome: change, shortfall, and exchange-rounding dust", async () => {
  const { cashOutcome, convertMinor } = await import("../src/lib/fx.ts");
  assert.deepEqual(cashOutcome(1000n, 1500n), { change: 500n, short: 0n, covered: true });
  assert.deepEqual(cashOutcome(1000n, 1000n), { change: 0n, short: 0n, covered: true });
  assert.deepEqual(cashOutcome(1000n, 400n), { change: 0n, short: 600n, covered: false });
  // $10 at 13,000 for a 130,050.00 SYP total: 50 SYP short is under half a cent, so it counts as paid.
  const fx = { local: "SYP", rate: "13000" };
  const dec = { USD: 2, SYP: 2 };
  const ten = convertMinor(1000n, "USD", "SYP", fx, dec);
  const dust = (s: bigint) => convertMinor(s, "SYP", "USD", fx, dec) === 0n;
  assert.equal(cashOutcome(13005000n, ten, dust).covered, true);
  assert.equal(cashOutcome(13100000n, ten, dust).covered, false);
});
