"use client";
// «إصلاح التطبيق»: يفحص كل جزء بالترتيب، يصلح ما يمكن على الجهاز، ويعرض الباقي مع مكانه في الكود.
import { useState } from "react";
import { AlertTriangle, CheckCircle2, Info, Wrench } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { doctorReport, errorText, repairStorage, runChecks, summary, topFrame, type Check, type CheckResult } from "@/lib/app-doctor";
import { recentErrors } from "@/lib/error-report";
import { loadContext, reconcilePendingTrades, syncOutbox, type ShopContext } from "@/lib/shop";
import { outboxKey, outboxSummary, readOutbox } from "@/lib/outbox";
import { checkForUpdate } from "@/lib/app-update";
import { isNative, openExternal, shareText } from "@/lib/native-share";
import { useTr } from "@/components/premium/i18n";
import { Sheet, type Notify } from "./ShopScreens";

const BUILD = process.env.NEXT_PUBLIC_APP_BUILD || null;

function buildChecks(ctx: ShopContext): Check[] {
  const online = () => typeof navigator === "undefined" || navigator.onLine !== false;
  return [
    {
      id: "storage", title: ["النسخ المحفوظة على الجهاز", "Saved copies on this device"], where: "lib/fast-start.ts · lib/outbox.ts (cache) · lib/fx.ts",
      run: async () => {
        let kv: Storage;
        try { kv = window.localStorage; } catch { return { status: "warn", detail: ["التخزين على الجهاز ممنوع (تصفح خاص؟)", "Device storage is blocked (private mode?)"] }; }
        const r = repairStorage(kv);
        return r.removed.length
          ? { status: "fixed", detail: [`حُذفت ${r.removed.length} نسخة تالفة وستُجلب من جديد`, `Removed ${r.removed.length} damaged copies; they will be fetched again`], error: r.removed.join(", ") }
          : { status: "ok", detail: [`${r.checked} نسخة سليمة`, `${r.checked} copies are fine`] };
      },
    },
    {
      id: "network", title: ["الاتصال بالخادم", "Connection to the server"], where: "lib/supabase.ts",
      run: async () => {
        if (!online()) return { status: "fail", detail: ["لا يوجد إنترنت على الجهاز. البيع يُحفظ على الجهاز حتى يعود.", "No internet on this device. Sales are kept on the phone until it returns."] };
        const t0 = Date.now();
        const { error } = await supabase.from("currencies").select("code").limit(1);
        if (error) return { status: "fail", detail: ["الخادم لا يرد", "The server does not answer"], error: errorText(error) };
        const ms = Date.now() - t0;
        return ms > 4000
          ? { status: "warn", detail: [`الاتصال بطيء (${ms} ms)`, `Slow connection (${ms} ms)`] }
          : { status: "ok", detail: [`${ms} ms`, `${ms} ms`] };
      },
    },
    {
      id: "session", title: ["تسجيل الدخول", "Sign-in"], where: "lib/auth-session-gate.ts · supabase.auth",
      run: async () => {
        const { data } = await supabase.auth.getSession();
        const s = data.session;
        if (!s) return { status: "fail", detail: ["الجلسة غير موجودة: سجّل الخروج ثم ادخل من جديد", "No session: sign out and sign in again"] };
        if (s.expires_at && s.expires_at * 1000 < Date.now() + 60_000) {
          if (!online()) return { status: "warn", detail: ["الجلسة ستنتهي، وستتجدد عند عودة الإنترنت", "The session is expiring; it renews when online"] };
          const { error } = await supabase.auth.refreshSession();
          if (error) return { status: "fail", detail: ["تعذر تجديد الجلسة: سجّل الدخول من جديد", "Could not renew the session: sign in again"], error: errorText(error) };
          return { status: "fixed", detail: ["جُدّدت الجلسة", "The session was renewed"] };
        }
        return { status: "ok", detail: ["الجلسة سليمة", "The session is valid"] };
      },
    },
    {
      id: "shop", title: ["بيانات المحل والصلاحيات", "Shop data and permissions"], where: "lib/shop.ts · loadContext",
      run: async () => {
        if (!online()) return { status: "warn", detail: ["يُفحص عند عودة الإنترنت", "Checked when online"] };
        const fresh = await loadContext(supabase, ctx.orgId);
        if (!fresh) return { status: "fail", detail: ["لم يُعثر على المحل لهذا الحساب", "No shop found for this account"] };
        if (fresh.orgId !== ctx.orgId) return { status: "warn", detail: ["فُتح محل آخر لهذا الحساب", "Another shop opened for this account"] };
        return { status: "ok", detail: [`${fresh.orgName} · ${fresh.role}`, `${fresh.orgName} · ${fresh.role}`] };
      },
    },
    {
      id: "outbox", title: ["العمليات المحفوظة دون إنترنت", "Operations kept offline"], where: "lib/outbox.ts · syncOutbox",
      run: async () => {
        const box = outboxKey(ctx.orgId, ctx.userId);
        const before = outboxSummary(readOutbox(box));
        if (!before.pending && !before.failed) return { status: "ok", detail: ["لا عمليات معلّقة", "No pending operations"] };
        if (!online()) return { status: "warn", detail: [`${before.pending} عملية تنتظر الإنترنت`, `${before.pending} operations wait for the internet`] };
        const r = await syncOutbox(supabase, ctx);
        const failed = readOutbox(box).filter((s) => s.status === "failed");
        if (failed.length) {
          return { status: "fail", detail: [`${failed.length} عملية رفضها الخادم وتحتاج مراجعة من شريط العمليات المعلّقة`, `${failed.length} operations were refused and need review in the pending bar`], error: failed.map((s) => s.error ?? "?").join(" | ").slice(0, 400) };
        }
        return r.sent ? { status: "fixed", detail: [`أُرسلت ${r.sent} عملية`, `Sent ${r.sent} operations`] } : { status: "ok", detail: ["لا عمليات معلّقة", "No pending operations"] };
      },
    },
    {
      id: "pending", title: ["عمليات انقطع ردها", "Operations whose reply was lost"], where: "lib/shop.ts · reconcilePendingTrades",
      run: async () => {
        if (!online()) return { status: "warn", detail: ["يُفحص عند عودة الإنترنت", "Checked when online"] };
        const done = await reconcilePendingTrades(supabase, ctx);
        return done.length
          ? { status: "fixed", detail: [`تأكدت ${done.length} عملية سُجلت ولن تتكرر`, `Confirmed ${done.length} recorded operations; they won't repeat`] }
          : { status: "ok", detail: ["لا شيء معلّق", "Nothing pending"] };
      },
    },
    {
      id: "fx", title: ["سعر الصرف", "Exchange rate"], where: "components/premium/fx.tsx · get_exchange_rates",
      run: async () => {
        if (!online()) return { status: "ok", detail: ["يُستخدم السعر المحفوظ على الجهاز", "Using the rate saved on this device"] };
        const { error } = await supabase.rpc("get_exchange_rates", { p_org: ctx.orgId, p_base: "USD", p_date: null });
        return error
          ? { status: "fail", detail: ["تعذر جلب سعر الصرف من الخادم", "Could not fetch the exchange rate"], error: errorText(error) }
          : { status: "ok", detail: ["متزامن", "In sync"] };
      },
    },
    {
      id: "update", title: ["نسخة التطبيق", "App version"], where: "lib/app-update.ts",
      run: async () => {
        if (!isNative()) return { status: "ok", detail: [`الموقع يتحدّث تلقائياً${BUILD ? ` · ${BUILD}` : ""}`, `The website updates itself${BUILD ? ` · ${BUILD}` : ""}`] };
        const u = await checkForUpdate();
        return u
          ? { status: "warn", detail: ["توجد نسخة أحدث: نزّلها من الزر أدناه", "A newer version exists: download it below"] }
          : { status: "ok", detail: [`آخر نسخة${BUILD ? ` · ${BUILD}` : ""}`, `Latest${BUILD ? ` · ${BUILD}` : ""}`] };
      },
    },
    {
      id: "errors", title: ["أعطال ظهرت في هذه الجلسة", "Errors seen in this session"], where: "lib/error-report.ts",
      run: async () => {
        const list = recentErrors();
        if (!list.length) return { status: "ok", detail: ["لا أعطال", "No errors"] };
        const last = list[list.length - 1];
        const at = topFrame(last.stack);
        return {
          status: "fail",
          detail: [`${list.length} عطل في الكود، أُرسل تقريرها تلقائياً`, `${list.length} code errors, reported automatically`],
          error: `${last.message}${at ? ` @ ${at}` : ""} (screen ${last.path})`,
        };
      },
    },
  ];
}

