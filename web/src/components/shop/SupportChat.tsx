"use client";
// «الدعم»: a chat where the shop asks how the app works or about its own figures (balances,
// statements, sales). Writing, voice (speech to text) and the camera (a picture of an invoice
// or a screen). Answers come from sama-ai-brain with the shop's own data, read with the user's
// own permissions (RLS); nothing is recorded or changed from here.
import { useEffect, useRef, useState } from "react";
import { Camera, Mic, MicOff, Send } from "lucide-react";
import { getAiConsent, invokeAiCfo, invokeAiOcr, isConsentError, setAiConsent } from "@/lib/aiBrain";
import type { ShopContext } from "@/lib/shop";
import { useTr } from "@/components/premium/i18n";
import { Icon3D } from "@/components/premium/Icon3D";

type Msg = { from: "me" | "bot"; text: string; image?: string };

const MAX_QUESTION = 1200;

/** Short guide sent with every question so the answer can explain the app, not only the figures. */
const GUIDE = [
  "أنت فريق دعم تطبيق «Sama Business» لمحاسبة المحلات. أجب بالعربية باختصار وبخطوات مرقّمة عند الشرح.",
  "أقسام التطبيق: المبيعات والفواتير (بيع، سجل الفواتير الداخلة والخارجة)، المخزون (قائمة واحدة: صنف جديد، استلام بضاعة بزر الشاحنة على كل صنف، وفاتورة مورد لعدة أصناف)،",
  "العملاء والديون (الديون والتذكير بواتساب، كشف الحساب كصورة)، المصروفات، سجل العمليات (مع زر إلغاء للمالك)، الصناديق، التقارير، الإعدادات (سعر صرف الدولار، إصلاح التطبيق، الموظفون، الاشتراك).",
  "كل العمليات بالليرة السورية الجديدة فقط؛ الدولار قيمة تُحسب من سعر الصرف وتظهر تحت المبلغ، ولا يُقبض ولا يُسجَّل.",
  "البيع دون إنترنت يُحفظ على الجهاز ويُرسل عند عودة الاتصال. عند السؤال عن أرقام المحل استخدم البيانات المرفقة فقط ولا تخترع أرقاماً.",
].join(" ");

type Rec = { lang: string; interimResults: boolean; continuous: boolean; start: () => void; stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null };

function speechRecognition(): (new () => Rec) | null {
  const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** A phone photo shrunk to at most 1600px as JPEG, so it stays well under the 4 MB limit. */
async function photoToJpeg(file: File): Promise<{ b64: string; url: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("تعذر فتح الصورة")); i.src = url; });
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL("image/jpeg", 0.85);
    return { b64: data.split(",")[1], url: data };
  } finally { URL.revokeObjectURL(url); }
}

