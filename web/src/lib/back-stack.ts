// زر الرجوع (أندرويد والمتصفح): ما دامت شاشة فرعية أو نافذة مفتوحة توجد خطوة واحدة إضافية في سجل
// المتصفح. زر الرجوع يغلق أحدث نافذة فقط، ثم تُضاف الخطوة من جديد إن بقي شيء مفتوح. فلا يخرج
// التطبيق إلا من الرئيسية بلا نوافذ (Capacitor يرجع في السجل إن وُجدت خطوة، وإلا يغلق التطبيق).
// خطوة واحدة بدل خطوة لكل نافذة: لا تتسابق خطوات الإغلاق والفتح المتتالية.

/** close() answers false when the window stays open (work in progress): it keeps its place. */
type Layer = { id: number; close: () => unknown };
type Hist = Pick<History, "pushState" | "back">;
type Win = { history: Hist; addEventListener: (t: "popstate", f: () => void) => void };

export function createBackStack(win: Win) {
  const stack: Layer[] = [];
  let seq = 0;
  let armed = false; // our extra history step exists
  let ignore = 0;
  const arm = () => { if (!armed && stack.length) { win.history.pushState({ samaBack: true }, ""); armed = true; } };
  win.addEventListener("popstate", () => {
    if (ignore > 0) { ignore--; return; }
    armed = false; // Back consumed our step
    const top = stack.pop();
    if (top && top.close() === false) stack.push(top);
    arm(); // something is still open: Back must close it too
  });
  return {
    /** Opens a layer; the returned release() is called when it closes by itself (not by Back). */
    push(close: () => unknown): () => void {
      const layer = { id: ++seq, close };
      stack.push(layer);
      arm();
      return () => {
        const i = stack.findIndex((l) => l.id === layer.id);
        if (i < 0) return; // already closed by Back
        stack.splice(i, 1);
        // Nothing open any more: take our step out, so the next Back leaves the app as usual.
        if (!stack.length && armed) {
          // Deferred: a layer opened in the same moment (close a menu, open a section) keeps it.
          queueMicrotask(() => {
            if (!stack.length && armed) { armed = false; ignore++; win.history.back(); }
          });
        }
      };
    },
    size: () => stack.length,
  };
}

let shared: ReturnType<typeof createBackStack> | null = null;
export function backStack() {
  if (!shared && typeof window !== "undefined") shared = createBackStack(window as unknown as Win);
  return shared;
}
