// رصد الأخطاء في الإنتاج: أي خطأ غير متوقع في الواجهة (شاشة انهارت أو وعد مرفوض بلا معالجة)
// يُرسل مرة واحدة إلى log_client_error (الترحيل 0062). لا يُرسل أي مبلغ أو بيانات عميل، ولا
// أخطاء الشبكة (ضعف الإنترنت ليس عطلاً في التطبيق)، ولا أكثر من 10 تقارير في الجلسة.
import { isNetworkError } from "./op-key.ts";

export type ErrorReport = { message: string; stack: string | null; path: string; build: string | null };
type Send = (r: ErrorReport) => PromiseLike<unknown>;

const MAX_PER_SESSION = 10;

/** Unexpected errors of this session, newest last, for «إصلاح التطبيق» to show on screen. */
const recent: ErrorReport[] = [];
export function recentErrors(): readonly ErrorReport[] { return recent; }

/** What is worth reporting, trimmed; null for noise (network, browser extensions, empty). */
export function toReport(err: unknown, path: string, build: string | null): ErrorReport | null {
  const e = err instanceof Error ? err : null;
  const message = (e ? `${e.name}: ${e.message}` : typeof err === "string" ? err : "").trim();
  if (!message || isNetworkError(message)) return null;
  if (/ResizeObserver loop|chrome-extension:|moz-extension:|Script error\.?$/i.test(message)) return null;
  return {
    message: message.slice(0, 500),
    stack: e?.stack ? e.stack.slice(0, 2000) : null,
    path: path.split("?")[0].split("#")[0].slice(0, 200),
    build,
  };
}

/** Starts listening; returns a stop function. Duplicate messages are sent once per session. */
export function installErrorReporting(send: Send, build: string | null, win: Window = window): () => void {
  const seen = new Set<string>();
  const report = (err: unknown) => {
    if (seen.size >= MAX_PER_SESSION) return;
    const r = toReport(err, win.location.pathname, build);
    if (!r || seen.has(r.message)) return;
    seen.add(r.message);
    recent.push(r);
    try { void Promise.resolve(send(r)).catch(() => undefined); } catch { /* never throw from the reporter */ }
  };
  const onError = (ev: ErrorEvent) => report(ev.error ?? ev.message);
  const onRejection = (ev: PromiseRejectionEvent) => report(ev.reason);
  win.addEventListener("error", onError);
  win.addEventListener("unhandledrejection", onRejection);
  return () => { win.removeEventListener("error", onError); win.removeEventListener("unhandledrejection", onRejection); };
}
