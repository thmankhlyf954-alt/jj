"use client";
// «صوّر دفترك القديم»: a photographed page of a debt book becomes rows to check against the picture.
// The reader only copies. A row is saved after the shopkeeper confirms it, one customer per request.
import { useEffect, useMemo, useRef, useState } from "react";
import { Camera, Check, Image as ImageIcon, Plus, Trash2, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { invokeNotebook } from "@/lib/aiBrain";
import { formatMinor } from "@/lib/money";
import { plainName } from "@/lib/mistake-guard";
import { mergePage, repeatedNames, rowMinor, type NotebookRow } from "@/lib/notebook";
import { pageToJpeg, type PagePhoto } from "@/lib/page-photo";
import { isOffline } from "@/lib/offline-read";
import { addOpeningDebt, customersNow, type ShopContact, type ShopContext } from "@/lib/shop";
import { useBackLayer } from "@/lib/use-back-layer";
import { useTr } from "@/components/premium/i18n";
import { useAiGate } from "./AiGate";
import { Sheet, type Notify } from "./ShopScreens";

type Row = NotebookRow & {
  /** One key for the life of the row: sending it again can never add the customer twice. */
  key: string; ok: boolean;
  /** sent: the reply was lost, so the row is locked and may only be sent again as it is. */
  state: "edit" | "sent" | "saved"; error: string;
};
const newKey = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return `notebook-${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
};

export function NotebookSheet({ ctx, notify, onClose, onDone }: { ctx: ShopContext; notify: Notify; onClose: () => void; onDone: () => void }) {
  const tr = useTr();
  const { gate, blocked, explain } = useAiGate(ctx, tr(
    "تُرسل صورة الصفحة إلى خدمة Google Gemini لتقرأ الأسماء والمبالغ، ولا يحتفظ التطبيق بالصورة.",
    "The picture of the page is sent to Google Gemini to read the names and amounts; the app does not keep it."));
  const lira = ctx.currency === "SYP";
  const [oldLira, setOldLira] = useState<boolean | null>(lira ? null : false);
  const [photo, setPhoto] = useState<PagePhoto | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [kind, setKind] = useState<"list" | "one_person" | "other">("list");
  const [pageTotal, setPageTotal] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [people, setPeople] = useState<ShopContact[]>([]);
  const [zoom, setZoom] = useState(false);
  const camera = useRef<HTMLInputElement>(null), gallery = useRef<HTMLInputElement>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const saved = rows?.filter((r) => r.state === "saved").length ?? 0;
  /** false: the sheet stays open, so the phone's Back button keeps working on it. */
  const close = (): boolean => {
    if (saving) return false;
    const unsure = rows?.some((r) => r.state === "sent") ?? false;
    const open = rows?.some((r) => r.state !== "saved" && !r.struck) ?? false;
    if (unsure ? !window.confirm(tr("سطر أُرسل ولم يصل رده: قد يكون حُفظ. اضغط «حفظ» مرة أخرى لتتأكد. تغلق رغم ذلك؟", "A row was sent but not answered: it may have been saved. Press Save again to be sure. Close anyway?"))
      : open && !window.confirm(tr("أسطر لم تُحفظ بعد ستضيع. تغلق؟", "Rows that are not saved yet will be lost. Close?"))) return false;
    onClose();
    return true;
  };
  useBackLayer(zoom, () => setZoom(false));
  useEffect(() => {
    if (!zoom) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopImmediatePropagation(); setZoom(false); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [zoom]);

  async function read(file: File | undefined) {
    if (!file || reading) return;
    setError("");
    if (isOffline()) { setError(tr("قراءة الصورة تحتاج الإنترنت.", "Reading the picture needs the internet.")); return; }
    setReading(true);
    try {
      let shot: PagePhoto;
      try { shot = await pageToJpeg(file); } catch { throw new Error("open"); }
      if (!live.current) return;
      setPhoto(shot);
      const [answer, names] = await Promise.all([invokeNotebook(ctx.orgId, shot.b64), customersNow(supabase, ctx)]);
      if (!live.current) return;
      const page = mergePage(answer.reads);
      setPeople(names); setKind(page.kind); setPageTotal(page.total);
      setRows(page.rows.map((r) => ({ ...r, key: newKey(), ok: false, state: "edit", error: "" })));
      if (!page.rows.length) { setRows(null); setError(tr("لم أجد أسماء ومبالغ في الصورة. صوّر الصفحة كاملة، من فوقها، وفي ضوء جيد.", "No names and amounts were found. Photograph the whole page from above, in good light.")); }
    } catch (e) {
      if (!live.current) return;
      setPhoto(null);
      setError(e instanceof Error && e.message === "open" ? tr("تعذر فتح الصورة. جرّب صورة أخرى.", "The picture could not be opened. Try another.") : explain(e));
    } finally { if (live.current) setReading(false); }
  }

  const edit = (id: number, patch: Partial<Row>) => setRows((rs) => rs?.map((r) => (r.id === id ? { ...r, ...patch } : r)) ?? null);
  /** Any change to a name or an amount takes back its confirmation. */
  const change = (id: number, patch: Partial<Row>) => edit(id, { ...patch, ok: false, error: "" });
  const known = useMemo(() => new Set(people.map((p) => plainName(p.name))), [people]);
  const twice = useMemo(() => repeatedNames((rows ?? []).filter((r) => !r.struck)), [rows]);
  const minorOf = (r: Row) => rowMinor(r.amount, oldLira === true, ctx.decimals);
  const problem = (r: Row): string => {
    if (!r.name.trim()) return tr("اكتب الاسم.", "Write the name.");
    if (twice.has(r.id)) return tr("الاسم مكرر في الصفحة. ميّز بينهما، أو احذف أحدهما واجمع المبلغ بنفسك.", "The name is on the page twice. Tell them apart, or delete one and add the amounts yourself.");
    if (r.state === "edit" && known.has(plainName(r.name))) return tr("مسجّل عندك. لن يُضاف مرة ثانية؛ عدّل حسابه من «الديون»، أو ميّز اسمه.", "Already saved. It is not added twice; change the account in Debts, or tell the names apart.");
    if (minorOf(r) === null) return r.amount.trim() ? tr("اكتب المبلغ أرقاماً فقط، مثل 1500، دون نقطة للآلاف.", "Write the amount in digits only, like 1500, without a dot for thousands.")
      : r.hints.length ? tr(`الرقم غير واضح (${r.hints.join(" أو ")}؟). اقرأه من الصورة واكتبه.`, `The number is unclear (${r.hints.join(" or ")}?). Read it from the picture and type it.`)
        : tr("الرقم غير واضح. اقرأه من الصورة واكتبه.", "The number is unclear. Read it from the picture and type it.");
    return "";
  };
  const money = (v: bigint) => <span className="num" dir="ltr">{formatMinor(v, ctx.decimals)}</span>;

  const debts = (rows ?? []).filter((r) => !r.struck);
  const ready = debts.filter((r) => r.ok && r.state !== "saved" && !problem(r));
  const readySum = ready.reduce((t, r) => t + (minorOf(r) ?? 0n), 0n);
  const all = debts.map(minorOf);
  const complete = debts.length > 0 && all.every((v) => v !== null);
  const sum = all.reduce<bigint>((t, v) => t + (v ?? 0n), 0n);
  const written = pageTotal ? rowMinor(pageTotal, oldLira === true, ctx.decimals) : null;

  async function save() {
    if (saving || !ready.length) return;
    if (isOffline()) { notify("err", tr("الحفظ هنا يحتاج الإنترنت.", "Saving here needs the internet.")); return; }
    setSaving(true);
    let done = 0, left = 0;
    try {
      // Someone may have added a name meanwhile (another phone): asked again right before saving.
      // Without that answer nothing is saved: an old list could let the same debt in twice.
      let now: ShopContact[];
      try { now = await customersNow(supabase, ctx); }
      catch { notify("err", tr("تعذر التأكد من الأسماء المسجّلة، فلم يُحفظ شيء. أعد المحاولة.", "The saved names could not be checked, so nothing was saved. Try again.")); return; }
      const names = new Set(now.map((p) => plainName(p.name)));
      if (live.current) setPeople(now);
      for (const r of ready) {
        const amount = minorOf(r);
        if (amount === null) { left++; continue; }
        if (r.state === "edit" && names.has(plainName(r.name))) { left++; edit(r.id, { ok: false }); continue; }
        try {
          const got = await addOpeningDebt(supabase, ctx, { key: r.key, name: r.name, amountMinor: amount });
          if (got === "saved") { done++; names.add(plainName(r.name)); edit(r.id, { state: "saved", error: "" }); }
          else { left++; edit(r.id, { state: "sent", error: tr("انقطع الاتصال قبل وصول الرد. اضغط «حفظ» مرة أخرى: لن يتكرر.", "The connection dropped before the answer. Press Save again: it will not be doubled.") }); break; }
        } catch (e) { left++; edit(r.id, { ok: r.state === "sent", error: e instanceof Error ? e.message : String(e) }); }
      }
    } finally { setSaving(false); }
    if (done) { notify("ok", tr(`حُفظت ديون ${done} من الزبائن`, `Saved the debts of ${done} customers`)); onDone(); }
    if (left && !done) notify("err", tr("لم يُحفظ شيء. راجع الأسطر المؤشّر عليها.", "Nothing was saved. Check the marked rows."));
  }

  return (
    <Sheet title={tr("صوّر دفترك القديم", "Photograph your old debt book")} onClose={close}>
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void read(f); }} />
      <input ref={gallery} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void read(f); }} />
      {gate}
      {!blocked && !rows && (
        <div className="space-y-3">
          <p className="text-[15px] leading-7">{tr("صوّر صفحة فيها أسماء ومبالغ. أقرأ الأسماء والأرقام، ثم تطابقها أنت مع الصورة سطراً سطراً. لا يُحفظ شيء قبل موافقتك.", "Photograph a page of names and amounts. It is read, then you check each line against the picture. Nothing is saved before you agree.")}</p>
          {lira && (
            <div>
              <p className="mb-1 font-semibold">{tr("المبالغ في دفترك بأي ليرة؟", "Which lira is your book in?")}</p>
              <div className="seg" role="group">
                <button type="button" aria-pressed={oldLira === false} onClick={() => setOldLira(false)}>{tr("الجديدة", "New lira")}</button>
                <button type="button" aria-pressed={oldLira === true} onClick={() => setOldLira(true)}>{tr("القديمة (تُقسم على 100)", "Old (divided by 100)")}</button>
              </div>
            </div>
          )}
          {error && <p className="rounded-xl bg-[var(--pome)]/10 px-3 py-2 text-[14px] font-semibold text-[var(--pome)]" role="alert">{error}</p>}
          {reading ? <p className="tile p-5 text-center" role="status">{tr("أقرأ الصفحة مرتين للتأكد… قد تستغرق نصف دقيقة", "Reading the page twice to be sure… this may take half a minute")}</p> : (
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="btn btn-primary !min-h-14" disabled={oldLira === null} onClick={() => camera.current?.click()}><Camera className="h-5 w-5" />{tr("صوّر الصفحة", "Take a photo")}</button>
              <button type="button" className="btn btn-soft !min-h-14" disabled={oldLira === null} onClick={() => gallery.current?.click()}><ImageIcon className="h-5 w-5" />{tr("من الصور", "From photos")}</button>
            </div>
          )}
          <p className="text-[13px] leading-6 text-[var(--muted)]">{tr("تُرسل الصورة إلى Google Gemini لقراءتها، ولا يحتفظ بها التطبيق.", "The picture is sent to Google Gemini to be read; the app does not keep it.")}</p>
        </div>
      )}
      {rows && photo && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <p className="flex-1 text-[14px] leading-6">{tr("طابق كل سطر مع صورته، ثم اضغط «مطابق».", "Check each line against its picture, then press “Matches”.")}</p>
            <button type="button" className="btn btn-soft shrink-0" onClick={() => setZoom(true)}>{tr("الصفحة كاملة", "Whole page")}</button>
          </div>
          {kind === "one_person" && <p className="tile px-3 py-2 text-[13.5px] leading-6">{tr("تبدو هذه صفحة حساب شخص واحد. اكتب الباقي عليه الآن، لا مجموع ما أخذه.", "This looks like one person's page. Write what is left now, not everything they took.")}</p>}
          <ul className="space-y-2">
            {rows.map((r) => {
              const v = minorOf(r), p = r.struck || r.state === "saved" ? "" : problem(r), lock = saving || r.state !== "edit";
              return (
                <li key={r.id} className={`tile p-2.5 ${r.state === "saved" || r.struck ? "opacity-70" : ""} ${r.ok && !p ? "!border-[var(--p-green,#18B879)]" : ""}`} data-row={r.id} data-state={r.state}>
                  {r.band && <Strip photo={photo} band={r.band} onOpen={() => setZoom(true)} label={tr(`صورة السطر: ${r.name}`, `Picture of the line: ${r.name}`)} />}
                  <div className="mt-2 grid grid-cols-[1fr_8.5rem] gap-2">
                    <input className="field min-w-0" value={r.name} disabled={lock} onChange={(e) => change(r.id, { name: e.target.value })} aria-label={tr("الاسم", "Name")} />
                    <input className="field num min-w-0 font-bold" dir="ltr" inputMode="decimal" value={r.amount} disabled={lock} placeholder={tr("المبلغ", "Amount")} onChange={(e) => change(r.id, { amount: e.target.value })} aria-label={`${tr("المبلغ", "Amount")}: ${r.name}`} />
                  </div>
                  {r.otherName && r.state === "edit" && !r.ok && (
                    <button type="button" className="mt-1.5 text-start text-[13px] font-semibold text-[var(--p-royal)] underline" onClick={() => change(r.id, { name: r.otherName!, otherName: r.name })}>{tr(`أو «${r.otherName}»؟`, `Or “${r.otherName}”?`)}</button>
                  )}
                  {oldLira && v !== null && !r.struck && <p className="mt-1 text-[13px] text-[var(--muted)]">{tr("بالليرة الجديدة:", "In new lira:")} <b>{money(v)}</b></p>}
                  {r.struck && r.state === "edit" && <p className="mt-1 text-[13px] text-[var(--muted)]">{tr("مشطوب في الدفتر، فلن يُحفظ.", "Crossed out in the book, so it is not saved.")}</p>}
                  {p && <p className="mt-1 text-[13px] font-semibold leading-5 text-[var(--pome)]">{p}</p>}
                  {r.error && <p className="mt-1 text-[13px] font-semibold leading-5 text-[var(--pome)]" role="alert">{r.error}</p>}
                  {r.state === "saved" ? <p className="mt-2 flex items-center gap-1 font-bold text-[var(--p-green,#18B879)]"><Check className="h-5 w-5" />{tr("حُفظ", "Saved")}</p> : (
                    <div className="mt-2 flex gap-2">
                      {r.struck ? <button type="button" className="btn btn-soft flex-1" disabled={saving} onClick={() => change(r.id, { struck: false })}>{tr("ليس مشطوباً، أضفه", "Not crossed out, add it")}</button>
                        : <button type="button" className={`btn flex-1 ${r.ok && !p ? "btn-mint" : "btn-soft"}`} aria-pressed={r.ok && !p} disabled={!!p || lock} onClick={() => edit(r.id, { ok: !r.ok })}><Check className="h-5 w-5" />{tr("مطابق", "Matches")}</button>}
                      {r.state === "edit" && <button type="button" className="btn btn-soft !px-3" disabled={saving} aria-label={tr(`حذف ${r.name || "السطر"}`, `Remove ${r.name || "the row"}`)} onClick={() => setRows((rs) => rs?.filter((x) => x.id !== r.id) ?? null)}><Trash2 className="h-4 w-4" /></button>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <button type="button" className="btn btn-soft w-full" disabled={saving} onClick={() => setRows((rs) => [...(rs ?? []), { id: Math.max(-1, ...(rs ?? []).map((r) => r.id)) + 1, name: "", otherName: null, amount: "", hints: [], struck: false, band: null, key: newKey(), ok: false, state: "edit", error: "" }])}><Plus className="h-5 w-5" />{tr("سطر لم يُقرأ؟ أضفه", "A line was missed? Add it")}</button>
          <div className="tile space-y-1 p-3 text-[14px]" data-totals>
            <p className="flex justify-between gap-2"><span>{tr("مجموع الصفحة هنا", "Total of the page here")}</span><b>{complete ? money(sum) : tr("ينقصه أرقام", "numbers missing")}</b></p>
            {written !== null && <p className="flex justify-between gap-2"><span>{tr("المكتوب في الدفتر", "Written in the book")}</span><b>{money(written)}</b></p>}
            {written !== null && complete && (written === sum
              ? <p className="font-semibold text-[var(--p-green,#18B879)]">{tr("المجموعان متطابقان ✓", "The totals match ✓")}</p>
              : <p className="font-semibold text-[var(--pome)]">{tr("المجموعان مختلفان. راجع الأرقام قبل الحفظ.", "The totals differ. Check the numbers before saving.")}</p>)}
          </div>
          <div className="sticky -bottom-4 -mx-4 -mb-4 border-t border-[var(--line)] bg-[var(--page)] px-4 pb-4 pt-3">
            {saved > 0 && !ready.length ? (
              <div className="grid grid-cols-2 gap-2">
                <button type="button" className="btn btn-primary !min-h-12" onClick={() => { setRows(null); setPhoto(null); setPageTotal(null); }} disabled={debts.some((r) => r.state !== "saved")}>{tr("صفحة أخرى", "Another page")}</button>
                <button type="button" className="btn btn-soft !min-h-12" onClick={close}>{tr("انتهيت", "Done")}</button>
              </div>
            ) : (
              <button type="button" className="btn btn-primary flex w-full items-center justify-center gap-2 !min-h-12 text-base" disabled={!ready.length || saving} onClick={() => void save()}>
                {saving ? tr("جارِ الحفظ…", "Saving…") : ready.length ? <>{tr(`حفظ ${ready.length}`, `Save ${ready.length}`)} · {money(readySum)}</> : tr("طابق سطراً واحداً على الأقل", "Confirm at least one line")}
              </button>
            )}
          </div>
        </div>
      )}
      {zoom && photo && (
        <div className="fixed inset-0 z-[60] overflow-auto bg-black" role="dialog" aria-modal="true" aria-label={tr("الصفحة كاملة", "Whole page")}>
          {/* The user's own photo as a data: URL; next/image does not apply to it. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo.url} alt="" className="w-[180%] max-w-none" />
          <button type="button" className="btn btn-soft fixed end-3 top-3" onClick={() => setZoom(false)} aria-label={tr("إغلاق الصورة", "Close the picture")}><X className="h-5 w-5" /></button>
        </div>
      )}
    </Sheet>
  );
}

/** The line cut out of the page, with a little of the lines around it. */
function Strip({ photo, band, onOpen, label }: { photo: PagePhoto; band: [number, number]; onOpen: () => void; label: string }) {
  const pad = 0.012;
  const top = Math.max(0, band[0] - pad), bottom = Math.min(1, band[1] + pad);
  const height = Math.max(bottom - top, 0.02);
  return (
    <button type="button" onClick={onOpen} aria-label={label} className="relative block w-full overflow-hidden rounded-lg bg-[var(--line)]" style={{ aspectRatio: `${photo.width} / ${photo.height * height}` }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={photo.url} alt="" className="absolute start-0 w-full max-w-none" style={{ top: `${(-top / height) * 100}%` }} />
    </button>
  );
}
