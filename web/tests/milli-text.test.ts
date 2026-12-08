import { test } from "node:test";
import assert from "node:assert/strict";
import { milliText } from "../src/lib/shop.ts";

test("milli quantities print exactly, with no Number rounding", () => {
  assert.equal(milliText(0n), "0");
  assert.equal(milliText(3000n), "3");
  assert.equal(milliText(2500n), "2.5");
  assert.equal(milliText(1250n), "1.25");
  assert.equal(milliText(1n), "0.001");
  assert.equal(milliText(-1250n), "-1.25");
  assert.equal(milliText(-500n), "-0.5");
  // Above Number.MAX_SAFE_INTEGER, and not a multiple of 1000.
  const big = BigInt(Number.MAX_SAFE_INTEGER) * 10n + 123n; // 90071992547410033
  assert.equal(milliText(big), "90071992547410.033");
  assert.notEqual((Number(big) / 1000).toString(), "90071992547410.033", "Number would have lost digits here");
  assert.equal(milliText(123456789012345678901n), "123456789012345678.901");
});