export function SupportChat({ ctx }: { ctx: ShopContext }) {
  const tr = useTr();
  const [msgs, setMsgs] = useState<Msg[]>([{ from: "bot", text: tr("أهلاً! اسألني عن أي شيء في التطبيق، أو عن حساباتك: «كم دين أبو محمد؟»، «كيف أرسل كشف حساب؟». تستطيع الكتابة أو التحدث أو تصوير فاتورة.", "Hi! Ask me anything about the app or your accounts. Type, speak or take a photo of an invoice.") }]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceTip, setVoiceTip] = useState(false);
  const rec = useRef<Rec | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [msgs, busy]);
  useEffect(() => () => rec.current?.stop(), []);
  // Shop data goes to the AI provider (Google) only after the owner agrees (0076).
  const owner = ctx.role === "owner";
  const [consent, setConsent] = useState<boolean | null>(null);
  const [consentBusy, setConsentBusy] = useState(false);
  useEffect(() => { let live = true; void getAiConsent(ctx.orgId).then((c) => { if (live) setConsent(c); }); return () => { live = false; }; }, [ctx.orgId]);
  async function changeConsent(on: boolean) {
    setConsentBusy(true);
    try { await setAiConsent(ctx.orgId, on); setConsent(on); }
    catch (e) { push({ from: "bot", text: e instanceof Error ? e.message : String(e) }); }
    setConsentBusy(false);
  }

  const push = (m: Msg) => setMsgs((cur) => [...cur, m]);
  const failText = (e: unknown) => {
    const m = e instanceof Error ? e.message : String(e);
    if (isConsentError(e)) { setConsent(false); return tr("المساعد متوقف حتى يوافق صاحب المحل على إرسال بيانات المحل إليه.", "The assistant is off until the shop owner allows it to read shop data."); }
    if (/quota|429/i.test(m)) return tr("انتهى رصيد الأسئلة لهذا الشهر. تواصل معنا بواتساب من صفحة الاشتراك.", "This month's question allowance is used up.");
    if (/fetch|network|Failed/i.test(m)) return tr("لا يوجد اتصال بالإنترنت. الدعم يحتاج الإنترنت.", "No internet connection. Support needs the internet.");
    return tr("تعذر الحصول على رد الآن. حاول بعد قليل.", "Could not get an answer now. Try again shortly.");
  };

  async function ask() {
    const q = text.trim().slice(0, MAX_QUESTION);
    if (!q || busy || consent === false) return;
    setText(""); push({ from: "me", text: q }); setBusy(true);
    try {
      const r = await invokeAiCfo(ctx.orgId, `${GUIDE}\n\nسؤال المستخدم:\n${q}`);
      push({ from: "bot", text: (r.reply || "").trim() || tr("لم أفهم السؤال، جرّب صياغة أخرى.", "I did not understand; try rephrasing.") });
    } catch (e) { push({ from: "bot", text: failText(e) }); }
    setBusy(false);
  }

  async function photo(file: File | undefined) {
    if (!file || busy || consent === false) return;
    setBusy(true);
    try {
      const { b64, url } = await photoToJpeg(file);
      push({ from: "me", text: tr("صورة", "Photo"), image: url });
      const r = await invokeAiOcr(ctx.orgId, b64, "image/jpeg");
      const x = r.result;
      const kind = x.doc_kind === "sales" ? tr("فاتورة بيع", "Sales invoice") : x.doc_kind === "purchase" ? tr("فاتورة شراء", "Purchase invoice") : tr("مصروف", "Expense");
      const items = (x.items ?? []).slice(0, 15).map((i) => `• ${i.name}: ${i.qty} × ${i.unit_price}`).join("\n");
      push({ from: "bot", text: [`${kind}${x.party_name ? ` · ${x.party_name}` : ""}`, `${tr("المجموع", "Total")}: ${x.total_amount} ${x.currency}`, items, x.summary_ar].filter(Boolean).join("\n") });
    } catch (e) { push({ from: "bot", text: failText(e) }); }
    setBusy(false);
  }

  function voice() {
    if (listening) { rec.current?.stop(); return; }
    const R = speechRecognition();
    if (!R) { setVoiceTip(true); box.current?.focus(); return; }
    const r = new R();
    r.lang = "ar-SY"; r.interimResults = false; r.continuous = false;
    r.onresult = (e) => { const t = Array.from(e.results).map((x) => x[0]?.transcript ?? "").join(" ").trim(); if (t) setText((cur) => (cur ? `${cur} ${t}` : t)); };
    r.onend = () => setListening(false);
    r.onerror = () => { setListening(false); setVoiceTip(true); };
    rec.current = r; setListening(true);
    try { r.start(); } catch { setListening(false); setVoiceTip(true); }
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col">
      <section className="p-welcome p-rise mb-3">
        <div className="relative z-[1] flex items-center gap-3">
          <Icon3D name="support" size={48} />
          <div className="min-w-0">
            <h2 className="text-[18px] font-bold">{tr("الدعم", "Support")}</h2>
            <p className="text-[12.5px] leading-5 text-white/80">{tr("اكتب، أو تحدّث، أو صوّر فاتورة.", "Type, speak, or photograph an invoice.")}</p>
          </div>
        </div>
      </section>

      <div className="space-y-2 pb-3" aria-live="polite">
        {msgs.map((m, i) => (
          <div key={i} className={`flex ${m.from === "me" ? "justify-start" : "justify-end"}`}>
            <div className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2.5 text-[14.5px] leading-6 ${m.from === "me" ? "bg-[var(--p-royal)] text-white" : "border border-[var(--p-line)] bg-[var(--p-surface)]"}`}>
              {/* The user's own photo as a data: URL; next/image does not apply to it. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {m.image && <img src={m.image} alt="" className="mb-1.5 max-h-48 rounded-xl" />}
              {m.text}
            </div>
          </div>
        ))}
        {busy && <div className="flex justify-end"><div className="rounded-2xl border border-[var(--p-line)] bg-[var(--p-surface)] px-4 py-2.5 text-[var(--p-muted)]">…</div></div>}
        <div ref={end} />
      </div>

      {consent === false ? (
        <section className="mb-3 rounded-2xl border border-[var(--p-line)] bg-[var(--p-surface)] p-4 text-[13.5px] leading-6">
          <p className="font-bold">{tr("المساعد يحتاج موافقة صاحب المحل", "The assistant needs the owner's permission")}</p>
          <p className="mt-1 text-[var(--p-muted)]">{tr(
            "ليجيب عن أرقام محلك، يرسل المساعد إلى خدمة Google Gemini: أسماء الأصناف وأسعارها وتكلفتها، وديون الزبائن والموردين، وآخر الفواتير، وأرصدة الحسابات. وعند تصوير فاتورة أو صفحة من دفترك تُرسل الصورة، وعند «احكِ وهو يكتب» يُرسل صوتك. لا تُرسل أرقام الهواتف ولا كلمات المرور، ولا يحفظ التطبيق نص الأسئلة. لا يسجّل المساعد أي عملية بنفسه.",
            "To answer about your figures, the assistant sends Google Gemini your item names, prices and costs, customer and supplier balances, recent invoices and account balances; a photographed invoice or debt-book page is sent too, and your voice when you use “Say it, it writes”. Phone numbers and passwords are not sent, the app keeps no question text, and the assistant never records an operation itself.")}</p>
          {owner ? (
            <button type="button" className="btn btn-pome mt-3 w-full" disabled={consentBusy} onClick={() => void changeConsent(true)}>{consentBusy ? "…" : tr("أوافق، فعّل المساعد", "I agree, turn it on")}</button>
          ) : (
            <p className="mt-2 font-semibold">{tr("اطلب من صاحب المحل فتح «الدعم» والموافقة.", "Ask the shop owner to open Support and agree.")}</p>
          )}
        </section>
      ) : owner && consent === true ? (
        <button type="button" className="mb-2 self-start text-[12px] font-semibold text-[var(--p-muted)] underline" disabled={consentBusy} onClick={() => void changeConsent(false)}>
          {tr("إيقاف مشاركة بيانات المحل مع المساعد", "Stop sending shop data to the assistant")}
        </button>
      ) : null}

      {voiceTip && (
        <p className="mb-2 rounded-xl bg-[var(--p-gold-soft)] p-2.5 text-[12.5px] leading-5">
          {tr("التحدث المباشر غير متاح على هذا الجهاز. اضغط على ميكروفون لوحة المفاتيح وتحدّث، ثم أرسل.", "Voice input is not available here. Use the keyboard's microphone, then send.")}
        </p>
      )}
      <div className="sticky bottom-[calc(96px+env(safe-area-inset-bottom))] flex items-end gap-2 rounded-2xl border border-[var(--p-line)] bg-[var(--p-surface)] p-2 shadow-lg">
        <label className={`grid h-11 w-11 shrink-0 cursor-pointer place-items-center rounded-xl bg-[var(--p-surface-2)] ${busy ? "pointer-events-none opacity-50" : ""}`} aria-label={tr("تصوير فاتورة", "Photograph an invoice")}>
          <Camera className="h-5 w-5" />
          <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { void photo(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        <button type="button" onClick={voice} disabled={busy} aria-label={listening ? tr("إيقاف التسجيل", "Stop") : tr("تحدّث", "Speak")}
          className={`grid h-11 w-11 shrink-0 place-items-center rounded-xl ${listening ? "animate-pulse bg-[var(--p-red)] text-white" : "bg-[var(--p-surface-2)]"}`}>
          {listening ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
        </button>
        <textarea ref={box} rows={1} value={text} maxLength={MAX_QUESTION} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(); } }}
          placeholder={tr("اكتب سؤالك…", "Type your question…")} aria-label={tr("سؤالك", "Your question")}
          className="max-h-32 min-h-11 min-w-0 flex-1 resize-none bg-transparent px-2 py-2.5 text-[15px] outline-none" />
        <button type="button" onClick={() => void ask()} disabled={busy || !text.trim() || consent === false} aria-label={tr("إرسال", "Send")}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[var(--p-royal)] text-white disabled:opacity-40">
          <Send className="h-5 w-5 rtl:-scale-x-100" />
        </button>
      </div>
    </div>
  );
}
