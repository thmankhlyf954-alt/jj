/**
 * Arabic text for the exceptions raised by the database functions.
 * Server messages stay in English (they are part of the SQL contract and the tests);
 * the UI translates the known ones and shows unknown ones unchanged after an Arabic lead.
 */
const MESSAGES: Array<[RegExp, string]> = [
  [/idempotency key already used with different data|idempotency key reused with different|idempotency key already used by a different request/i, "هذه العملية أُرسلت من قبل ببيانات مختلفة. حدّث الشاشة ثم أعد إدخالها."],
  [/branch does not belong to this organization/i, "الفرع المختار لا يتبع هذه الشركة. اختر الفرع من صورتك في الأعلى."],
  [/cashbox must belong to this organization, branch and currency/i, "الصندوق لا يتبع الفرع أو العملة المختارة. اختر الفرع من صورتك في الأعلى ثم أعد المحاولة."],
  [/contact does not belong to this organization/i, "هذا الاسم لا يتبع المحل الحالي. حدّث الشاشة ثم اختر الاسم من جديد."],
  [/product does not belong to this organization/i, "أحد الأصناف لا يتبع الشركة الحالية. حدّث الشاشة."],
  [/cashbox balance cannot become negative/i, "رصيد الصندوق لا يكفي لهذه العملية. حدّث التطبيق: النسخة الجديدة تقبلها ويظهر الصندوق بالسالب."],
  [/expense account or matching cashbox is not configured|cashbox must match the contact currency and branch|no cash box for this branch and currency/i, "لا يوجد صندوق لهذا الفرع بعملة المحل. افتح التطبيق بحساب المالك مرة واحدة ليُنشأ تلقائياً، ثم أعد المحاولة."],
  [/PGRST202.*record_shop_trade|record_shop_trade.*(could not find|schema cache)/i, "قاعدة البيانات تحتاج تحديث 0052 قبل استخدام هذه النسخة. تواصل مع الدعم."],
  [/owner funds of a purchase are returned by cancelling the purchase/i, "مال المالك في شراء يُعاد بإلغاء الشراء نفسه من «سجل العمليات»."],
  [/owner equity account is not configured/i, "حساب مالك المحل غير موجود. افتح «فحص البيانات» من الإعدادات."],
  [/purchase total must be positive/i, "مجموع الشراء صفر؛ اكتب الكمية والسعر."],
  [/purchase total does not match the owner funds/i, "لم يُسجَّل الشراء: المجموع لم يطابق. أعد المحاولة."],
  [/books are closed through/i, "هذا التاريخ ضمن فترة مقفلة؛ سجّل العملية بتاريخ بعد آخر إقفال."],
  [/books cannot be reopened/i, "لا يمكن إعادة فتح فترة مقفلة؛ اختر تاريخاً بعد آخر إقفال."],
  [/closing date must be today or earlier/i, "تاريخ الإقفال يجب أن يكون اليوم أو قبله."],
  [/only a posted purchase invoice of this organization can be returned/i, "يمكن إرجاع فواتير الشراء المسجّلة فقط. حدّث الشاشة."],
  [/a cash purchase is returned with a full cash refund/i, "الشراء النقدي يُستلم مبلغه من المورد نقداً بالكامل. اختر «استلام المبلغ نقداً»."],
  [/debit exceeds what the shop still owes on this purchase/i, "الخصم أكبر مما بقي عليك للمورد في هذه الفاتورة؛ استلم الفرق نقداً."],
  [/the purchase has no supplier balance to reduce/i, "لا يوجد دين للمورد على هذه الفاتورة؛ استلم المبلغ نقداً."],
  [/insufficient stock to return to the supplier/i, "بِيع جزء من هذه البضاعة، فلا يمكن إرجاعه للمورد. قلّل الكمية المرتجعة."],
  [/a purchase with returns is cancelled by returning what is left/i, "أُرجع جزء من هذا الشراء من قبل؛ ألغِه بإرجاع ما تبقى منه."],
  [/return quantity exceeds what is left to return/i, "الكمية المرتجعة أكبر من المتبقي في الفاتورة. حدّث الشاشة."],
  [/only a posted sales invoice of this organization can be returned/i, "يمكن إرجاع فواتير البيع المرحّلة فقط."],
  [/credit exceeds what the customer still owes on this invoice/i, "الخصم من الدين أكبر من الباقي على هذه الفاتورة؛ رُدّ الفرق نقداً."],
  [/a cash sale is returned with a full cash refund/i, "البيع النقدي يُرَدّ مبلغه نقداً بالكامل."],
  [/refund exceeds the return total/i, "المبلغ المردود أكبر من قيمة المرتجع."],
  [/line does not belong to this invoice/i, "أحد الأصناف لا يتبع هذه الفاتورة. حدّث الشاشة."],
  [/each invoice line may appear once/i, "كُرّر صنف في المرتجع. حدّث الشاشة."],
  [/return total must be positive/i, "اختر الكمية المرتجعة."],
  [/return date cannot be before the invoice date/i, "تاريخ المرتجع قبل تاريخ الفاتورة. تحقق من تاريخ الجهاز."],
  [/sales returns are append-only/i, "المرتجع المسجّل لا يُعدَّل؛ سجّل مستنداً جديداً."],
  [/PGRST202.*(record_sales_return|sales_return_context)|(record_sales_return|sales_return_context).*(could not find|schema cache)/i, "قاعدة البيانات تحتاج تحديث 0055 قبل استخدام المرتجع. تواصل مع الدعم."],
  [/invalid counted amount/i, "اكتب المبلغ المعدود بشكل صحيح."],
  [/cashbox must belong to this organization$/i, "الصندوق لا يتبع هذا المحل."],
  [/account code .* is already used by another account type/i, "رمز حساب النظام مستخدم لحساب من نوع آخر. تواصل مع الدعم."],
  [/PGRST202.*(record_cash_count|get_cash_shift)|(record_cash_count|get_cash_shift).*(could not find|schema cache)/i, "قاعدة البيانات تحتاج تحديث 0056 قبل استخدام إغلاق الصندوق. تواصل مع الدعم."],
  [/between 1 and 5 photos per item/i, "صوّر القطعة من 1 إلى 5 صور."],
  [/invalid image prints|invalid image model/i, "تعذر حفظ صور القطعة. حدّث التطبيق ثم أعد التصوير."],
  [/product must belong to this organization/i, "هذا الصنف لا يتبع هذا المحل. حدّث الشاشة."],
  [/PGRST202.*(save_product_image_prints|list_product_image_prints|product_image_prints_signature|clear_product_image_prints)|(save_product_image_prints|list_product_image_prints|product_image_prints_signature|clear_product_image_prints).*(could not find|schema cache)/i, "قاعدة البيانات تحتاج تحديث 0059 قبل استخدام التعرّف بالصورة. تواصل مع الدعم."],
  [/invalid staff login/i, "اسم الدخول: من 3 إلى 24 حرفاً إنجليزياً صغيراً أو رقماً، ويبدأ بحرف."],
  [/staff login is taken/i, "اسم الدخول هذا مستخدم. أضف رقماً أو اسم المحل إليه."],
  [/invalid staff name/i, "اكتب اسم الموظف."],
  [/password must have 8/i, "كلمة المرور من 8 أحرف على الأقل."],
  [/password is too easy|password.*(weak|pwned|leaked)/i, "كلمة المرور سهلة. اضغط «كلمة مرور جديدة» لاقتراح أفضل."],
  [/only an owner can add a manager/i, "صاحب المحل وحده يضيف مديراً."],
  [/this account was not created by the shop/i, "هذا الحساب يملكه صاحبه؛ هو وحده يغيّر كلمة مروره."],
  [/too many staff accounts today/i, "أُنشئت حسابات كثيرة اليوم. أعد المحاولة غداً."],
  [/staff accounts are not available yet/i, "إنشاء حسابات الموظفين غير مفعّل على الخادم بعد."],
  [/password changed but the old phone/i, "تغيّرت كلمة المرور، لكن الهاتف القديم ما زال داخلاً. أعد المحاولة."],
  [/this shop works in lira only since it was switched/i, "هذه العملية بالدولار، من قبل تحويل المحل إلى الليرة، فلا تُسجَّل ولا تُلغى الآن. سجّلها من جديد بالليرة."],
  [/stock without a branch must be assigned/i, "توجد بضاعة قديمة بلا فرع. تواصل مع الدعم قبل التحويل."],
  [/only a dollar shop can be switched/i, "هذا المحل ليس بالدولار، فلا يلزم تحويله."],
  [/PGRST202.*(switch_shop_to_lira|set_price_follows_rate|follow_rate_for_all)|(switch_shop_to_lira|set_price_follows_rate|follow_rate_for_all).*(could not find|schema cache)/i, "قاعدة البيانات تحتاج تحديث 0086 قبل هذه الخطوة."],
  [/set the exchange rate first/i, "حدّد سعر صرف الدولار أولاً من «سعر الصرف»."],
  [/purchased goods were already sold/i, "بِيع جزء من هذه البضاعة، فلا يمكن إلغاء الشراء. ألغِ البيع أولاً."],
  [/operation already cancelled/i, "هذه العملية أُلغيت من قبل. حدّث السجل لترى حالتها."],
  [/purchase invoice not found|purchase invoice is not posted/i, "لم تُوجد فاتورة الشراء. حدّث الشاشة."],
  [/payment not found/i, "لم تُوجد الدفعة. حدّث الشاشة."],
  [/PGRST202.*(cancel_purchase|cancel_contact_payment|get_cash_book)|(cancel_purchase|cancel_contact_payment|get_cash_book).*(could not find|schema cache)/i, "قاعدة البيانات تحتاج تحديث 0072 قبل استخدام هذه الميزة. تواصل مع الدعم."],
  [/invalid list price/i, "اكتب سعر البيع أولاً."],
  [/an item counted in cartons cannot have a carton size/i, "الصنف المعدود بالكرتونة لا يحتاج عدد قطع؛ غيّر وحدته إلى قطعة أولاً."],
  [/invalid pack size|a carton holds between/i, "عدد القطع في الكرتونة يكون رقماً صحيحاً من 2 إلى 100000."],
  [/PGRST202.*set_product_pack|set_product_pack.*(could not find|schema cache)/i, "قاعدة البيانات تحتاج تحديث 0060 قبل استخدام الكرتونة. تواصل مع الدعم."],
  [/list currency must differ from the product currency/i, "عملة المحل نفسها دولار؛ لا حاجة لتثبيت السعر بالدولار."],
  [/invalid rounding step/i, "اختر تقريباً صحيحاً."],
  [/PGRST202.*(set_product_list_price|list_all_prices_in|set_list_price_step)|(set_product_list_price|list_all_prices_in|set_list_price_step).*(could not find|schema cache)/i, "قاعدة البيانات تحتاج تحديث 0057 قبل تثبيت الأسعار بالدولار. تواصل مع الدعم."],
  [/customer debt is not linked to a currency/i, "دَين هذا الزبون غير مربوط بالدولار."],
  [/only a customer debt can be linked/i, "الربط بالدولار متاح لديون الزبائن فقط."],
  [/unlink the customer before linking to another currency/i, "ألغِ الربط الحالي أولاً."],
  [/link currency must differ from the customer currency/i, "حساب الزبون بالدولار أصلاً؛ لا حاجة للربط."],
  [/payment exceeds outstanding balance/i, "المبلغ أكبر من الدين. اكتب مبلغاً لا يزيد على الباقي."],
  [/PGRST202.*(receive_linked_payment|set_contact_debt_link|list_linked_debts)|(receive_linked_payment|set_contact_debt_link|list_linked_debts).*(could not find|schema cache)/i, "قاعدة البيانات تحتاج تحديث 0058 قبل ربط الديون بالدولار. تواصل مع الدعم."],
  [/barcode already used by another item/i, "هذا الباركود مسجّل لصنف آخر. ابحث عنه في «المخزون» أو امسح باركوداً مختلفاً."],
  [/stock tracking cannot be toggled/i, "لا يمكن إيقاف تتبع الكمية لصنف له حركات سابقة."],
  [/opening quantity must be positive/i, "اكتب كمية أكبر من صفر."],
  [/unit cost must be omitted for stock decreases|unit cost must be a nonnegative|unit cost is required/i, "تحقق من سعر الشراء."],
  [/active stock-tracked product not found/i, "هذا الصنف لا يُتتبَّع مخزونه. فعّل «تتبع الكمية» أولاً."],
  [/subscription expired/i, "انتهت مدة الاشتراك. اطلب كود التفعيل من الوكيل وأدخله من القائمة، ثم «الاشتراك»."],
  [/this account already has a shop/i, "هذا البريد لديه محل مسجّل بالفعل. كل بريد إلكتروني يملك محلاً واحداً: ادخل بنفس الحساب على الويب والتطبيق، أو استخدم بريداً آخر لمحل جديد."],
  [/no account uses this email yet/i, "لا يوجد حساب بهذا البريد. اطلب من الموظف أن ينزّل التطبيق وينشئ حساباً أولاً."],
  [/already a member of this organization/i, "هذا الشخص موظف في المحل من قبل؛ لا حاجة لإضافته."],
  [/member limit of the plan reached/i, "وصلت إلى حد الموظفين في باقتك. فعّل باقة أكبر بكود."],
  [/too many failed attempts/i, "محاولات خاطئة كثيرة. حاول بعد ساعة."],
  [/only an owner can/i, "هذا الإجراء لصاحب المحل فقط."],
  [/an organization must keep at least one owner/i, "يجب أن يبقى للمحل صاحب واحد على الأقل."],
  [/invalid barcode, product name, or amount/i, "تحقق من الباركود واسم الصنف وسعره."],
  [/accounts_org_id_code_key/i, "رمز الحساب مستخدم مسبقاً في هذه الشركة؛ اختر رمزاً آخر."],
  [/duplicate key value violates unique constraint/i, "هذه القيمة مسجلة مسبقاً؛ استخدم قيمة مختلفة."],
  [/violates foreign key constraint/i, "لا يمكن تنفيذ العملية لأنها مرتبطة بسجل آخر غير موجود أو مستخدم. حدّث الشاشة ثم أعد المحاولة."],
  [/violates check constraint/i, "إحدى القيم المدخلة غير مقبولة. راجع المبالغ والكميات ثم أعد المحاولة."],
  [/violates not-null constraint/i, "حقل مطلوب ترك فارغاً. أكمل الحقول ثم أعد المحاولة."],
  [/row-level security/i, "لا تملك صلاحية تنفيذ هذه العملية. اطلبها من صاحب المحل."],
  [/failed to fetch|network ?error|load failed/i, "تعذر الاتصال بالخادم؛ تحقق من الإنترنت ثم أعد المحاولة."],
  [/choose an existing customer for a credit invoice/i, "اختر عميلاً مسجلاً، أو اجعل الفاتورة مدفوعة بالكامل."],
  [/choose an existing supplier for a credit purchase/i, "اختر مورداً مسجلاً، أو اجعل فاتورة الشراء مدفوعة بالكامل."],
  [/a customer record is required for an unpaid invoice balance/i, "الرصيد غير المدفوع يحتاج عميلاً مسجلاً."],
  [/invoice total must be positive/i, "إجمالي الفاتورة يجب أن يكون أكبر من صفر."],
  [/invoice has no lines|purchase invoice has no lines/i, "الفاتورة لا تحتوي أي صنف. أضف صنفاً ثم أعد المحاولة."],
  [/paid amount exceeds invoice total/i, "المبلغ المدفوع أكبر من إجمالي الفاتورة. صحّح المبلغ المدفوع."],
  [/paid amount cannot be negative/i, "المبلغ المدفوع لا يمكن أن يكون سالباً."],
  [/choose a cashbox matching invoice currency and branch/i, "اختر صندوقاً بنفس عملة الفاتورة وفرعها."],
  [/select a customer with the same invoice currency/i, "اختر عميلاً بنفس عملة الفاتورة."],
  [/select a supplier with the same invoice currency/i, "اختر مورداً بنفس عملة الفاتورة."],
  [/invoice currency must match every product currency/i, "عملة الفاتورة يجب أن تطابق عملة كل صنف فيها."],
  [/credit limit/i, "تجاوز هذا البيع حد الدين المسموح لهذا الزبون. اقبض جزءاً نقداً أو اطلب تسديد دينه أولاً."],
  [/insufficient stock in source branch|insufficient stock|no stock is available in this branch|inventory cannot become negative/i, "الكمية المتوفرة في المخزون لا تكفي. سجّل شراء البضاعة أولاً، أو قلّل الكمية."],
  [/insufficient source cashbox balance|cashbox balance/i, "رصيد الصندوق المسجّل لا يكفي لهذه العملية. إن كان في الدرج نقود لم تُسجَّل، سجّلها أولاً."],
  [/payment exceeds outstanding balance/i, "المبلغ أكبر من الدين. اكتب مبلغاً لا يزيد على الباقي."],
  [/payment must be positive/i, "المبلغ يجب أن يكون أكبر من صفر."],
  [/a till count is corrected by counting again/i, "فرق الجرد لا يُلغى. أعد عدّ الصندوق وسيُصحَّح الفرق."],
  [/return entries cannot be reversed/i, "قيد المرتجع لا يُعكس."],
  [/inventory adjustments require a compensating stock adjustment/i, "حركة المخزون لا تُعكس. صحّح الكمية بجرد جديد."],
  [/the switch to the lira cannot be reversed/i, "التحويل إلى الليرة الجديدة لا يُعكس."],
  [/cash refund exceeds what was paid on this invoice/i, "لا يمكن إرجاع نقد أكثر مما دُفع في هذه الفاتورة. أنقص الدين بالباقي، أو اطلب من صاحب المحل."],
  [/stock cannot be received without its ledger entry/i, "لا يُدخل المخزون دون قيده المحاسبي."],
  [/entry already reversed/i, "هذا القيد معكوس مسبقاً."],
  [/entry is not balanced per currency/i, "القيد غير متوازن: المدين لا يساوي الدائن."],
  [/invoice is not a draft|purchase invoice is not a draft/i, "الفاتورة ليست مسودة؛ ربما رُحّلت مسبقاً."],
  [/already posted with a different request/i, "الفاتورة مرحّلة مسبقاً ببيانات مختلفة."],
  [/currency is not enabled/i, "هذه العملة غير مفعّلة للمحل. اختر عملة المحل أو فعّلها من الإعدادات."],
  [/(sales|receivable|payable|inventory|tax|control|purchase expense|input tax asset).* accounts? (is|are) not configured|must be configured/i, "حسابات المحل الأساسية غير مكتملة. افتح التطبيق بحساب المالك مرة ليُكمل الإعداد، أو تواصل مع الدعم."],
  [/AI consent required|consent_required/i, "المساعد الذكي متوقف حتى يوافق صاحب المحل على إرسال بيانات المحل إليه. يوافق المالك من شاشة «الدعم»."],
  [/only an owner can allow the AI assistant/i, "صاحب المحل فقط يستطيع تفعيل المساعد الذكي."],
  [/^(internal( server)? error|bad gateway|service unavailable|gateway time-?out|upstream .*|statement timeout.*|canceling statement due to statement timeout)$/i, "الخادم مشغول الآن. أعد المحاولة بعد قليل."],
  [/forbidden|not authenticated|permission denied/i, "لا تملك صلاحية تنفيذ هذه العملية. اطلبها من صاحب المحل."],
];

export function arabicRpcError(message: string | null | undefined): string {
  const raw = (message ?? "").trim();
  if (!raw) return "حدث خطأ غير معروف. أعد المحاولة، وإن تكرر فافتح «إصلاح التطبيق» من القائمة أو تواصل مع الدعم.";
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
  // The English part can sit in the middle ("…: cashbox balance …: <box name in Arabic> …"),
  // so try each ": " from the left and translate the first tail that starts in English.
  for (let cut = text.indexOf(": "); cut >= 0; cut = text.indexOf(": ", cut + 2)) {
    const tail = text.slice(cut + 2);
    if (!/^[A-Za-z]/.test(tail) || !LATIN_WORDS.test(tail)) continue;
    const translated = arabicRpcError(tail);
    if (!translated.startsWith("تعذر إكمال العملية")) return `${text.slice(0, cut)}: ${translated}`;
  }
  return text;
}
