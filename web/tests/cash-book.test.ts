import { test } from "node:test";
import assert from "node:assert/strict";
import { needsTodayRate, parseCashBook, todayOf, usdCents } from "../src/lib/cash-book.ts";

const sample = {
  currency: "SYP", decimals: 2, today: "2026-12-07", rate: "15000", rate_date: "2026-12-07",
  days: [
    { day: "2026-12-07", rate: "15000", in_minor: "1400000", out_minor: "300000", in_usd_minor: "100", out_usd_minor: "20", operations: 2, closing_minor: "3800000", closing_usd_minor: "253" },
    { day: "2026-12-06", rate: "13000", in_minor: "2600000", out_minor: "0", in_usd_minor: "200", out_usd_minor: "0", operations: 1, closing_minor: "2700000", closing_usd_minor: "208" },
    { day: "2026-12-05", rate: null, in_minor: "100000", out_minor: "0", in_usd_minor: null, out_usd_minor: null, operations: 1, closing_minor: "100000", closing_usd_minor: null },
  ],
};

test("parses the server's cash book exactly", () => {
  const b = parseCashBook(sample);
  assert.equal(b.currency, "SYP");
  assert.equal(b.rate, "15000");
  assert.equal(b.rateDate, "2026-12-07");
  assert.equal(needsTodayRate(b.rateDate, b.today), false);
  assert.equal(b.days.length, 3);
  assert.equal(b.days[0].cashIn, 1400000n);
  assert.equal(b.days[0].outUsd, 20n);
  assert.equal(b.days[0].closingUsd, 253n);
  assert.equal(b.days[2].inUsd, null);
  assert.equal(b.days[2].rate, null);
  assert.equal(todayOf(b)?.operations, 2);
});

test("rejects malformed money instead of guessing", () => {
  assert.throws(() => parseCashBook({ ...sample, days: [{ ...sample.days[0], in_minor: 14000 }] }));
  assert.throws(() => parseCashBook({ ...sample, days: [{ ...sample.days[0], closing_minor: "1.5" }] }));
  assert.throws(() => parseCashBook({ currency: "SYP" }));
});

test("today's row may be missing on a paged request", () => {
  const b = parseCashBook({ ...sample, days: sample.days.slice(1) });
  assert.equal(todayOf(b), null);
});

test("asks for today's rate until one is saved today", () => {
  assert.equal(needsTodayRate(null, "2026-12-07"), true);
  assert.equal(needsTodayRate("2026-12-06", "2026-12-07"), true);
  assert.equal(needsTodayRate("2026-12-07", "2026-12-07"), false);
});

test("dollar equivalent matches the server's rounding (half away from zero)", () => {
  assert.equal(usdCents(3800000n, "15000", 2), 253n);
  assert.equal(usdCents(1400000n, "14000", 2), 100n);
  assert.equal(usdCents(300000n, "15000", 2), 20n);
  assert.equal(usdCents(7500n, "15000", 2), 1n); // 0.5 cent → 1
  assert.equal(usdCents(7499n, "15000", 2), 0n);
  assert.equal(usdCents(-7500n, "15000", 2), -1n);
  assert.equal(usdCents(1300050n, "13000.5", 2), 100n);
  assert.equal(usdCents(100n, null, 2), null);
  assert.equal(usdCents(100n, "0", 2), null);
});
