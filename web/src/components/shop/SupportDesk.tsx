"use client";
// «الدعم الفني»: a user writes to the platform owner and reads the answers here; the owner sees every
// conversation, answers, and turns on the alerts of his phone. The AI assistant stays one tab away.
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, BellRing, Send } from "lucide-react";
import { isNative, openExternal } from "@/lib/native-share";
import { SocialLinks } from "@/components/public/SocialLinks";
import { arabicDate, clock } from "@/lib/share";
import type { ShopContext } from "@/lib/shop";
import { siteUrl } from "@/lib/site";
import { supabase } from "@/lib/supabase";
import { loadInbox, loadThread, MAX_SUPPORT, sendSupport, SUPPORT_EVENT, type SupportMessage, type SupportThread } from "@/lib/support";
import { useTr } from "@/components/premium/i18n";
import { HelpVideoList, HelpVideoSheet, type HelpVideo } from "./HelpVideos";
import { SupportChat } from "./SupportChat";
import type { Notify } from "./ShopScreens";

const POLL_MS = 8000;
const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : `${d.toDateString() === new Date().toDateString() ? "" : `${arabicDate(d)} `}${clock(d)}`; };

/** Runs now, then every few seconds while the screen is in front. */
function usePoll(run: () => Promise<void>) {
  useEffect(() => {
    void run();
    const go = () => { if (document.visibilityState === "visible") void run(); };
    const t = window.setInterval(go, POLL_MS);
    document.addEventListener("visibilitychange", go);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", go); };
  }, [run]);
}

export function SupportDesk({ ctx, notify }: { ctx: ShopContext; notify: Notify }) {
  const tr = useTr();
  const owner = ctx.isPlatformOwner;
  const [view, setView] = useState<"human" | "ai">("human");
  const [video, setVideo] = useState<HelpVideo | null>(null);
  return (
    <div className="mx-auto max-w-3xl">
      <div className="p-seg mb-3 !flex w-full" role="tablist" aria-label={tr("الدعم", "Support")}>
        <button type="button" role="tab" aria-selected={view === "human"} className="flex-1 !min-h-11" onClick={() => setView("human")}>{owner ? tr("رسائل المستخدمين", "User messages") : tr("تواصل معنا", "Contact us")}</button>
        <button type="button" role="tab" aria-selected={view === "ai"} className="flex-1 !min-h-11" onClick={() => setView("ai")}>{tr("المساعد الذكي", "Assistant")}</button>
      </div>
      {view === "ai" ? <SupportChat ctx={ctx} /> : owner ? <Inbox ctx={ctx} notify={notify} /> : <><HelpVideoList onPick={setVideo} /><SocialLinks className="mb-3" /><Conversation ctx={ctx} threadId={null} /></>}
      {video && <HelpVideoSheet video={video} onClose={() => setVideo(null)} />}
    </div>
  );
}

