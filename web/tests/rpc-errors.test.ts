import { test } from "node:test";
import assert from "node:assert/strict";
import { arabicRpcError } from "../src/lib/rpc-errors.ts";

test("translates the credit-invoice error seen on the Day 2 journey", () => {
  assert.equal(arabicRpcError("choose an existing customer for a credit invoice"), "اختر عميلاً مسجلاً، أو اجعل الفاتورة مدفوعة بالكامل.");
});

test("translates common posting errors", () => {
  assert.match(arabicRpcError("paid amount exceeds invoice total"), /أكبر من إجمالي/);
  assert.match(arabicRpcError("insufficient stock"), /المخزون/);
  assert.match(arabicRpcError("sales accounts are not configured"), /حسابات المحل/);
  assert.match(arabicRpcError("entry already reversed"), /معكوس/);
});

test("keeps unknown messages visible after an Arabic lead", () => {
  assert.equal(arabicRpcError("something new"), "تعذر إكمال العملية (something new)");
  assert.match(arabicRpcError(""), /^حدث خطأ غير معروف\. أعد المحاولة/);
  assert.match(arabicRpcError(undefined), /^حدث خطأ غير معروف\. أعد المحاولة/);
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
    "حُفظت مسودة لكن تعذر الترحيل: الكمية المتوفرة في المخزون لا تكفي. سجّل شراء البضاعة أولاً، أو قلّل الكمية.",
  );
  assert.equal(localizeErrorText("اختر فرع الفاتورة قبل الحفظ"), "اختر فرع الفاتورة قبل الحفظ");
  assert.equal(localizeErrorText("تعذر الحفظ: some unknown english thing"), "تعذر الحفظ: some unknown english thing");
  assert.equal(localizeErrorText("SYP"), "SYP");
});

test("every known message tells the user what to do next, not only what went wrong", () => {
  for (const raw of ["insufficient stock", "forbidden", "credit limit exceeded", "invoice has no lines", "payment exceeds outstanding balance", "barcode already used by another item"]) {
    const t = arabicRpcError(raw);
    assert.ok(t.split(/[.؛]/).filter((x) => x.trim()).length >= 2, `${raw} → ${t}`);
  }
});

test("an English message in the middle, followed by an Arabic box name, is still translated", () => {
  const out = localizeErrorText("لم تُسجَّل العملية: cashbox balance cannot become negative: صندوق الفرع الرئيسي SYP (balance -2438511)");
  assert.ok(out.startsWith("لم تُسجَّل العملية: رصيد الصندوق لا يكفي"), out);
  assert.ok(!/cashbox balance/.test(out));
});
