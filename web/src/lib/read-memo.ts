// يجمع طلبات القراءة المتطابقة التي تصدر في اللحظة نفسها في طلب واحد (مثلاً الصفحة الرئيسية
// ولوحة الأرقام تطلبان الملخص نفسه معاً). لا يحتفظ بأي نتيجة بعد وصولها، فلا تظهر أرقام قديمة.
const inFlight = new Map<string, Promise<unknown>>();

export function sharedRead<T>(key: string, run: () => PromiseLike<T>): Promise<T> {
  const cur = inFlight.get(key) as Promise<T> | undefined;
  if (cur) return cur;
  const p = Promise.resolve(run()).finally(() => { inFlight.delete(key); });
  inFlight.set(key, p);
  return p;
}

/** For tests. */
export function pendingReads(): number {
  return inFlight.size;
}
