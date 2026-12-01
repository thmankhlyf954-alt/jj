/**
 * Arabic text for the exceptions raised by the database functions.
 * Server messages stay in English (they are part of the SQL contract and the tests);
 * the UI translates the known ones and shows unknown ones unchanged after an Arabic lead.
 */
const MESSAGES: Array<[RegExp, string]> = [
  [/barcode already used by another item/i, "هذا الباركود مسجّل لصنف آخر."],
  [/converted price does not match the invoice exchange rate/i, "سعر الصنف بالليرة لا يطابق سعر الدولار في الفاتورة. أعد فتح الفاتورة ليُحسب من جديد."],
  [/a converted price needs the invoice exchange rate/i, "الفاتورة فيها أصناف بالدولار بلا سعر صرف. حدّد سعر الدولار ثم أعد المحاولة."],
  [/exchange rate of an invoice with converted lines cannot change/i, "لا يُغيَّر سعر الصرف لفاتورة فيها أصناف بالدولار."],
  [/invalid exchange rate currencies/i, "عملة سعر الصرف غير صحيحة."],
  [/invalid exchange rate/i, "اكتب سعر الدولار رقماً أكبر من صفر، مثل 12000 أو 11950.5."],
  [/organization name must contain/i, "اكتب اسماً للمحل من حرفين إلى 200 حرف."],
  [/converted amount is out of range/i, "المبلغ بعد التحويل كبير جداً."],
  [/counted cash must be a nonnegative amount/i, "اكتب المبلغ الموجود في الدرج، صفراً أو أكثر."],
  [/an opening balance can only add cash/i, "الدرج فيه أقل من الدفتر. سجّله عجزاً لا رصيد بداية."],
  [/cashbox not found/i, "الصندوق غير موجود."],
  [/stock tracking cannot be toggled/i, "لا يمكن إيقاف تتبع الكمية لصنف له حركات سابقة."],
  [/opening quantity must be positive/i, "اكتب كمية أكبر من صفر."],
  [/unit cost must be omitted for stock decreases|unit cost must be a nonnegative|unit cost is required/i, "تحقق من سعر الشراء."],
  [/active stock-tracked product not found/i, "هذا الصنف لا يُتتبَّع مخزونه. فعّل «تتبع الكمية» أولاً."],
  [/subscription expired/i, "انتهت مدة الاشتراك. اطلب كود التفعيل من الوكيل وأدخله من القائمة، ثم «الاشتراك»."],
  [/no account uses this email yet/i, "لا يوجد حساب بهذا البريد. اطلب من الموظف أن ينزّل التطبيق وينشئ حساباً أولاً."],
  [/already a member of this organization/i, "هذا الشخص موظف في المحل من قبل."],
  [/member limit of the plan reached/i, "وصلت إلى حد الموظفين في باقتك. فعّل باقة أكبر بكود."],
  [/too many failed attempts/i, "محاولات خاطئة كثيرة. حاول بعد ساعة."],
  [/only an owner can/i, "هذا الإجراء لصاحب المحل فقط."],
  [/an organization must keep at least one owner/i, "يجب أن يبقى للمحل صاحب واحد على الأقل."],
  [/invalid barcode, product name, or amount/i, "تحقق من الباركود واسم الصنف وسعره."],
  [/accounts_org_id_code_key/i, "رمز الحساب مستخدم مسبقاً في هذه الشركة؛ اختر رمزاً آخر."],
  [/duplicate key value violates unique constraint/i, "هذه القيمة مسجلة مسبقاً؛ استخدم قيمة مختلفة."],
  [/violates foreign key constraint/i, "لا يمكن تنفيذ العملية لأنها مرتبطة بسجل آخر غير موجود أو مستخدم."],
  [/violates check constraint/i, "إحدى القيم المدخلة غير مقبولة."],
  [/violates not-null constraint/i, "حقل مطلوب ترك فارغاً."],
  [/row-level security/i, "لا تملك صلاحية تنفيذ هذه العملية."],
  [/failed to fetch|network ?error|load failed/i, "تعذر الاتصال بالخادم؛ تحقق من الإنترنت ثم أعد المحاولة."],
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
  [/insufficient source cashbox balance|cashbox balance/i, "رصيد الصندوق المسجّل لا يكفي لهذه العملية. إن كان في الدرج نقود لم تُسجَّل، سجّلها أولاً."],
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

const ARABIC = /[\u0600-\u06FF]/;
const LATIN_WORDS = /[A-Za-z]{3,}(?:\s+[A-Za-z_"]+){1,}/;

/**
 * For any error text shown to the user: keeps Arabic text as is and replaces an English
 * server message (whole text, or the part after the last ": ") with its Arabic meaning.
 */
export function localizeErrorText(text: string): string {
  if (!LATIN_WORDS.test(text)) return text;
  if (!ARABIC.test(text)) return arabicRpcError(text);
  const cut = text.lastIndexOf(": ");
  if (cut < 0) return text;
  const head = text.slice(0, cut);
  const tail = text.slice(cut + 2);
  if (ARABIC.test(tail) || !LATIN_WORDS.test(tail)) return text;
  const translated = arabicRpcError(tail);
  return translated.startsWith("تعذر إكمال العملية") ? text : `${head}: ${translated}`;
}
