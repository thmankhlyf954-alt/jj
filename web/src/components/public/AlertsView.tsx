"use client";
// Opened in the phone's browser from the platform owner's app. It lets this browser show support
// alerts even when the app is closed. The app itself cannot receive them without a push account, and
// signing in here would sign the app out (one device per account), so a one-time code links the two.
import { useEffect, useState } from "react";
import { BellRing } from "lucide-react";
import { tokenFromHash } from "@/lib/debt-link";
import { withBasePath } from "@/lib/base-path";
import { supabase } from "@/lib/supabase";
import { useTr } from "@/components/premium/i18n";
import { Notice, PublicShell } from "./PublicShell";

/** Opens the Android app; the address is the one the app already answers to (native-oauth.ts). */
const APP_LINK = "com.sama.business://login-callback?open=support";

function bytes(key: string): Uint8Array<ArrayBuffer> {
  const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
const same = (a: ArrayBuffer | null | undefined, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);

type State = "loading" | "ready" | "unsupported" | "nocode" | "busy" | "done" | "denied" | "expired" | "failed" | "unsent";

export function AlertsView() {
  const tr = useTr();
  const [state, setState] = useState<State>("loading");
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    const c = tokenFromHash(window.location.hash);
    setCode(c);
    setState(!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window) ? "unsupported" : c ? "ready" : "nocode");
  }, []);

  async function enable() {
    setState("busy");
    try {
      if (await Notification.requestPermission() !== "granted") { setState("denied"); return; }
      const { data, error } = await supabase.functions.invoke("support-notify", { body: { action: "key" } });
      if (error || typeof data?.key !== "string") throw new Error("no key");
      const key = bytes(data.key);
      await navigator.serviceWorker.register(withBasePath("/sw.js", process.env.NEXT_PUBLIC_BASE_PATH ?? ""), { scope: withBasePath("/", process.env.NEXT_PUBLIC_BASE_PATH ?? "") });
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (sub && !same(sub.options.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const r = await supabase.functions.invoke("support-notify", { body: { action: "register", code, subscription: sub.toJSON() } });
      if (r.error) {
        const status = (r.error as { context?: Response }).context?.status;
        setState(status === 403 ? "expired" : "failed");
        return;
      }
      window.history.replaceState(null, "", window.location.pathname);
      setState(Number((r.data as { sent?: number } | null)?.sent ?? 0) > 0 ? "done" : "unsent");
    } catch { setState("failed"); }
  }

  const back = <a className="btn btn-primary w-full" href={APP_LINK}>{tr("افتح التطبيق", "Open the app")}</a>;
  const web = <a className="btn btn-soft mt-2 w-full" href={withBasePath("/", process.env.NEXT_PUBLIC_BASE_PATH ?? "")}>{tr("افتح نسخة المتصفح", "Open in the browser")}</a>;
  return (
    <PublicShell>
      {state === "loading" ? <p className="py-16 text-center text-[var(--p-muted)]">…</p>
        : state === "unsupported" ? <Notice title={tr("هذا المتصفح لا يدعم الإشعارات", "This browser has no notifications")} body={tr("افتح الصفحة في متصفح كروم على هاتف أندرويد. على الآيفون: أضف الموقع إلى الشاشة الرئيسية أولاً ثم افتحه منها.", "Open this page in Chrome on Android. On iPhone, add the site to the Home Screen first and open it from there.")} />
        : state === "nocode" ? <Notice title={tr("رسائل الدعم", "Support messages")} body={tr("الرسائل والردود داخل التطبيق، في قسم «الدعم».", "Messages and answers are in the app, under Support.")}>{back}{web}</Notice>
        : state === "done" ? <Notice title={tr("تم التفعيل ✓", "Turned on ✓")} body={tr("وصلك الآن إشعار تجربة. ستصلك رسائل الدعم على هذا الهاتف حتى والتطبيق مغلق. إن لم يصل الإشعار، فاسمح لإشعارات المتصفح من إعدادات الهاتف.", "A test notification was sent. Support messages will reach this phone even when the app is closed. If none came, allow the browser's notifications in the phone's settings.")}>{back}{web}</Notice>
        : state === "denied" ? <Notice title={tr("الإشعارات ممنوعة", "Notifications are blocked")} body={tr("اضغط على القفل بجانب عنوان الصفحة، ثم الأذونات، واسمح بالإشعارات، ثم أعد المحاولة.", "Tap the lock beside the address, open Permissions, allow notifications, then try again.")}><button type="button" className="btn btn-primary w-full" onClick={() => void enable()}>{tr("إعادة المحاولة", "Try again")}</button></Notice>
        : state === "unsent" ? <Notice title={tr("لم يصل إشعار التجربة", "The test notification was not sent")} body={tr("ارجع إلى التطبيق واضغط «تفعيل إشعارات الهاتف» مرة أخرى.", "Go back to the app and tap “Turn on phone alerts” again.")}>{back}</Notice>
        : state === "expired" ? <Notice title={tr("انتهت صلاحية الرابط", "The link has expired")} body={tr("ارجع إلى التطبيق واضغط «تفعيل إشعارات الهاتف» من جديد.", "Go back to the app and tap “Turn on phone alerts” again.")}>{back}</Notice>
        : (
          <Notice title={tr("إشعارات الدعم على هذا الهاتف", "Support alerts on this phone")} body={state === "failed" ? tr("لم يكتمل التفعيل. تحقق من الإنترنت ثم أعد المحاولة.", "It did not finish. Check the connection and try again.") : tr("اضغط الزر ثم اختر «سماح». بعدها تصلك رسالة كل مستخدم يكتب للدعم، كإشعارات واتساب.", "Tap the button and choose Allow. Every message users send to support will then reach you.")}>
            <button type="button" className="btn btn-primary w-full !min-h-12" disabled={state === "busy"} onClick={() => void enable()}><BellRing className="h-5 w-5" />{state === "busy" ? "…" : tr("تفعيل الإشعارات", "Turn on alerts")}</button>
          </Notice>
        )}
    </PublicShell>
  );
}
