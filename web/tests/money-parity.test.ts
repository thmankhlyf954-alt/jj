// The two money modules have different jobs and must never disagree where they overlap:
// src/core/money.ts is the ledger arithmetic (parse, format, add, allocate, convert), and
// web/src/lib/money.ts is the screen layer (Arabic digits, thousands separators, Arabic errors).
// Rounding lives only in the server and in web/src/lib/invoice.ts (roundDiv); neither module
// rounds. This test pins both to the same values over a wide range of inputs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatMinor as coreFormat, parseDecimal } from "../../src/core/money.ts";
import { formatMinor as webFormat, parseMinor } from "../src/lib/money.ts";

const samples = ["0", "1", "12.5", "12.50", "999999999999.99", "0.01", "100", "123456789", "7.000"];

test("parsing gives the same minor units in both modules", () => {
  for (const d of [0, 2, 3]) {
    for (const s of samples) {
      let core: bigint | Error, web: bigint | Error;
      try { core = parseDecimal(s, d); } catch (e) { core = e as Error; }
      try { web = parseMinor(s, d); } catch (e) { web = e as Error; }
      if (core instanceof Error || web instanceof Error) {
        assert.equal(core instanceof Error, web instanceof Error, `${s} @${d}: both refuse or both accept`);
      } else assert.equal(web, core, `${s} @${d}`);
    }
  }
});

test("formatting gives the same digits (the screen adds thousands separators)", () => {
  for (const d of [0, 2, 3]) {
    for (const v of [0n, 1n, -1n, 5n, 1250n, -1250n, 100000n, 9223372036854775807n, -9223372036854775807n]) {
      assert.equal(webFormat(v, d).replace(/,/g, ""), coreFormat(v, d), `${v} @${d}`);
    }
  }
});

test("the screen accepts Arabic digits and separators the ledger parser never sees", () => {
  assert.equal(parseMinor("١٢٫٥٠", 2), parseDecimal("12.50", 2));
  assert.equal(parseMinor("1,250.00", 2), 125000n);
});