export function DoctorSheet({ ctx, notify, onClose, onRepaired }: { ctx: ShopContext; notify: Notify; onClose: () => void; onRepaired: () => void }) {
  const tr = useTr();
  const [results, setResults] = useState<CheckResult[]>([]);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(false);
  const [sent, setSent] = useState(false);
  const checks = buildChecks(ctx);

  const report = () => doctorReport(results, { build: BUILD, device: typeof navigator === "undefined" ? "" : navigator.userAgent, at: new Date().toISOString() });

  async function start() {
    setRunning(true); setDone(false); setSent(false); setResults([]);
    const res = await runChecks(checks, (r) => setResults((cur) => [...cur, r]));
    const s = summary(res);
    setRunning(false); setDone(true);
    if (s.fixed) onRepaired();
    if (s.fail) {
      notify("err", tr(`وُجد ${s.fail} عطل لم يُصلح تلقائياً: التفاصيل في شاشة الإصلاح`, `${s.fail} problems could not be fixed: details on the repair screen`));
      // The unfixed problems go to the error log, so the developer sees them without a screenshot.
      const text = doctorReport(res, { build: BUILD, device: navigator.userAgent, at: new Date().toISOString() });
      const first = res.find((r) => r.status === "fail")!;
      try {
        const { error } = await supabase.rpc("log_client_error", {
          p_message: `[doctor] ${first.id} @ ${first.where}: ${first.error ?? first.detail[1]}`.slice(0, 500),
          p_stack: text.slice(0, 2000), p_path: "/doctor", p_build: BUILD, p_org: ctx.orgId,
        });
        setSent(!error);
      } catch { setSent(false); }
    } else notify("ok", s.fixed ? tr(`تم إصلاح ${s.fixed} مشكلة، والتطبيق سليم الآن`, `Fixed ${s.fixed} problems; the app is healthy now`) : tr("التطبيق سليم، لا أعطال", "The app is healthy; no problems"));
  }

  async function copy() {
    const text = report();
    try { await navigator.clipboard.writeText(text); notify("ok", tr("نُسخ التقرير: الصقه في المحادثة مع المطوّر", "Report copied: paste it to the developer")); }
    catch { await shareText(tr("تقرير إصلاح سما", "Sama repair report"), text); }
  }

  const icon = (s: CheckResult["status"]) => s === "ok" ? <CheckCircle2 className="h-5 w-5 text-[var(--p-green,#18B879)]" />
    : s === "fixed" ? <Wrench className="h-5 w-5 text-[var(--p-royal,#1D4ED8)]" />
      : s === "warn" ? <Info className="h-5 w-5 text-[#9a6b0b]" /> : <AlertTriangle className="h-5 w-5 text-[var(--pome,#E5484D)]" />;
  const label = (s: CheckResult["status"]) => s === "ok" ? tr("سليم", "OK") : s === "fixed" ? tr("أُصلح", "Fixed") : s === "warn" ? tr("تنبيه", "Note") : tr("عطل", "Problem");
  const s = summary(results);

  return (
    <Sheet title={tr("إصلاح التطبيق", "Repair the app")} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm leading-6 text-[var(--p-muted)]">
          {tr("يفحص كل جزء من التطبيق، ويصلح ما يمكن إصلاحه على هذا الجهاز تلقائياً. ما لا يمكن إصلاحه يظهر هنا مع مكانه في الكود، ويُرسل تقرير للمطوّر. لا يُحذف أي بيع أو بيانات.",
            "Checks every part of the app and fixes what can be fixed on this device. Anything else shows here with its place in the code, and a report goes to the developer. No sale or data is deleted.")}
        </p>
        <button type="button" onClick={() => void start()} disabled={running} className="btn btn-primary w-full !min-h-12 text-base">
          {running ? tr(`جارِ الفحص… ${results.length}/${checks.length}`, `Checking… ${results.length}/${checks.length}`) : done ? tr("افحص مرة أخرى", "Check again") : tr("ابدأ الفحص والإصلاح", "Start check & repair")}
        </button>
        {done && (
          <div className={`rounded-xl px-3 py-2 text-sm font-semibold ${s.fail ? "bg-[var(--warn-soft,#FFF4E5)]" : "bg-[var(--p-green-soft,#E3F7EF)]"}`}>
            {tr(`سليم ${s.ok} · أُصلح ${s.fixed} · تنبيه ${s.warn} · عطل ${s.fail}`, `OK ${s.ok} · fixed ${s.fixed} · notes ${s.warn} · problems ${s.fail}`)}
          </div>
        )}
        <ul className="space-y-2">
          {results.map((r) => (
            <li key={r.id} className="tile p-3">
              <div className="flex items-center gap-2">
                {icon(r.status)}
                <span className="min-w-0 flex-1 truncate font-semibold">{tr(...r.title)}</span>
                <span className="shrink-0 text-xs font-bold">{label(r.status)}</span>
              </div>
              <p className="mt-1 text-[13px] leading-5">{tr(...r.detail)}</p>
              {r.status !== "ok" && (
                <p className="mt-1 text-[11px] text-[var(--p-muted)]" dir="ltr">{r.where}</p>
              )}
              {r.error && r.status !== "fixed" && (
                <pre className="mt-1 whitespace-pre-wrap break-all rounded-lg bg-[var(--p-surface)] p-2 text-[11px] leading-4 text-[var(--pome,#E5484D)]" dir="ltr">{r.error}</pre>
              )}
            </li>
          ))}
        </ul>
        {done && s.fail > 0 && (
          <div className="space-y-2">
            <p className="text-[13px] leading-6">
              {sent ? tr("أُرسل التقرير إلى سجل الأخطاء. اكتب للمطوّر «افحص تقارير الإصلاح» ليقرأه ويصلح الكود.", "The report was sent to the error log. Ask the developer to check the repair reports.")
                : tr("تعذر إرسال التقرير (لا إنترنت؟). انسخه وأرسله للمطوّر.", "The report could not be sent (offline?). Copy it and send it to the developer.")}
            </p>
            <button type="button" onClick={() => void copy()} className="btn btn-soft w-full">{tr("نسخ التقرير", "Copy the report")}</button>
          </div>
        )}
        {done && results.some((r) => r.id === "update" && r.status === "warn") && (
          <button type="button" className="btn btn-soft w-full" onClick={() => openExternal("https://github.com/thmankhlyf954-alt/jj/releases/latest/download/sama.apk")}>{tr("تنزيل آخر نسخة", "Download the latest version")}</button>
        )}
        {done && (
          <button type="button" className="btn btn-soft w-full" onClick={() => window.location.reload()}>{tr("إعادة تشغيل التطبيق", "Restart the app")}</button>
        )}
      </div>
    </Sheet>
  );
}
