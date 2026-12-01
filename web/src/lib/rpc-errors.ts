/**
 * Arabic text for the exceptions raised by the database functions.
 * Server messages stay in English (they are part of the SQL contract and the tests);
 * the UI translates the known ones and shows unknown ones unchanged after an Arabic lead.
 */
const MESSAGES: Array<[RegExp, string]> = [
  [/choose an existing customer for a credit invoice/i, "اختر عميلاً مسجلاً، أو اجعل الفاتورة مدفوعة بالكامل."],
  [/choose an existing supplier for a credit purchase/i, "اختر مورداً مسجلاً، أو اجعل فاتورة الشراء مدفوعة بالكامل."],
  [/a customer record is required for an unpaid invoice balance/i, "الرصيد غير المدفوع يحتاج عميلاً مسجلاً."],
  [/invoice total must be positive/i, "إجمالي الفاتورة يجب أن يكون أكبر من صفر."],
  [/invoice has no lines|purchase invoice has no lines/i, "الفاتورة لا تحتوي أي سطر."],
  [/paid amount exceeds invoice total/i, "المبلغ المدفوع أكبر من إجمالي الفاتورة."],
  [/paid amount cannot be negative/i, "المبلغ المدفوع لا يمكن أن يكون سالباً."],
  [/choose a cashbox matching invoice currency and branch/i, "اختر صندوقاً بنفس عملة الفاتورة وفرعها."],
  [/select a customer with the same invoice currency/i, "اختر عميلاً بنفس عملة الفاتورة."],
  [/select a supplier with the same invoice currency/i, "اختر مورداً بنفس عملة الفاتورة."],
  [/invoice currency must match every product currency/i, "عملة الفاتورة يجب أن تطابق عملة كل صنف فيها."],
  [/credit limit/i, "تجاوز هذا البيع حد الائتمان المسموح للعميل."],
  [/insufficient stock in source branch|insufficient stock|no stock is available in this branch|inventory cannot become negative/i, "الكمية المتوفرة في المخزون لا تكفي."],
  [/insufficient source cashbox balance|cashbox balance/i, "رصيد الصندوق لا يكفي لهذه العملية."],
  [/payment exceeds outstanding balance/i, "المبلغ أكبر من الرصيد المستحق."],
  [/payment must be positive/i, "المبلغ يجب أن يكون أكبر من صفر."],
  [/entry already reversed/i, "هذا القيد معكوس مسبقاً."],
  [/entry is not balanced per currency/i, "القيد غير متوازن: المدين لا يساوي الدائن."],
  [/invoice is not a draft|purchase invoice is not a draft/i, "الفاتورة ليست مسودة؛ ربما رُحّلت مسبقاً."],
  [/already posted with a different request/i, "الفاتورة مرحّلة مسبقاً ببيانات مختلفة."],
  [/currency is not enabled/i, "هذه العملة غير مفعّلة للشركة."],
  [/(sales|receivable|payable|inventory|tax|control|purchase expense|input tax asset).* accounts? (is|are) not configured|must be configured/i, "حسابات الشركة الأساسية غير مكتملة الإعداد."],
  [/forbidden|not authenticated|permission denied/i, "لا تملك صلاحية تنفيذ هذه العملية."],
];

export function arabicRpcError(message: string | null | undefined): string {
  const raw = (message ?? "").trim();
  if (!raw) return "حدث خطأ غير معروف.";
  for (const [pattern, text] of MESSAGES) if (pattern.test(raw)) return text;
  return `تعذر إكمال العملية (${raw})`;
}
