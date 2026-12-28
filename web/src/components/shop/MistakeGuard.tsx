"use client";
// The question asked before saving a number that looks like a slip. Nothing is changed here: the
// shopkeeper goes back to it, or says it is right and the same save goes on.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ShieldAlert } from "lucide-react";
import { formatMinor } from "@/lib/money";
import { qtyText } from "@/lib/share";
import type { GuardWarning } from "@/lib/mistake-guard";
import { useBackLayer } from "@/lib/use-back-layer";
import { useTr, type Tr } from "@/components/premium/i18n";

/** Answers given since the app was opened, so the same figure is not asked about twice. */
const answered = new Set<string>();
/** A second tap meant for «بيع» must not land on «الرقم صحيح», nor one meant for that on what is under it. */
const SETTLE_MS = 700;

/**
 * ask(warnings, go): runs `go` at once when there is nothing (new) to say, otherwise shows the
 * question first. Show `view` next to the screen that asks.
 */
export function useMistakeGuard(shop: string, decimals: number, /** A cashier is warned of a loss without being told the cost. */ hideCost = false) {
  const [open, setOpen] = useState<{ list: GuardWarning[]; go: () => void } | null>(null);
  const ask = useCallback((warnings: GuardWarning[], go: () => void) => {
    const list = warnings.filter((w) => !answered.has(`${shop}|${w.key}`));
    if (list.length) setOpen({ list, go }); else go();
  }, [shop]);
  // For a moment after an answer an invisible cover takes a second tap of the same press.
  const [cover, setCover] = useState(false);
  useEffect(() => { if (!cover) return; const t = setTimeout(() => setCover(false), SETTLE_MS); return () => clearTimeout(t); }, [cover]);
  const close = () => { setOpen(null); setCover(true); };
  const view = typeof document === "undefined" ? null : open ? createPortal(
    <GuardDialog hideCost={hideCost} list={open.list} decimals={decimals} onBack={close}
      onRight={() => { for (const w of open.list) answered.add(`${shop}|${w.key}`); close(); open.go(); }} />, document.body)
    : cover ? createPortal(<div className="fixed inset-0 z-[70]" aria-hidden />, document.body) : null;
  return { ask, view };
}

