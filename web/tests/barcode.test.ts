import { test } from "node:test";
import assert from "node:assert/strict";
import { brightness, cleanCode, codeKey, createReadGuard, DARK_BELOW, findByCode, pickRead } from "../src/lib/barcode.ts";

test("one printed code is one item, read as 12 or as 13 digits", () => {
  const items = [{ sku: "012345678905", id: 1 }, { sku: "0036000291452", id: 2 }, { sku: "6281001000016", id: 3 }, { sku: "QK-1", id: 4 }];
  assert.equal(findByCode(items, "0012345678905")?.id, 1);
  assert.equal(findByCode(items, "036000291452")?.id, 2);
  assert.equal(findByCode(items, "6281001000016")?.id, 3);
  assert.equal(findByCode(items, "QK-1")?.id, 4);
  assert.equal(findByCode(items, "281001000016"), undefined, "a real digit is never dropped");
  assert.equal(findByCode(items, " "), undefined);
});

test("the exact text wins over the same code read the other way", () => {
  const items = [{ sku: "0012345678905", id: 1 }, { sku: "012345678905", id: 2 }];
  assert.equal(findByCode(items, "012345678905")?.id, 2);
});

test("codes are cleaned: control characters, symbology prefix, Arabic digits", () => {
  assert.equal(cleanCode("]E06281001\u001d\n"), "6281001");
  assert.equal(cleanCode("٦٢٨١"), "6281");
  assert.equal(codeKey("00012345678905"), "012345678905");
  assert.equal(codeKey("0123456"), "0123456", "short codes keep their zeros");
});

test("a format with a check digit is accepted at once; the others need two equal reads", () => {
  const g = createReadGuard();
  assert.equal(g("6281001000016", "ean_13"), "6281001000016");
  assert.equal(g("1234", "itf"), null);
  assert.equal(g("1284", "itf"), null, "a different second read is a misread");
  assert.equal(g("1284", "itf"), "1284");
  assert.equal(createReadGuard()("55"), null, "an unknown format is not trusted at once");
});

test("the code in the middle of the picture is chosen", () => {
  const box = (x: number) => ({ x, y: 40, width: 20, height: 20 });
  assert.equal(pickRead([{ rawValue: "A", boundingBox: box(0) }, { rawValue: "B", boundingBox: box(45) }], 110, 100)?.rawValue, "B");
  assert.equal(pickRead([{ rawValue: " " }, { rawValue: "C" }], 100, 100)?.rawValue, "C");
  assert.equal(pickRead([], 100, 100), null);
});

test("darkness is measured on the picture", () => {
  assert.ok(brightness([10, 10, 10, 255, 20, 20, 20, 255]) < DARK_BELOW);
  assert.ok(brightness([200, 200, 200, 255]) > DARK_BELOW);
  assert.equal(brightness([]), 255);
});
