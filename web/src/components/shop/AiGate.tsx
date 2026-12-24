"use client";
// Recordings go to the listener (Cloudflare) only after the shop owner agreed (0076).
import { useEffect, useState, type ReactNode } from "react";
import { getAiConsent, isConsentError, setAiConsent } from "@/lib/aiBrain";
import type { ShopContext } from "@/lib/shop";
import { useTr } from "@/components/premium/i18n";

export function useAiGate(ctx: ShopContext, what: string) {
  const tr = useTr();
  const [consent, setConsent] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { let live = true; void getAiConsent(ctx.orgId).then((c) => { if (live) setConsent(c); }); return () => { live = false; }; }, [ctx.orgId]);
  async function agree() {
    setBusy(true); setError("");
    try { await setAiConsent(ctx.orgId, true); setConsent(true); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  }
  /** The words for a failed reading; a missing permission brings the question back. */
  const explain = (e: unknown): string => {
    const m = e instanceof Error ? e.message : String(e);
    if (isConsentError(e)) { setConsent(false); return tr("يلزم أن يوافق صاحب المحل أولاً.", "The shop owner has to agree first."); }
    if (/busy/i.test(m)) return tr("الخدمة مزدحمة الآن. لم يُسجَّل شيء، أعد المحاولة بعد دقيقة.", "The service is busy now. Nothing was recorded; try again in a minute.");
    if (/today is used up/i.test(m)) return tr("انتهت حصة الكتابة بالصوت لهذا اليوم، وتتجدد الساعة 3 صباحاً. اكتب بيدك الآن.", "Today's voice allowance is used up; it starts again at 3 a.m. Enter it by hand for now.");
    if (/quota exceeded/i.test(m)) return tr("انتهت حصة الذكاء الاصطناعي لهذا الشهر. اكتب يدوياً، أو كبّر باقتك.", "This month's AI allowance is used up. Enter it by hand, or upgrade the plan.");
    if (/invalid org_id or mode/i.test(m)) return tr("هذه الميزة لم تصل إلى الخادم بعد. جرّبها لاحقاً.", "This feature has not reached the server yet. Try later.");
    if (/failed to send|fetch|network|timeout|too long; try/i.test(m)) return tr("انقطع الاتصال أو تأخر الرد. لم يُسجَّل شيء، أعد المحاولة.", "The connection dropped or was slow. Nothing was recorded; try again.");
    return tr("تعذرت القراءة الآن. لم يُسجَّل شيء، أعد المحاولة بعد قليل.", "It could not be read now. Nothing was recorded; try again shortly.");
  };
  const gate: ReactNode = consent === false ? (
    <section className="tile p-4 text-[14px] leading-6">
      <p className="font-bold">{tr("يلزم إذن صاحب المحل", "The shop owner's permission is needed")}</p>
      <p className="mt-1 text-[var(--muted)]">{what} {tr("إذنك يشغّل أيضاً المساعد في «الدعم»، وهو يعمل بخدمة Google Gemini ويقرأ أصناف محلك وحساباته ليجيبك. تستطيع إيقافه من هناك.", "Your permission also turns on the assistant in Support, which uses Google Gemini and reads your items and accounts to answer you. You can turn it off there.")}</p>
      {ctx.role === "owner" ? <button type="button" className="btn btn-primary mt-3 w-full" disabled={busy} onClick={() => void agree()}>{busy ? "…" : tr("أوافق", "I agree")}</button>
        : <p className="mt-2 font-semibold">{tr("اطلب من صاحب المحل أن يفتح هذه الشاشة ويوافق.", "Ask the shop owner to open this screen and agree.")}</p>}
      {error && <p className="mt-2 text-[var(--pome)]" role="alert">{error}</p>}
    </section>
  ) : null;
  return { gate, blocked: consent === false, explain };
}
