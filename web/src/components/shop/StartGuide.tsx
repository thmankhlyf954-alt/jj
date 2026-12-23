"use client";
// «ابدأ من هنا»: three steps on the home screen of a new shop, each with its short video. It goes
// away by itself when the three are done, or when the owner closes it.
import { useEffect, useState } from "react";
import { Check, ChevronLeft, CirclePlay, X } from "lucide-react";
import { useTr } from "@/components/premium/i18n";
import { allDone, guideKey, loadStartDone, nextStep, START_STEPS, type StartDone, type StartStep } from "@/lib/start-guide";
import { supabase } from "@/lib/supabase";
import { HELP_VIDEOS, HelpVideoSheet, type HelpVideo } from "./HelpVideos";

const closedBefore = (orgId: string) => { try { return localStorage.getItem(guideKey(orgId)) !== null; } catch { return false; } };
const remember = (orgId: string) => { try { localStorage.setItem(guideKey(orgId), "done"); } catch { /* asked again next time */ } };

export function StartGuide({ orgId, reloadKey, go }: { orgId: string; reloadKey: number; go: (step: StartStep) => void }) {
  const tr = useTr();
  const [done, setDone] = useState<StartDone | null>(null);
  const [video, setVideo] = useState<HelpVideo | null>(null);
  useEffect(() => {
    let live = true;
    if (closedBefore(orgId)) return;
    loadStartDone(supabase, orgId).then((d) => {
      if (!live) return;
      if (allDone(d)) remember(orgId);
      setDone(d);
    }).catch(() => { /* not known: no guide */ });
    return () => { live = false; };
  }, [orgId, reloadKey]);

  if (!done || allDone(done)) return null;
  const now = nextStep(done);
  const count = START_STEPS.filter((s) => done[s]).length;
  const text: Record<StartStep, [string, string]> = {
    item: [tr("أضف أول صنف", "Add your first item"), tr("الاسم والسعر والكمية", "Name, price and quantity")],
    sale: [tr("سجّل أول بيع", "Record your first sale"), tr("اختر الصنف واضغط «بيع»", "Pick the item and tap “Sell”")],
    debt: [tr("سجّل ديناً", "Record a debt"), tr("وأرسل للزبون رابط حسابه", "Then send the customer their link")],
  };
  const open = (s: StartStep) => { setVideo(null); go(s); };
  return (<>
    <section className="p-card p-rise p-3" aria-label={tr("ابدأ من هنا", "Start here")}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-[16px] font-extrabold">{tr("ابدأ من هنا", "Start here")}
          <span className="num mx-2 text-[13px] font-semibold text-[var(--p-muted)]" dir="ltr">{count}/{START_STEPS.length}</span></h2>
        <button type="button" className="grid h-11 w-11 place-items-center rounded-full text-[var(--p-muted)]" aria-label={tr("إخفاء الدليل", "Hide the guide")}
          onClick={() => { remember(orgId); setDone(null); }}><X className="h-5 w-5" /></button>
      </div>
      <ol className="space-y-1.5">
        {START_STEPS.map((s, i) => {
          const v = HELP_VIDEOS.find((x) => x.id === s)!;
          return (
            <li key={s} className={`flex items-center gap-2 rounded-2xl border p-2 ${s === now ? "border-[var(--p-royal)] bg-[var(--p-royal-soft)]" : "border-[var(--p-line)]"}`}>
              <button type="button" onClick={() => open(s)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-start">
                <span className={`num grid h-9 w-9 shrink-0 place-items-center rounded-full text-[15px] font-extrabold ${done[s] ? "bg-[#0F8A4B] text-white" : s === now ? "bg-[var(--p-royal)] text-white" : "border border-[var(--p-line)] text-[var(--p-muted)]"}`}>
                  {done[s] ? <Check className="h-5 w-5" aria-label={tr("تم", "Done")} /> : i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-[15px] font-bold leading-snug ${done[s] ? "text-[var(--p-muted)]" : ""}`}>{text[s][0]}</span>
                  <span className="block text-[12.5px] leading-snug text-[var(--p-muted)]">{text[s][1]}</span>
                </span>
                {s === now && <ChevronLeft className="h-5 w-5 shrink-0 text-[var(--p-royal)] ltr:rotate-180" aria-hidden />}
              </button>
              <button type="button" onClick={() => setVideo(v)} aria-label={tr(`شاهد الفيديو: ${v.ar}`, `Watch: ${v.en}`)}
                className="flex min-h-11 shrink-0 items-center gap-1 rounded-xl px-2 text-[13px] font-bold text-[var(--p-royal)]"><CirclePlay className="h-6 w-6" aria-hidden />{tr("شاهد", "Watch")}</button>
            </li>
          );
        })}
      </ol>
    </section>
    {/* Outside the card: its rising animation would hold the window inside it. */}
    {video && <HelpVideoSheet video={video} onClose={() => setVideo(null)} action={{ label: tr("جرّب الآن", "Try it now"), run: () => open(video.id) }} />}
  </>);
}
