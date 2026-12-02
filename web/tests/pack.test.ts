import { test } from "node:test";
import assert from "node:assert/strict";
import { cartonLines, isPack, packBreakdown, parsePackSize, piecesTotal } from "../src/lib/pack.ts";

// The server's line formula, for whole pieces: round(qty_milli × unit / 1000).
const serverTotal = (ls: Array<{ qtyMilli: bigint; unitMinor: bigint }>) =>
  ls.reduce((t, l) => t + (l.qtyMilli * l.unitMinor * 2n + 1000n) / 2000n, 0n);

test("3 cartons of 24 at 10.00 are 72 pieces totalling exactly 30.00", () => {
  const ls = cartonLines(3000n, 24, 1000n);
  assert.deepEqual(ls, [{ qtyMilli: 24000n, unitMinor: 41n }, { qtyMilli: 48000n, unitMinor: 42n }]);
  assert.equal(piecesTotal(ls), 3000n);
  assert.equal(serverTotal(ls), 3000n);
  assert.equal(ls.reduce((t, l) => t + l.qtyMilli, 0n), 72000n);
});

test("a carton price that divides evenly gives one line", () => {
  assert.deepEqual(cartonLines(2000n, 12, 12000n), [{ qtyMilli: 24000n, unitMinor: 1000n }]);
});

test("the total is always exact, whatever the numbers", () => {
  for (const pack of [2, 3, 6, 7, 12, 24, 48, 100, 144, 99991]) {
    for (const cartons of [1n, 2n, 5n, 17n]) {
      for (const price of [99991n, 1000n, 12345n, 250000000n, 9223372036n]) {
        if (cartons * price < cartons * BigInt(pack)) continue;
        const ls = cartonLines(cartons * 1000n, pack, price);
        assert.equal(serverTotal(ls), cartons * price, `${cartons}×${price}/${pack}`);
        assert.equal(ls.reduce((t, l) => t + l.qtyMilli, 0n), cartons * BigInt(pack) * 1000n);
        assert.ok(ls.every((l) => l.unitMinor > 0n && l.qtyMilli > 0n && l.qtyMilli % 1000n === 0n));
        assert.ok(ls.length <= 2);
      }
    }
  }
});

test("rejects fractional cartons, zero prices and missing sizes", () => {
  assert.throws(() => cartonLines(1500n, 24, 1000n), /عدداً صحيحاً/);
  assert.throws(() => cartonLines(0n, 24, 1000n));
  assert.throws(() => cartonLines(1000n, 24, 0n), /سعر الكرتونة/);
  assert.throws(() => cartonLines(1000n, 1, 1000n), /عدد القطع/);
  assert.throws(() => cartonLines(1000n, 100, 50n), /أصغر وحدة/);
});

test("parses the pieces per carton", () => {
  assert.equal(parsePackSize(""), null);
  assert.equal(parsePackSize(" 24 "), 24);
  assert.equal(parsePackSize("٢٤"), 24);
  assert.throws(() => parsePackSize("1"));
  assert.throws(() => parsePackSize("12.5"));
  assert.throws(() => parsePackSize("-6"));
  assert.throws(() => parsePackSize("100001"));
  assert.equal(isPack(24), true);
  assert.equal(isPack(null), false);
  assert.equal(isPack(1), false);
});

test("splits stock into cartons and loose pieces", () => {
  assert.deepEqual(packBreakdown(77000n, 24), { cartons: 3n, looseMilli: 5000n });
  assert.deepEqual(packBreakdown(10000n, 24), { cartons: 0n, looseMilli: 10000n });
  assert.equal(packBreakdown(5000n, null), null);
  assert.equal(packBreakdown(0n, 24), null);
});
