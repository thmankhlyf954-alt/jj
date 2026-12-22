// يجمع طلبات القراءة المتطابقة التي تصدر في اللحظة نفسها في طلب واحد (مثلاً الصفحة الرئيسية
// ولوحة الأرقام تطلبان الملخص نفسه معاً). لا يحتفظ بأي نتيجة بعد وصولها، فلا تظهر أرقام قديمة.
const inFlight = new Map<string, Promise<unknown>>();

// Raised when queued operations turn out to be on the server: a read started before that may lack
// them, so a later one never joins it and readConfirmed (shop.ts) reads again.
let epoch = 0;
export const readEpoch = (): number => epoch;
export function staleReads(): void { epoch++; }

export function sharedRead<T>(name: string, run: () => PromiseLike<T>): Promise<T> {
  const key = `${epoch}:${name}`;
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
