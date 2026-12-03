// «إصلاح التطبيق»: فحوص متتالية لكل جزء من التطبيق. كل فحص يعرف مكانه في الكود (where)،
// ويصلح ما يمكن إصلاحه على الجهاز بأمان (نسخ محفوظة تالفة، جلسة منتهية، مبيعات لم تُرسل)،
// وما لا يمكن إصلاحه يُعرض على الشاشة ويُرسل تقريراً إلى سجل الأخطاء (log_client_error).
// لا يحذف أبداً البيع المحفوظ دون إنترنت (sama-outbox) ولا مفاتيح عدم التكرار (sama-op).
import { parseFxSetting } from "./fx.ts";

export type CheckStatus = "ok" | "fixed" | "warn" | "fail";
export type Bi = [ar: string, en: string];
export type CheckOutcome = { status: CheckStatus; detail: Bi; error?: string };
export type Check = { id: string; title: Bi; where: string; run: () => Promise<CheckOutcome> };
export type CheckResult = CheckOutcome & { id: string; title: Bi; where: string; ms: number };

const TIMEOUT_MS = 15_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout after ${ms / 1000}s`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

export function errorText(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`.slice(0, 400);
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message).slice(0, 400);
  return String(e).slice(0, 400);
}

/** Runs every check in order; a check that throws or hangs becomes a failure, never a crash. */
export async function runChecks(checks: Check[], onResult?: (r: CheckResult) => void, timeoutMs = TIMEOUT_MS): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const c of checks) {
    const t0 = Date.now();
    let o: CheckOutcome;
    try { o = await withTimeout(c.run(), timeoutMs); } catch (e) {
      o = { status: "fail", detail: ["توقف هذا الفحص بخطأ غير متوقع", "This check stopped with an unexpected error"], error: errorText(e) };
    }
    const r: CheckResult = { ...o, id: c.id, title: c.title, where: c.where, ms: Date.now() - t0 };
    out.push(r);
    onResult?.(r);
  }
  return out;
}

export type StoreLike = { readonly length: number; key(i: number): string | null; getItem(k: string): string | null; removeItem(k: string): void };

/** Saved copies that may be rebuilt from the server; anything else is never touched. */
const REBUILDABLE = ["sama-cache:", "sama-today:", "sama-ctx", "sama-update-check"];

/** Removes saved copies that can no longer be read (they are fetched again); returns the removed keys. */
export function repairStorage(kv: StoreLike): { checked: number; removed: string[] } {
  const keys: string[] = [];
  for (let i = 0; i < kv.length; i++) { const k = kv.key(i); if (k && k.startsWith("sama-")) keys.push(k); }
  const removed: string[] = [];
  for (const k of keys) {
    const raw = kv.getItem(k);
    if (raw === null) continue;
    let bad = false;
    if (k.startsWith("sama-fx:")) bad = parseFxSetting(raw) === null;
    else if (REBUILDABLE.some((p) => k.startsWith(p))) {
      try { JSON.parse(raw); } catch { bad = true; }
    }
    if (bad) { kv.removeItem(k); removed.push(k); }
  }
  return { checked: keys.length, removed };
}

/** The top frame of a stack that points into the app's own code (file:line), or null. */
export function topFrame(stack: string | null | undefined): string | null {
  if (!stack) return null;
  for (const line of stack.split("\n")) {
    const m = line.match(/((?:https?:\/\/[^\s)]+|\/[^\s)]+)\.(?:js|ts|tsx)(?::\d+){1,2})/);
    if (m) return m[1].replace(/^https?:\/\/[^/]+/, "");
  }
  return null;
}

/** Plain-text report for the error log or to paste to support. */
export function doctorReport(results: CheckResult[], meta: { build: string | null; device: string; at: string }): string {
  const lines = [`Sama doctor · build ${meta.build ?? "?"} · ${meta.at}`, meta.device.slice(0, 160)];
  for (const r of results) {
    if (r.status === "ok") continue;
    lines.push(`[${r.status.toUpperCase()}] ${r.id} @ ${r.where}: ${r.detail[1]}${r.error ? ` — ${r.error}` : ""}`);
  }
  if (lines.length === 2) lines.push("all checks passed");
  return lines.join("\n");
}

export function summary(results: CheckResult[]): { ok: number; fixed: number; warn: number; fail: number } {
  const s = { ok: 0, fixed: 0, warn: 0, fail: 0 };
  for (const r of results) s[r.status]++;
  return s;
}
