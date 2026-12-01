import { test } from "node:test";
import assert from "node:assert/strict";
import { arabicRpcError } from "../src/lib/rpc-errors.ts";

test("translates the credit-invoice error seen on the Day 2 journey", () => {
  assert.equal(arabicRpcError("choose an existing customer for a credit invoice"), "اختر عميلاً مسجلاً، أو اجعل الفاتورة مدفوعة بالكامل.");
});

test("translates common posting errors", () => {
  assert.match(arabicRpcError("paid amount exceeds invoice total"), /أكبر من إجمالي/);
  assert.match(arabicRpcError("insufficient stock"), /المخزون/);
  assert.match(arabicRpcError("sales accounts are not configured"), /حسابات الشركة/);
  assert.match(arabicRpcError("entry already reversed"), /معكوس/);
});

test("keeps unknown messages visible after an Arabic lead", () => {
  assert.equal(arabicRpcError("something new"), "تعذر إكمال العملية (something new)");
  assert.equal(arabicRpcError(""), "حدث خطأ غير معروف.");
  assert.equal(arabicRpcError(undefined), "حدث خطأ غير معروف.");
});