function Inbox({ ctx, notify }: { ctx: ShopContext; notify: Notify }) {
  const tr = useTr();
  const [list, setList] = useState<SupportThread[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<SupportThread | null>(null);
  const load = useCallback(async () => {
    if (open) return;
    try { setList(await loadInbox(supabase)); setFailed(false); } catch { setFailed(true); }
  }, [open]);
  usePoll(load);

  if (open) return (
    <div>
      <button type="button" className="btn btn-soft mb-2 !min-h-11" onClick={() => setOpen(null)}><ArrowRight className="h-4 w-4 ltr:rotate-180" />{tr("كل الرسائل", "All messages")}</button>
      <div className="mb-2 px-1"><b className="block truncate text-[16px]">{open.shop}</b><span className="block truncate text-[12.5px] text-[var(--p-muted)]" dir="ltr">{open.email}</span></div>
      <Conversation ctx={ctx} threadId={open.id} />
    </div>
  );
  return (
    <div className="space-y-3">
      <PhoneAlerts notify={notify} />
      {failed && !list ? <p className="p-card p-4 text-center text-[14px] text-[var(--p-muted)]" role="status">{tr("تعذر تحميل الرسائل. ستُعاد المحاولة تلقائياً.", "Could not load the messages. Trying again automatically.")}</p>
        : !list ? <p className="p-4 text-center text-[var(--p-muted)]" role="status">…</p>
        : !list.length ? <p className="p-card p-6 text-center text-[14px] text-[var(--p-muted)]">{tr("لا رسائل بعد. تظهر هنا رسالة كل مستخدم يكتب للدعم.", "No messages yet. Every user's message to support shows here.")}</p>
        : (
          <ul className="p-card divide-y divide-[var(--p-line)] overflow-hidden">
            {list.map((t) => (
              <li key={t.id}>
                <button type="button" className="flex w-full items-center gap-3 px-4 py-3 text-start" onClick={() => setOpen(t)}>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-[15px] ${t.unread ? "font-extrabold" : "font-semibold"}`}>{t.shop}</span>
                    <span className="block truncate text-[13px] text-[var(--p-muted)]">{t.fromSupport ? tr("أنت: ", "You: ") : ""}{t.text}</span>
                  </span>
                  <span className="shrink-0 text-end text-[12px] text-[var(--p-muted)]"><span className="num block" dir="ltr">{when(t.lastAt)}</span>
                    {t.unread > 0 && <span className="num mt-1 inline-grid h-5 min-w-5 place-items-center rounded-full bg-[var(--p-royal)] px-1.5 text-[11px] font-bold text-white">{t.unread}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

function PhoneAlerts({ notify }: { notify: Notify }) {
  const tr = useTr();
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const read = useCallback(async () => {
    const { data, error } = await supabase.rpc("support_alert_state", { p_off: false });
    if (!error) setCount(Number(data ?? 0));
  }, []);
  usePoll(read);
  async function on() {
    setBusy(true);
    // The tab is opened by the tap itself: a browser blocks one opened after a wait.
    const tab = isNative() ? null : window.open("", "_blank");
    const { data, error } = await supabase.rpc("support_alert_code");
    if (error || !data) { tab?.close(); notify("err", error?.message ?? tr("تعذر التفعيل", "Could not turn on")); }
    else {
      const url = siteUrl(`/alerts/#${String(data)}`, isNative(), window.location.origin);
      if (tab) { tab.opener = null; tab.location.href = url; } else openExternal(url);
    }
    setBusy(false);
  }
  async function off() {
    setBusy(true);
    const { error } = await supabase.rpc("support_alert_state", { p_off: true });
    if (error) notify("err", error.message); else setCount(0);
    setBusy(false);
  }
  if (count === null) return null;
  return count > 0 ? (
    <div className="flex items-center gap-2 rounded-2xl bg-[var(--p-green-soft)] px-4 py-2 text-[13.5px]">
      <BellRing className="h-4 w-4 shrink-0 text-[var(--p-green)]" /><span className="min-w-0 flex-1 font-semibold">{tr("إشعارات الهاتف مفعّلة", "Phone alerts are on")}{count > 1 && <span className="num mx-1.5" dir="ltr">({count})</span>}</span>
      <button type="button" className="min-h-11 px-1 font-semibold text-[var(--p-royal)]" disabled={busy} onClick={() => void on()}>{tr("هاتف آخر", "Another phone")}</button>
      <button type="button" className="min-h-11 px-1 font-semibold text-[var(--p-red)]" disabled={busy} onClick={() => void off()}>{tr("إيقاف", "Turn off")}</button>
    </div>
  ) : (
    <div className="p-card p-4">
      <p className="text-[15px] font-bold">{tr("استلم الرسائل والمحلات الجديدة كإشعار", "Get messages and new shops as phone alerts")}</p>
      <p className="mt-1 text-[13px] leading-6 text-[var(--p-muted)]">{tr("يفتح متصفح الهاتف مرة واحدة لتضغط «سماح». بعدها يصلك كل ذلك حتى والتطبيق مغلق.", "Your phone's browser opens once for you to tap Allow. They then reach you even when the app is closed.")}</p>
      <button type="button" className="btn btn-primary mt-3 w-full" disabled={busy} onClick={() => void on()}><BellRing className="h-5 w-5" />{tr("تفعيل إشعارات الهاتف", "Turn on phone alerts")}</button>
    </div>
  );
}

/** One conversation. threadId null: the user's own; otherwise the platform owner answers in it. */
function Conversation({ ctx, threadId }: { ctx: ShopContext; threadId: string | null }) {
  const tr = useTr();
  const [msgs, setMsgs] = useState<SupportMessage[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  // Kept while the same text is retried, so a lost reply never makes a second message.
  const key = useRef<{ text: string; id: string } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const support = threadId !== null;

  const load = useCallback(async () => {
    try {
      const m = await loadThread(supabase, ctx.orgId, threadId);
      setMsgs((cur) => (cur && cur.length === m.length && cur.at(-1)?.id === m.at(-1)?.id ? cur : m));
      window.dispatchEvent(new Event(SUPPORT_EVENT));
    } catch { /* the last messages stay; the next round tries again */ }
  }, [ctx.orgId, threadId]);
  usePoll(load);
  const last = msgs?.at(-1)?.id;
  useEffect(() => { if (last) end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [last]);

  async function send() {
    const body = text.trim();
    if (!body || busy) return;
    if (key.current?.text !== body) key.current = { text: body, id: crypto.randomUUID() };
    setBusy(true); setProblem("");
    try {
      const n = process.env.NEXT_PUBLIC_APP_BUILD;
      await sendSupport(supabase, ctx.orgId, threadId, body, key.current.id, n ? `1.0.${n}` : isNative() ? "app" : `web ${(process.env.NEXT_PUBLIC_APP_COMMIT ?? "").slice(0, 7)}`.trim());
      key.current = null; setText("");
      await load();
    } catch (e) {
      const m = e instanceof Error ? e.message : "";
      setProblem(/too many support/i.test(m) ? tr("أرسلت رسائل كثيرة. انتظر عشر دقائق ثم أكمل.", "Too many messages. Wait ten minutes.")
        : tr("لم تُرسل الرسالة، وبقي نصها هنا. تحقق من الإنترنت ثم اضغط إرسال.", "Not sent; your text is still here. Check the connection and send again."));
    }
    setBusy(false);
  }

  return (
    <div>
      <div className="space-y-2 pb-3" aria-live="polite">
        {!support && <p className="rounded-2xl bg-[var(--p-royal-soft)] px-4 py-3 text-[13.5px] leading-6">{tr("اكتب طلبك أو الخطأ الذي ظهر لك، ويصل مباشرة إلى فريق سما. تجد الرد هنا وفي الإشعارات.", "Write your request or the error you saw; it goes straight to the Sama team. The answer shows here and in your notifications.")}</p>}
        {msgs?.map((m) => {
          const mine = m.fromSupport === support;
          return (
            <div key={m.id} className={`flex ${mine ? "justify-start" : "justify-end"}`}>
              <div className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-[14.5px] leading-6 ${mine ? "bg-[var(--p-royal)] text-white" : "border border-[var(--p-line)] bg-[var(--p-surface)]"}`}>
                {!mine && !support && <b className="block text-[12px] text-[var(--p-royal)]">{tr("فريق سما", "Sama team")}</b>}
                <span className="whitespace-pre-wrap break-words">{m.body}</span>
                <span className={`num mt-0.5 block text-[11px] ${mine ? "text-white/80" : "text-[var(--p-muted)]"}`} dir="ltr">{when(m.at)}{m.build && !m.fromSupport ? ` · ${m.build}` : ""}</span>
              </div>
            </div>
          );
        })}
        <div ref={end} className="scroll-mb-48" />
      </div>
      {problem && <p className="mb-2 rounded-xl bg-[var(--p-red-soft)] p-2.5 text-[13px] text-[var(--p-red)]" role="alert">{problem}</p>}
      <div className="sticky bottom-[calc(96px+env(safe-area-inset-bottom))] flex items-end gap-2 rounded-2xl border border-[var(--p-line)] bg-[var(--p-surface)] p-2 shadow-lg lg:bottom-4">
        <textarea rows={1} value={text} maxLength={MAX_SUPPORT} onChange={(e) => setText(e.target.value)} aria-label={support ? tr("ردك", "Your answer") : tr("رسالتك للدعم", "Your message to support")}
          placeholder={support ? tr("اكتب ردك…", "Write your answer…") : tr("اكتب رسالتك…", "Write your message…")} className="field-sizing-content max-h-40 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2 py-2.5 text-[15px] outline-none" />
        <button type="button" onClick={() => void send()} disabled={busy || !text.trim()} aria-label={tr("إرسال", "Send")} className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[var(--p-royal)] text-white disabled:opacity-40"><Send className="h-5 w-5 rtl:-scale-x-100" /></button>
      </div>
    </div>
  );
}