function GuardDialog({ hideCost, list, decimals, onBack, onRight }: { hideCost: boolean; list: GuardWarning[]; decimals: number; onBack: () => void; onRight: () => void }) {
  const tr = useTr();
  const [ready, setReady] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const right = useRef<HTMLButtonElement>(null);
  useBackLayer(true, onBack);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => setReady(true), SETTLE_MS);
    back.current?.focus();
    return () => { clearTimeout(t); before?.focus?.({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    // Escape answers this question only; the sheet under it stays open with what was typed.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopImmediatePropagation(); onBack(); return; }
      if (e.key !== "Tab") return;
      // Tab moves between the two answers, never to the numbers behind them.
      e.preventDefault();
      (document.activeElement === back.current && right.current && !right.current.disabled ? right : back).current?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onBack]);
  const title = tr("لحظة، تأكد من الرقم", "Wait, check the number");
  return (
    <div className="sama premium !min-h-0" dir={tr("rtl", "ltr")}>
      <div className="fixed inset-0 z-[70] flex flex-col justify-end" role="alertdialog" aria-modal="true" aria-label={title}>
        <div className="sheet-backdrop absolute inset-0" aria-hidden />
        <div className="sheet relative mx-auto flex max-h-[85dvh] w-full max-w-xl flex-col px-4 pb-[max(env(safe-area-inset-bottom),16px)] pt-4">
          <h2 className="mb-3 flex items-center gap-2 text-lg font-bold"><ShieldAlert className="h-6 w-6 shrink-0 text-[var(--p-gold,#9a6b0b)]" aria-hidden />{title}</h2>
          <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto">
            {list.map((w) => <Finding key={w.key} hideCost={hideCost} w={w} decimals={decimals} tr={tr} />)}
          </ul>
          <div className="mt-4 space-y-2">
            <button ref={back} type="button" aria-disabled={!ready} onClick={() => { if (ready) onBack(); }} className="btn btn-primary w-full !min-h-12 text-base">{tr("أرجع وأصحّح", "Go back and fix")}</button>
            <button ref={right} type="button" onClick={onRight} disabled={!ready} className="btn btn-soft w-full !min-h-12">{tr("الرقم صحيح، احفظ", "It is right, save")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Finding({ hideCost, w, decimals, tr }: { hideCost: boolean; w: GuardWarning; decimals: number; tr: Tr }) {
  const t = { ...words(w, tr), ...(hideCost && w.rule === "below-cost" ? { usual: "" } : {}) };
  const num = (v: bigint, amount = false) => (!amount && (w.rule === "quantity" || w.rule === "new-quantity") ? qtyText(v) : formatMinor(v, decimals));
  return (
    <li className="tile p-3" data-guard={w.rule}>
      <p className="break-words font-bold">{w.name}</p>
      {t.typed && (
        <dl className="mt-1.5 grid grid-cols-2 gap-2">
          <div className="min-w-0"><dt className="text-[12.5px] text-[var(--p-muted)]">{t.typed}</dt><dd className="break-all text-[20px] font-extrabold text-[var(--p-red)]"><span className="num" dir="ltr">{num(w.typed)}</span></dd></div>
          {t.usual && <div className="min-w-0"><dt className="text-[12.5px] text-[var(--p-muted)]">{t.usual}</dt><dd className="break-all text-[20px] font-extrabold"><span className="num" dir="ltr">{num(w.usual, true)}</span></dd></div>}
        </dl>
      )}
      <p className="mt-1.5 text-[14px] leading-6">{t.why}</p>
    </li>
  );
}

function words(w: GuardWarning, tr: Tr): { typed: string; usual: string; why: string } {
  const wrote = tr("كتبت", "You typed");
  const zero = (more: boolean) => w.zeros === 1 ? (more ? tr("يبدو أن فيه صفراً زائداً.", "It looks like one zero too many.") : tr("يبدو أن فيه صفراً ناقصاً.", "It looks like a zero is missing."))
    : w.zeros === 2 ? (more ? tr("فيه صفران زائدان. هل كتبته بالليرة القديمة؟", "Two zeros too many. Is it in the old lira?") : tr("فيه صفران ناقصان. تأكد منه.", "Two zeros are missing. Check it."))
      : more ? tr("أعلى بكثير من السعر المحفوظ.", "Much higher than the saved price.") : tr("أقل بكثير من السعر المحفوظ.", "Much lower than the saved price.");
  switch (w.rule) {
    case "price-high": return { typed: wrote, usual: tr("سعر البيع المحفوظ", "Saved selling price"), why: zero(true) };
    case "price-low": return { typed: wrote, usual: tr("سعر البيع المحفوظ", "Saved selling price"), why: zero(false) };
    case "cost-high": return { typed: wrote, usual: tr("سعر الشراء المحفوظ", "Saved cost price"), why: w.carton ? tr(`هل هذا سعر الكرتونة (${w.carton})؟ المطلوب هنا سعر القطعة.`, `Is this the carton price (${w.carton})? The piece price goes here.`) : zero(true) };
    case "cost-low": return { typed: wrote, usual: tr("سعر الشراء المحفوظ", "Saved cost price"), why: w.carton ? tr(`هل هذا سعر القطعة؟ المطلوب هنا سعر الكرتونة (${w.carton}).`, `Is this the piece price? The carton price (${w.carton}) goes here.`) : zero(false) };
    case "below-cost": return { typed: tr("سعر البيع", "Selling price"), usual: tr("سعر الشراء", "Cost price"), why: tr("تبيع بأقل مما اشتريت، فتخسر.", "You are selling for less than you paid.") };
    case "cost-above-price": return { typed: tr("سعر الشراء", "Cost price"), usual: tr("سعر بيعك", "Your selling price"), why: tr("تشتري بأعلى مما تبيع. إن كان صحيحاً فارفع سعر البيع.", "You are buying above your selling price. If it is right, raise the selling price.") };
    case "margin": return { typed: tr("سعر البيع", "Selling price"), usual: tr("سعر الشراء", "Cost price"), why: tr("البيع عشرة أضعاف الشراء أو أكثر. تأكد من الأصفار.", "Selling at ten times the cost or more. Check the zeros.") };
    case "quantity": return { typed: tr("العدد", "Quantity"), usual: "", why: tr("عدد كبير في بيع واحد. تأكد أنك لم تكتب السعر أو الباركود مكان العدد.", "A large quantity for one sale. Check that it is not the price or the barcode.") };
    case "new-quantity": return { typed: tr("العدد", "Quantity"), usual: tr("مجموع السطر", "Line total"), why: tr("صنف جديد وعدده عشرة أو أكثر. هل بعت هذا العدد فعلاً؟", "A new item, ten pieces or more. Did you really sell that many?") };
    case "same-item": return { typed: "", usual: "", why: tr("هذا الصنف مسجّل عندك. إن كان هو نفسه، فارجع وافتحه من المخزون حتى لا تنقسم كميته.", "This item is already saved. If it is the same one, go back and open it from the stock so its quantity is not split.") };
    case "same-name": return { typed: "", usual: "", why: tr("هذا الاسم مسجّل عندك. إن كان هو نفسه، فارجع واختره من القائمة حتى لا ينقسم حسابه.", "This name is already saved. If it is the same person, go back and choose it from the list so the account is not split.") };
  }
}
