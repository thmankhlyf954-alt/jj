import { test } from "node:test";
import assert from "node:assert/strict";
import { convertMinor, formatRate, parseRate } from "../src/lib/fx.ts";

test("conversion matches the database function exactly", () => {
  assert.equal(convertMinor(130n, 2, 2, "12000"), 1560000n);           // 1.30 $ at 12000 = 15,600.00 ل.س
  assert.equal(convertMinor(1n, 2, 2, "0.5"), 1n);                      // 0.5 rounds away from zero
  assert.equal(convertMinor(3n, 2, 2, "0.5"), 2n);                      // 1.5 rounds away from zero
  assert.equal(convertMinor(333n, 2, 2, "11950.25"), 3979433n);
  assert.equal(convertMinor(130n, 2, 2, "12000.00000000"), 1560000n);   // the database text form
  assert.equal(convertMinor(1560000n, 2, 2, "0.00008333"), 130n);       // and back, roughly
  assert.equal(convertMinor(130n, 2, 0, "12000"), 15600n);              // to a currency without decimals
});

test("rates are validated and displayed without trailing zeros", () => {
  assert.deepEqual(parseRate("12000.50"), { mant: 120005n, scale: 1 });
  assert.throws(() => parseRate("-1"));
  assert.throws(() => parseRate("1e3"));
  assert.throws(() => parseRate("0"));
  assert.equal(formatRate("12000.00000000"), "12,000");
  assert.equal(formatRate("11950.25000000"), "11,950.25");
});
