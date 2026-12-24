"use client";
// «انقل دفترك القديم»: the photographed page stays on top of the screen and the shopkeeper types each
// name and amount under it. The picture never leaves the phone and nothing reads it: a trial on real
// handwriting (24 Dec 2026) read «٥٦٠ ألف» as 56 thousand, so the only eyes on the numbers are his.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Camera, Check, Image as ImageIcon, Pencil, Plus, RotateCw, Trash2, ZoomIn, ZoomOut } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { formatMinor } from "@/lib/money";
import { plainName } from "@/lib/mistake-guard";
import { MAX_ROWS, rowMinor, thousands } from "@/lib/notebook";
import { openPage, turnPage } from "@/lib/page-photo";
import { dropDraft, readDraft, saveDraft, settleRow, type DraftRow } from "@/lib/notebook-draft";
import { addOpeningDebt, customersNow, type ShopContact, type ShopContext } from "@/lib/shop";
import { useTr } from "@/components/premium/i18n";
import { Sheet, type Notify } from "./ShopScreens";

type Row = DraftRow & { error: string };
const newKey = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return `notebook-${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
};

const ZOOMS = [100, 160, 240, 340];

export function NotebookSheet({ ctx, notify, onClose, onDone }: { ctx: ShopContext; notify: Notify; onClose: () => void; onDone: () => void }) {
  const tr = useTr();
  const lira = ctx.currency === "SYP";
  // What was typed stays on the phone until it is saved, so ✕ closes at once and loses nothing.
  const [draft] = useState(() => readDraft(ctx.orgId, ctx.currency));
  const [oldLira, setOldLira] = useState<boolean | null>(lira ? draft?.oldLira ?? null : false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [open, setOpen] = useState(!!draft);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [people, setPeople] = useState<ShopContact[]>([]);
  const [rows, setRowsNow] = useState<Row[]>(() => (draft?.rows ?? []).map((r) => ({ ...r, error: "" })));
  const all = useRef(rows);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [pageTotal, setPageTotal] = useState("");
  const [typing, setTyping] = useState("");
  /** «× ألف» works once for each amount typed: a second tap would make it a thousand times too big. */
  const [timed, setTimed] = useState(false);
  /** The row being changed: it stays in the list, and on the phone, until «أضف» replaces it. */
  const [changing, setChanging] = useState<number | null>(null);
  const camera = useRef<HTMLInputElement>(null), gallery = useRef<HTMLInputElement>(null);
  const nameBox = useRef<HTMLInputElement>(null), amountBox = useRef<HTMLInputElement>(null);
  const live = useRef(true), nextId = useRef(rows.reduce((m, r) => Math.max(m, r.id), 0) + 1);
  /** Also after the sheet is closed: a save that is still on its way keeps the phone's copy right. */
  const setRows = (next: (rs: Row[]) => Row[]) => {
    const was = all.current;
    all.current = next(was);
    // Closed: the sheet may be open again with new rows, so only the answered row is touched.
    if (!live.current) { for (const r of all.current) if (!was.includes(r)) settleRow(ctx.orgId, ctx.currency, r); return; }
    const left = all.current.filter((r) => r.state !== "saved");
    if (left.length) saveDraft(ctx.orgId, ctx.currency, { oldLira: oldLira === true, rows: left }); else dropDraft(ctx.orgId, ctx.currency);
    setRowsNow(all.current);
  };
  const loadPeople = useCallback(async () => { try { const p = await customersNow(supabase, ctx); if (live.current) setPeople(p); } catch { /* asked again before saving */ } }, [ctx]);
  useEffect(() => { live.current = true; const t = setTimeout(() => void loadPeople(), 0); return () => { live.current = false; clearTimeout(t); }; }, [loadPeople]);

  const money = (v: bigint) => <span className="num" dir="ltr">{formatMinor(v, ctx.decimals)}</span>;
  const minorOf = (t: string) => rowMinor(t, oldLira === true, ctx.decimals);
  const known = useMemo(() => new Set(people.map((p) => plainName(p.name))), [people]);
  const left = rows.filter((r) => r.state !== "saved");
  const saved = rows.length - left.length;
  const sum = rows.reduce((t, r) => t + r.minor, 0n);
  const leftSum = left.reduce((t, r) => t + r.minor, 0n);
  const written = pageTotal.trim() ? minorOf(pageTotal) : null;
  const differs = written !== null && written !== sum;

  /** Typing needs no connection: the picture opens at once, the saved names are checked before saving. */
  async function begin(file?: File) {
    if (busy) return;
    setError("");
    if (!file) { setOpen(true); return; }
    setBusy(true);
    try {
      const shot = await openPage(file);
      if (live.current) { setPhoto(shot); setZoom(1); setOpen(true); }
    } catch { if (live.current) setError(tr("تعذر فتح الصورة", "The picture could not be opened")); }
    finally { if (live.current) setBusy(false); }
  }
  async function turn() {
    if (!photo || busy) return;
    setBusy(true);
    try { const p = await turnPage(photo); if (live.current) setPhoto(p); } catch { /* the picture stays as it was */ }
    if (live.current) setBusy(false);
  }

  function add(e?: FormEvent) {
    e?.preventDefault();
    const n = name.replace(/\s+/g, " ").trim(), v = minorOf(amount);
    if (!n) { setTyping(tr("اكتب الاسم.", "Write the name.")); nameBox.current?.focus(); return; }
    if (known.has(plainName(n))) { setTyping(tr("هذا الاسم مسجّل عندك. عدّل حسابه من «الديون»، أو ميّز اسمه.", "This name is already saved. Change the account in Debts, or tell the names apart.")); nameBox.current?.focus(); return; }
    if (rows.some((r) => r.id !== changing && plainName(r.name) === plainName(n))) { setTyping(tr("كتبت هذا الاسم قبل قليل. ميّز بينهما، أو عدّل السطر الأول.", "You typed this name already. Tell them apart, or change the first row.")); nameBox.current?.focus(); return; }
    if (v === null) { setTyping(tr("اكتب المبلغ أرقاماً فقط، مثل 1500، دون نقطة للآلاف.", "Write the amount in digits only, like 1500, without a dot for thousands.")); amountBox.current?.focus(); return; }
    if (rows.length >= MAX_ROWS && changing === null) { setTyping(tr("احفظ هذه الأسطر أولاً ثم أكمل.", "Save these rows first, then go on.")); return; }
    const row: Row = { id: changing ?? nextId.current++, name: n, amount: amount.trim(), minor: v, key: newKey(), state: "edit", error: "" };
    setRows((rs) => (rs.some((r) => r.id === row.id) ? rs.map((r) => (r.id === row.id ? row : r)) : [...rs, row]));
    setChanging(null); setName(""); setAmount(""); setTimed(false); setTyping("");
    nameBox.current?.focus();
  }
  function reopen(r: Row) {
    if ((name.trim() || amount.trim()) && !window.confirm(tr("ما تكتبه الآن سيُمسح. تعدّل هذا السطر؟", "What you are typing will be cleared. Change this row?"))) return;
    setChanging(r.id); setName(r.name); setAmount(r.amount); setTimed(true); setTyping("");
    amountBox.current?.focus();
  }
  const edit = (id: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  async function save() {
    if (saving || !left.length) return;
    if (name.trim() || amount.trim()) { setTyping(tr("هذا السطر لم يُضف بعد. اضغط «أضف» أو امسحه.", "This row is not added yet. Press Add, or clear it.")); nameBox.current?.focus(); return; }
    if (pageTotal.trim() && written === null) { notify("err", tr("مجموع الصفحة غير مفهوم. اكتبه أرقاماً فقط أو امسحه.", "The page total is not a number. Write digits only, or clear it.")); return; }
    if (differs && !window.confirm(tr("المجموع لا يطابق مجموع الصفحة. تحفظ رغم ذلك؟", "The total does not match the page. Save anyway?"))) return;
    setSaving(true);
    let done = 0, failed = 0;
    try {
      // Someone may have added a name meanwhile (another phone): asked again right before saving.
      // Without that answer nothing is saved: an old list could let the same debt in twice.
      let now: ShopContact[];
      try { now = await customersNow(supabase, ctx); }
      catch { notify("err", tr("الشبكة ضعيفة، لم يُحفظ شيء. أعد «حفظ».", "The line is weak; nothing was saved. Press Save again.")); return; }
      const names = new Set(now.map((p) => plainName(p.name)));
      if (live.current) setPeople(now);
      for (const r of left) {
        if (r.state === "edit" && names.has(plainName(r.name))) { failed++; edit(r.id, { error: tr("سُجّل هذا الاسم قبل لحظات من جهاز آخر. لم يُضف مرة ثانية.", "This name was just saved from another phone. It was not added twice.") }); continue; }
        // Written down as sent before it leaves: if the app closes now, it can only be sent again as it is.
        edit(r.id, { state: "sent", error: "" });
        try {
          const got = await addOpeningDebt(supabase, ctx, { key: r.key, name: r.name, amountMinor: r.minor });
          if (got === "saved") { done++; names.add(plainName(r.name)); edit(r.id, { state: "saved", error: "" }); }
          else { failed++; edit(r.id, { error: tr("الشبكة ضعيفة. أعد «حفظ»، ولن يتكرر.", "The line is weak. Press Save again; it will not be doubled.") }); break; }
        } catch (e) { failed++; edit(r.id, { state: r.state, error: e instanceof Error ? e.message : String(e) }); }
        if (!live.current) break;
      }
    } finally { if (live.current) setSaving(false); }
    if (done) { notify("ok", tr(`حُفظت ديون ${done} من الزبائن`, `Saved the debts of ${done} customers`)); onDone(); }
    if (failed && !done) notify("err", tr("لم يُحفظ شيء. راجع الأسطر المؤشّر عليها.", "Nothing was saved. Check the marked rows."));
  }

  const preview = minorOf(amount), times = thousands(amount);
  return (
    <Sheet title={tr("انقل دفترك القديم", "Move your old debt book")} onClose={onClose}>
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void begin(f); }} />
      <input ref={gallery} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void begin(f); }} />
      {!open ? (
        <div className="space-y-3">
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
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn btn-primary !min-h-14" disabled={oldLira === null || busy} onClick={() => camera.current?.click()}><Camera className="h-5 w-5" />{tr("صوّر الصفحة", "Take a photo")}</button>
            <button type="button" className="btn btn-soft !min-h-14" disabled={oldLira === null || busy} onClick={() => gallery.current?.click()}><ImageIcon className="h-5 w-5" />{tr("من الصور", "From photos")}</button>
          </div>
          <button type="button" className="btn btn-soft w-full" disabled={oldLira === null || busy} onClick={() => void begin()}>{tr("اكتب دون صورة", "Type without a photo")}</button>
        </div>
      ) : (
        <div className="space-y-3">
          {photo && (
            <div className="sticky -top-4 z-10 -mx-4 border-b border-[var(--line)] bg-[var(--page)]" data-page>
              {/* The user's own photo as a data: URL; next/image does not apply to it. */}
              <div className="h-[36dvh] min-h-[170px] overflow-auto overscroll-contain" tabIndex={0} role="group" aria-label={tr("صورة الصفحة", "Picture of the page")}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={photo} alt={tr("صفحة الدفتر", "The page of the book")} className="block max-w-none" style={{ width: `${ZOOMS[zoom]}%` }} />
              </div>
              <div className="absolute bottom-2 end-2 flex gap-1.5">
                <button type="button" className="btn btn-soft !h-11 !w-11 !p-0 shadow" onClick={() => void turn()} aria-label={tr("أدر الصورة", "Turn the picture")}><RotateCw className="h-5 w-5" /></button>
                <button type="button" className="btn btn-soft !h-11 !w-11 !p-0 shadow" disabled={zoom === 0} onClick={() => setZoom((z) => Math.max(0, z - 1))} aria-label={tr("صغّر", "Zoom out")}><ZoomOut className="h-5 w-5" /></button>
                <button type="button" className="btn btn-soft !h-11 !w-11 !p-0 shadow" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))} aria-label={tr("كبّر", "Zoom in")}><ZoomIn className="h-5 w-5" /></button>
              </div>
            </div>
          )}
          {!photo && <div className="flex gap-2">
            <button type="button" className="btn btn-soft flex-1" disabled={busy} onClick={() => camera.current?.click()} aria-label={tr("صوّر الصفحة", "Take a photo")}><Camera className="h-5 w-5" /></button>
            <button type="button" className="btn btn-soft flex-1" disabled={busy} onClick={() => gallery.current?.click()} aria-label={tr("من الصور", "From photos")}><ImageIcon className="h-5 w-5" /></button>
          </div>}
          {error && <p className="text-[13.5px] font-semibold text-[var(--pome)]" role="alert">{error}</p>}
          <form className="tile space-y-2 p-2.5" onSubmit={add}>
            <input ref={nameBox} className="field" value={name} disabled={saving} enterKeyHint="next" autoComplete="off" placeholder={tr("اسم الزبون", "Customer name")} aria-label={tr("الاسم", "Name")}
              onChange={(e) => { setName(e.target.value); setTyping(""); if (!e.target.value && !amount) setChanging(null); }} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); amountBox.current?.focus(); } }} />
            <div className="grid grid-cols-[1fr_auto_auto] gap-2">
              <input ref={amountBox} className="field num min-w-0 text-center text-[17px] font-bold" dir="ltr" inputMode="decimal" enterKeyHint="done" autoComplete="off" disabled={saving} value={amount} placeholder={tr("المبلغ", "Amount")} aria-label={tr("المبلغ", "Amount")} onChange={(e) => { setAmount(e.target.value); setTimed(false); setTyping(""); if (!e.target.value && !name) setChanging(null); }} />
              <button type="button" className="btn btn-soft !px-3" disabled={!times || timed || saving} onClick={() => { if (times) { setAmount(times); setTimed(true); } amountBox.current?.focus(); }} aria-label={tr("ضرب المبلغ بألف", "Times a thousand")}>{tr("× ألف", "× 1000")}</button>
              <button type="submit" className="btn btn-primary !px-3" disabled={saving}>{changing === null ? <Plus className="h-5 w-5" /> : <Check className="h-5 w-5" />}{changing === null ? tr("أضف", "Add") : tr("عدّل", "Change")}</button>
            </div>
            {typing ? <p className="text-[13.5px] font-semibold text-[var(--pome)]" role="alert">{typing}</p>
              : preview !== null ? <p className="text-[13.5px]" data-preview>{oldLira ? tr("من القديمة، يُحفظ بالليرة الجديدة:", "From the old lira, saved in new lira:") : lira ? tr("يُحفظ بالليرة الجديدة كما كتبته:", "Saved in new lira as typed:") : tr("يُحفظ:", "Saved as:")} <b>{money(preview)}</b></p>
                : <p className="text-[13px] text-[var(--muted)]">{lira ? tr("المكتوب بالدولار لا تضعه هنا. سجّله من «الديون».", "Leave amounts in dollars out. Record them in Debts.") : tr("سطر لكل زبون.", "One row for each customer.")}</p>}
          </form>
          {rows.length > 0 && (
            <ul className="space-y-1.5">
              {[...rows].reverse().map((r) => (
                <li key={r.id} className={`tile px-2.5 py-1.5 ${r.state === "saved" ? "opacity-70" : ""} ${r.error ? "!border-[var(--pome)]" : r.id === changing ? "!border-[var(--p-royal,#1D4ED8)]" : ""}`} data-row data-state={r.state}>
                  <div className="flex items-center gap-1">
                    <span className="min-w-0 flex-1 truncate font-semibold">{r.name}</span>
                    <b>{money(r.minor)}</b>
                    {r.state === "saved" ? <span className="flex items-center gap-1 ps-2 text-[13px] font-semibold text-[var(--p-green,#18B879)]"><Check className="h-4 w-4" />{tr("حُفظ", "Saved")}</span>
                      : r.state === "edit" && <>
                        <button type="button" className="p-2.5 text-[var(--muted)]" disabled={saving} onClick={() => reopen(r)} aria-label={tr(`عدّل ${r.name}`, `Change ${r.name}`)}><Pencil className="h-4 w-4" /></button>
                        <button type="button" className="p-2.5 text-[var(--muted)]" disabled={saving} onClick={() => { setRows((rs) => rs.filter((x) => x.id !== r.id)); if (changing === r.id) setChanging(null); }} aria-label={tr(`احذف ${r.name}`, `Delete ${r.name}`)}><Trash2 className="h-4 w-4" /></button>
                      </>}
                  </div>
                  {r.error && <p className="pb-1 text-[13px] font-semibold text-[var(--pome)]">{r.error}</p>}
                </li>
              ))}
            </ul>
          )}
          {rows.length > 0 && (
            <div className="tile space-y-2 p-3 text-[14px]" data-totals>
              <p className="flex justify-between gap-2"><span>{tr(`مجموع ${rows.length} من الزبائن`, `Total of ${rows.length} customers`)}</span><b>{money(sum)}</b></p>
              <input className="field num text-center" dir="ltr" inputMode="decimal" value={pageTotal} disabled={saving} onChange={(e) => setPageTotal(e.target.value)} placeholder={tr("المجموع المكتوب في الدفتر (اختياري)", "The total written in the book (optional)")} aria-label={tr("مجموع الصفحة", "Page total")} />
              {written !== null && (differs
                ? <p className="font-semibold text-[var(--pome)]">{tr("المجموعان مختلفان. راجع الأرقام قبل الحفظ.", "The totals differ. Check the numbers before saving.")}</p>
                : <p className="font-semibold text-[var(--p-green,#18B879)]">{tr("المجموعان متطابقان ✓", "The totals match ✓")}</p>)}
            </div>
          )}
          <div className="sticky -bottom-4 -mx-4 -mb-4 border-t border-[var(--line)] bg-[var(--page)] px-4 pb-4 pt-3">
            {saved > 0 && !left.length ? (
              <div className="grid grid-cols-2 gap-2">
                <button type="button" className="btn btn-primary !min-h-12" onClick={() => { setRows(() => []); setPhoto(null); setPageTotal(""); setOpen(false); if (lira) setOldLira(null); }}>{tr("صفحة أخرى", "Another page")}</button>
                <button type="button" className="btn btn-soft !min-h-12" onClick={onClose}>{tr("انتهيت", "Done")}</button>
              </div>
            ) : (
              <button type="button" className="btn btn-primary flex w-full items-center justify-center gap-2 !min-h-12 text-base" disabled={!left.length || saving} onClick={() => void save()}>
                {saving ? tr("جارِ الحفظ…", "Saving…") : left.length ? <>{tr(`حفظ ${left.length}`, `Save ${left.length}`)} · {money(leftSum)}</> : tr("أضف سطراً أولاً", "Add a row first")}
              </button>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}
