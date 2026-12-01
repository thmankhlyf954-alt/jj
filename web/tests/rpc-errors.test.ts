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

import { localizeErrorText } from "../src/lib/rpc-errors.ts";

test("translates the duplicate account code error seen on the Day 2 journey", () => {
  assert.equal(
    localizeErrorText('duplicate key value violates unique constraint "accounts_org_id_code_key"'),
    "رمز الحساب مستخدم مسبقاً في هذه الشركة؛ اختر رمزاً آخر.",
  );
});

test("translates the English tail after an Arabic lead and leaves Arabic text alone", () => {
  assert.equal(
    localizeErrorText("حُفظت مسودة لكن تعذر الترحيل: insufficient stock"),
    "حُفظت مسودة لكن تعذر الترحيل: الكمية المتوفرة في المخزون لا تكفي.",
  );
  assert.equal(localizeErrorText("اختر فرع الفاتورة قبل الحفظ"), "اختر فرع الفاتورة قبل الحفظ");
  assert.equal(localizeErrorText("تعذر الحفظ: some unknown english thing"), "تعذر الحفظ: some unknown english thing");
  assert.equal(localizeErrorText("SYP"), "SYP");
});
