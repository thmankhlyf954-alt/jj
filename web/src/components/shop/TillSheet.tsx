"use client";
// إغلاق الصندوق: what the ledger says should be in the drawer, what came in and went out this
// shift, a count (typed or note by note), and the shortage or overage — then a shareable report.
import { useEffect, useMemo, useRef, useState } from "react";
import { Calculator, CheckCircle2, Share2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { parseMinor } from "@/lib/money";
import { dualText, useDual } from "@/components/premium/fx";
import { shareText } from "@/lib/native-share";
import { clock } from "@/lib/share";
import { loadCashShift, recordCashCount, recordOpeningCash, type ShopContext } from "@/lib/shop";
import { countVerdict, denominationsFor, GROUP_LABELS, shiftReportText, shiftTotals, sumNotes, type CashShift } from "@/lib/till";
import { useLang, useTr } from "@/components/premium/i18n";
import { dateText } from "./ShopBits";
import { Sheet, type Notify } from "./ShopScreens";

const MUTED = "var(--p-muted, var(--muted))";
const LINE = "var(--p-line, var(--line))";
const GREEN = "var(--p-green, #18B879)";
const RED = "var(--p-red, #E84B59)";

export function canCloseTill(ctx: ShopContext): boolean {
  return !!ctx.cashboxId && ["owner", "admin", "accountant", "cashier"].includes(ctx.role);
}

export function TillSheet({ ctx, notify, onClose, onDone }: { ctx: ShopContext; notify: Notify; onClose: () => void; onDone: () => void }) {
  const tr = useTr();
  const lang = useLang();
  const [shift, setShift] = useState<CashShift | null>(null);
  const [failed, setFailed] = useState(false);
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState<Record<number, number>>({});
  const [byNotes, setByNotes] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ counted: bigint; difference: bigint; replayed: boolean } | null>(null);
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);

  useEffect(() => {
    let live = true;
    loadCashShift(supabase, ctx)
      .then((s) => { if (live) setShift(s); })
      .catch((e: unknown) => { if (live) { setFailed(true); notifyRef.current("err", e instanceof Error ? e.message : String(e)); } });
    return () => { live = false; };
  }, [ctx]);

  const dual = useDual(ctx);
  const m = (v: bigint) => dualText(ctx, dual, v);
  // A box that has never had a movement (for example one the app just opened for a branch): the
  // cash already in it is its starting balance, not a profit, so it is recorded as opening cash.
  const isNewBox = !!shift && !shift.since && shift.expected === 0n && shift.groups.length === 0;
  const canOpen = ["owner", "admin", "accountant"].includes(ctx.role);
  const [opening, setOpening] = useState("");
  const saveOpening = async () => {
    let v = 0n;
    try { v = parseMinor(opening || "0", ctx.decimals); } catch { notify("err", tr("اكتب المبلغ بشكل صحيح", "Type a valid amount")); return; }
    if (v <= 0n || busy) return;
    setBusy(true);
    try {
      await recordOpeningCash(supabase, ctx, v);
      notify("ok", tr(`سُجّل رصيد البداية: ${m(v)}`, `Opening cash recorded: ${m(v)}`));
      setShift(await loadCashShift(supabase, ctx));
      setOpening("");
      onDone();
    } catch (e) {
      notify("err", e instanceof Error ? e.message : tr("لم يُسجَّل رصيد البداية", "Opening cash was not recorded"));
    } finally { setBusy(false); }
  };
  const denoms = denominationsFor(ctx.currency);
  const counted = useMemo<bigint | null>(() => {
    if (byNotes) return sumNotes(notes, ctx.decimals);
    if (!amount.trim()) return null;
    try { const v = parseMinor(amount, ctx.decimals); return v >= 0n ? v : null; } catch { return null; }
  }, [byNotes, notes, amount, ctx.decimals]);
  const verdict = shift && counted !== null ? countVerdict(shift.expected, counted) : null;
  const totals = shift ? shiftTotals(shift) : null;

  const submit = async () => {
    if (!shift || counted === null || busy) return;
    setBusy(true);
    try {
      const r = await recordCashCount(supabase, ctx, counted, note);
      setDone({ counted: r.counted, difference: r.difference, replayed: r.replayed });
      setShift({ ...shift, expected: r.expected });
      notify("ok", r.replayed ? tr("هذا الإغلاق مسجّل من قبل، لم يتكرر.", "This count was already recorded; nothing was repeated.")
        : r.difference === 0n ? tr("أُغلق الصندوق: مطابق", "Till closed: it matches")
        : r.difference < 0n ? tr(`أُغلق الصندوق بعجز ${m(-r.difference)}`, `Till closed with a shortage of ${m(-r.difference)}`)
        : tr(`أُغلق الصندوق بزيادة ${m(r.difference)}`, `Till closed with an overage of ${m(r.difference)}`));
      onDone();
    } catch (e) {
      notify("err", e instanceof Error ? e.message : tr("لم يُسجَّل إغلاق الصندوق", "The count was not recorded"));
    } finally { setBusy(false); }
  };

  const report = () => shift && done ? shiftReportText({
    shop: ctx.orgName, shift, counted: done.counted, note, by: ctx.email.split("@")[0], format: m,
  }) : "";

  return (
    <Sheet title={tr("إغلاق الصندوق", "Close the till")} onClose={onClose}>
      {!shift && !failed ? (
        <div className="tile space-y-3 p-4" role="status" aria-busy="true">
          {[0, 1, 2, 3].map((i) => <span key={i} className="block h-9 animate-pulse rounded-md" style={{ background: LINE }} />)}
        </div>
      ) : !shift ? (
        <div className="tile px-6 py-8 text-center"><p className="font-semibold">{tr("تعذر تحميل ملخص الوردية", "Couldn't load the shift")}</p></div>
      ) : isNewBox ? (
        <div className="space-y-3 pb-2">
          <div className="tile p-4">
            <p className="font-bold">{tr("صندوق جديد", "A new cash box")} · {shift.cashboxName}</p>
            <p className="mt-1 text-sm" style={{ color: MUTED }}>
              {tr("لم تُسجَّل فيه أي حركة بعد. اكتب النقد الموجود فيه الآن ليكون رصيد البداية (لا يُحسب ربحاً).",
                "Nothing was recorded in it yet. Type the cash in it now as its starting balance (it is not counted as profit).")}
            </p>
            {canOpen ? (
              <>
                <input className="field num mt-3 !min-h-14 !text-2xl font-bold" inputMode="decimal" value={opening}
                  onChange={(e) => setOpening(e.target.value)} placeholder="0" aria-label={tr(`رصيد البداية (${ctx.currency})`, `Opening cash (${ctx.currency})`)} />
                <button type="button" className="btn btn-primary mt-3 w-full !min-h-12" disabled={busy || !opening.trim()} onClick={() => void saveOpening()}>
                  {busy ? tr("جارِ الحفظ…", "Saving…") : tr("حفظ رصيد البداية", "Save opening cash")}
                </button>
              </>
            ) : (
              <p className="mt-3 text-sm font-semibold">{tr("اطلب من صاحب المحل تسجيل رصيد البداية لهذا الصندوق.", "Ask the shop owner to record this box's opening cash.")}</p>
            )}
          </div>
        </div>
      ) : done ? (
        <div className="space-y-3 pb-2">
          <div className="tile flex flex-col items-center gap-2 px-6 py-6 text-center">
            <CheckCircle2 className="h-10 w-10" style={{ color: done.difference === 0n ? GREEN : done.difference < 0n ? RED : GREEN }} aria-hidden />
            <p className="text-lg font-bold">
              {done.difference === 0n ? tr("الصندوق مطابق", "The till matches")
                : done.difference < 0n ? tr("عجز في الصندوق", "Cash shortage") : tr("زيادة في الصندوق", "Cash overage")}
            </p>
            {done.difference !== 0n && (
              <p className="text-2xl font-bold" style={{ color: done.difference < 0n ? RED : GREEN }}>
                <span className="num" dir="ltr">{m(done.difference < 0n ? -done.difference : done.difference)}</span> <span className="cur-code text-base font-bold opacity-90">{ctx.currency}</span>
              </p>
            )}
            <p className="text-sm" style={{ color: MUTED }}>{tr("بدأت وردية جديدة برصيد", "A new shift starts with")} <span className="num" dir="ltr">{m(done.counted)}</span> {ctx.currency}</p>
          </div>
          <button type="button" className="btn btn-primary w-full" onClick={() => void shareText(tr("تقرير إغلاق الصندوق", "Till report"), report()).catch((e: unknown) => notify("err", e instanceof Error ? e.message : String(e)))}>
            <Share2 className="h-4 w-4" />{tr("مشاركة تقرير الوردية", "Share the shift report")}
          </button>
          <button type="button" className="btn btn-soft w-full" onClick={onClose}>{tr("تم", "Done")}</button>
        </div>
      ) : (
        <div className="space-y-3 pb-2">
          <p className="text-sm" style={{ color: MUTED }}>
            {shift.cashboxName}
            {" · "}
            {shift.since ? <>{tr("منذ آخر إغلاق", "Since the last count")}: {dateText(new Date(shift.since), lang)} <span className="num" dir="ltr">{clock(new Date(shift.since))}</span></> : tr("أول إغلاق لهذا الصندوق", "First count of this cash box")}
          </p>

          <div className="rounded-xl border p-3 text-sm" style={{ borderColor: LINE }}>
            <div className="flex justify-between"><span style={{ color: MUTED }}>{tr("رصيد البداية", "Opening")}</span><span className="num" dir="ltr">{m(shift.opening)}</span></div>
            {shift.groups.map((g) => (
              <div key={g.id}>
                {g.cashIn > 0n && <div className="flex justify-between"><span>{tr(GROUP_LABELS[g.id][0], GROUP_LABELS[g.id][1])}</span><span className="num" dir="ltr" style={{ color: GREEN }}>+{m(g.cashIn)}</span></div>}
                {g.cashOut > 0n && <div className="flex justify-between"><span>{tr(GROUP_LABELS[g.id][0], GROUP_LABELS[g.id][1])}</span><span className="num" dir="ltr" style={{ color: RED }}>−{m(g.cashOut)}</span></div>}
              </div>
            ))}
            {!shift.groups.length && <p className="py-1 text-xs" style={{ color: MUTED }}>{tr("لا حركات نقدية في هذه الوردية.", "No cash movements this shift.")}</p>}
            <div className="mt-2 flex items-baseline justify-between border-t pt-2" style={{ borderColor: LINE }}>
              <span className="font-bold">{tr("المفروض في الصندوق", "Expected in the drawer")}</span>
              <span className="text-xl font-bold"><span className="num" dir="ltr">{m(shift.expected)}</span> <span className="cur-code text-sm font-bold opacity-90">{ctx.currency}</span></span>
            </div>
            <p className="mt-1 text-xs" style={{ color: MUTED }}>{tr("فواتير البيع في الوردية", "Sales this shift")}: <span className="num" dir="ltr">{shift.salesCount}</span></p>
            {totals && !totals.reconciles && <p className="mt-1 text-xs" style={{ color: RED }}>{tr("تحذير: الملخص لا يطابق الرصيد؛ حدّث الشاشة.", "Warning: the summary doesn't match the balance; refresh.")}</p>}
          </div>

          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold">{tr("كم في الدرج فعلاً؟", "How much is in the drawer?")}</span>
            {denoms.length > 0 && (
              <button type="button" className="btn btn-soft !min-h-9 text-sm" aria-pressed={byNotes} onClick={() => setByNotes((v) => !v)}>
                <Calculator className="h-4 w-4" />{byNotes ? tr("كتابة المبلغ", "Type the amount") : tr("عدّ بالأوراق", "Count by notes")}
              </button>
            )}
          </div>
          {byNotes ? (
            <div className="grid grid-cols-2 gap-2">
              {denoms.map((d) => (
                <label key={d} className="flex items-center gap-2 rounded-xl border px-3 py-2" style={{ borderColor: LINE }}>
                  <span className="num w-14 font-bold" dir="ltr">{d.toLocaleString("en")}</span>
                  <span className="text-xs" style={{ color: MUTED }}>×</span>
                  <input className="field num !min-h-9 !px-2 text-center" inputMode="numeric" dir="ltr" aria-label={tr(`عدد أوراق ${d}`, `Number of ${d} notes`)}
                    value={notes[d] ? String(notes[d]) : ""} placeholder="0"
                    onChange={(e) => { const n = Number(e.target.value.replace(/[^0-9]/g, "")); setNotes((s) => ({ ...s, [d]: Number.isSafeInteger(n) ? n : 0 })); }} />
                </label>
              ))}
            </div>
          ) : (
            <input className="field num text-lg" inputMode="decimal" dir="ltr" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)}
              aria-label={tr("المبلغ المعدود", "Counted amount")} />
          )}

          {verdict && (
            <div className="rounded-xl px-3 py-2 text-sm font-semibold" style={{
              background: verdict.kind === "exact" ? "var(--p-green-soft, #E3F7EF)" : verdict.kind === "short" ? "var(--p-red-soft, #FDE8EA)" : "var(--p-royal-soft, #E8F1FD)",
              color: verdict.kind === "exact" ? GREEN : verdict.kind === "short" ? RED : "var(--p-royal, #1769E0)",
            }}>
              {verdict.kind === "exact" ? tr("مطابق تماماً", "Matches exactly")
                : verdict.kind === "short" ? <>{tr("عجز", "Short by")} <span className="num" dir="ltr">{m(-verdict.difference)}</span> {ctx.currency}</>
                : <>{tr("زيادة", "Over by")} <span className="num" dir="ltr">{m(verdict.difference)}</span> {ctx.currency}</>}
              {byNotes && counted !== null && <span className="ms-2 font-normal opacity-80">({tr("المجموع", "Total")} <span className="num" dir="ltr">{m(counted)}</span>)</span>}
            </div>
          )}

          <input className="field" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)}
            placeholder={verdict && verdict.kind !== "exact" ? tr("سبب الفرق (مستحسن)", "Reason for the difference (recommended)") : tr("ملاحظة (اختياري)", "Note (optional)")} />

          <button type="button" className="btn btn-primary w-full" disabled={busy || counted === null} onClick={() => void submit()}>
            {busy ? tr("جارٍ التسجيل…", "Recording…") : tr("إغلاق الصندوق", "Close the till")}
          </button>
          <p className="text-center text-xs leading-5" style={{ color: MUTED }}>
            {tr("أي عجز أو زيادة يُسجَّل في حساب «فروقات الصندوق» باسمك، ويبدأ الصندوق بالمبلغ المعدود.", "Any shortage or overage is recorded under “cash over/short” in your name, and the drawer restarts at the counted amount.")}
          </p>
        </div>
      )}
    </Sheet>
  );
}
