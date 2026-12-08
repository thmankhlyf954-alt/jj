"use client";
// مرتجع مبيعات: choose what comes back from a posted sale, see the exact value the ledger will
// get, and settle it — lower the customer's debt first and refund the rest in cash, or refund all.
import { useEffect, useMemo, useRef, useState } from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { parseMinor } from "@/lib/money";
import { dualText, Money, useDual } from "@/components/premium/fx";
import { qtyText } from "@/lib/share";
import { loadPurchaseReturnContext, loadReturnContext, recordPurchaseReturn, recordSalesReturn, type ShopContext } from "@/lib/shop";
import {
  hasReturnable, previewReturn, selectAll, splitRefund,
  type RefundMode, type ReturnContext, type ReturnSelection,
} from "@/lib/returns";
import { useTr } from "@/components/premium/i18n";
import { Sheet, type Notify } from "./ShopScreens";

const MUTED = "var(--p-muted, var(--muted))";
const LINE = "var(--p-line, var(--line))";
const GREEN = "var(--p-green, #18B879)";
const GOLD_TEXT = "#9a6b0b";
const STEP = 1000n;

/** Sales returns: up to the cashier. Purchase returns (money back from a supplier): owner, admin, accountant. */
export function canReturn(ctx: ShopContext, kind: "sales" | "purchase" = "sales"): boolean {
  return (kind === "purchase" ? ["owner", "admin", "accountant"] : ["owner", "admin", "accountant", "cashier"]).includes(ctx.role);
}

function QtyField({ value, max, onChange, label }: { value: bigint; max: bigint; onChange: (v: bigint) => void; label: string }) {
  const tr = useTr();
  const [text, setText] = useState(value ? qtyText(value) : "");
  // Follow outside changes (+/−, "return all") without rewriting what is being typed ("1." stays).
  useEffect(() => {
    setText((t) => {
      try { if (t.trim() && parseMinor(t, 3) === value) return t; } catch { /* replace */ }
      return value ? qtyText(value) : "";
    });
  }, [value]);
  const commit = (raw: string) => {
    setText(raw);
    if (!raw.trim()) { onChange(0n); return; }
    try {
      const q = parseMinor(raw, 3);
      if (q >= 0n) onChange(q > max ? max : q);
    } catch { /* keep typing */ }
  };
  return (
    <div className="flex items-center gap-1.5">
      <button type="button" className="btn btn-soft !min-h-9 !px-2" aria-label={tr(`إنقاص ${label}`, `Less ${label}`)}
        disabled={value <= 0n} onClick={() => onChange(value - STEP < 0n ? 0n : value - STEP)}><Minus className="h-4 w-4" /></button>
      <input className="field num !w-20 !px-2 text-center" inputMode="decimal" dir="ltr" aria-label={tr(`الكمية المرتجعة من ${label}`, `Returned quantity of ${label}`)}
        value={text} placeholder="0" onChange={(e) => commit(e.target.value)} onBlur={() => setText(value ? qtyText(value) : "")} />
      <button type="button" className="btn btn-soft !min-h-9 !px-2" aria-label={tr(`زيادة ${label}`, `More ${label}`)}
        disabled={value >= max} onClick={() => onChange(value + STEP > max ? max : value + STEP)}><Plus className="h-4 w-4" /></button>
    </div>
  );
}

export function ReturnSheet({ ctx, notify, invoiceId, kind = "sales", onClose, onDone }: {
  ctx: ShopContext; notify: Notify; invoiceId: string; kind?: "sales" | "purchase"; onClose: () => void; onDone: (number: string) => void;
}) {
  const purchase = kind === "purchase";
  const tr = useTr();
  const [rc, setRc] = useState<ReturnContext | null>(null);
  const [failed, setFailed] = useState(false);
  const [sel, setSel] = useState<ReturnSelection>({});
  const [mode, setMode] = useState<RefundMode>("credit_first");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);

  useEffect(() => {
    let live = true;
    (purchase ? loadPurchaseReturnContext(supabase, invoiceId) : loadReturnContext(supabase, invoiceId))
      .then((c) => { if (live) setRc(c); })
      .catch((e: unknown) => { if (live) { setFailed(true); notifyRef.current("err", e instanceof Error ? e.message : String(e)); } });
    return () => { live = false; };
  }, [invoiceId, purchase]);

  const preview = useMemo(() => {
    if (!rc) return null;
    try { return previewReturn(rc, sel); } catch { return null; }
  }, [rc, sel]);
  const split = rc && preview ? splitRefund(preview.total, rc, mode) : { refund: 0n, credit: 0n };
  const dual = useDual(ctx);
  const m = (v: bigint) => dualText(ctx, dual, v);

  const submit = async () => {
    if (!rc || !preview || preview.total <= 0n || busy) return;
    setBusy(true);
    try {
      const r = purchase ? await recordPurchaseReturn(supabase, ctx, rc, sel, mode, reason) : await recordSalesReturn(supabase, ctx, rc, sel, mode, reason);
      const parts = [
        r.refund > 0n ? (purchase ? tr(`استلمت من المورد نقداً ${m(r.refund)}`, `received ${m(r.refund)} in cash from the supplier`) : tr(`رُدّ نقداً ${m(r.refund)}`, `refunded ${m(r.refund)} in cash`)) : "",
        r.credit > 0n ? (purchase ? tr(`خُصم من دين المورد ${m(r.credit)}`, `${m(r.credit)} taken off what you owe the supplier`) : tr(`خُصم من الدين ${m(r.credit)}`, `${m(r.credit)} taken off the debt`)) : "",
      ].filter(Boolean).join(tr("، ", ", "));
      notify("ok", r.replayed
        ? tr(`المرتجع ${r.number} مسجّل من قبل، لم يتكرر.`, `Return ${r.number} was already recorded; nothing was repeated.`)
        : tr(`سُجّل المرتجع ${r.number}: ${parts}`, `Return ${r.number} recorded: ${parts}`));
      onDone(r.number);
    } catch (e) {
      notify("err", e instanceof Error ? e.message : tr("لم يُسجَّل المرتجع", "The return was not recorded"));
    } finally { setBusy(false); }
  };

  const title = rc
    ? (purchase ? tr(`إرجاع بضاعة للمورد من ${rc.number}`, `Return to supplier from ${rc.number}`) : tr(`مرتجع من الفاتورة ${rc.number}`, `Return from ${rc.number}`))
    : purchase ? tr("مرتجع مشتريات", "Purchase return") : tr("مرتجع مبيعات", "Sales return");

  return (
    <Sheet title={title} onClose={onClose}>
      {!rc && !failed ? (
        <div className="tile space-y-3 p-4" role="status" aria-busy="true">
          {[0, 1, 2].map((i) => <span key={i} className="block h-10 animate-pulse rounded-md" style={{ background: LINE }} />)}
        </div>
      ) : !rc ? (
        <div className="tile px-6 py-8 text-center"><p className="font-semibold">{tr("تعذر تحميل الفاتورة", "Couldn't load the invoice")}</p></div>
      ) : !hasReturnable(rc) ? (
        <div className="tile flex flex-col items-center gap-2 px-6 py-8 text-center">
          <RotateCcw className="h-8 w-8" style={{ color: MUTED }} aria-hidden />
          <p className="font-semibold">{tr("أُرجعت كل أصناف هذه الفاتورة", "Everything on this invoice was already returned")}</p>
          {rc.returned > 0n && <p className="text-sm" style={{ color: MUTED }}>{tr("قيمة المرتجع", "Returned value")}: <Money ctx={ctx} minor={rc.returned} inline /></p>}
        </div>
      ) : (
        <div className="space-y-3 pb-2">
          <div className="flex items-center justify-between">
            <p className="text-sm" style={{ color: MUTED }}>{purchase ? tr("اختر الكمية التي ترجعها للمورد", "Choose what goes back to the supplier") : tr("اختر الكمية التي أعادها الزبون", "Choose what the customer brought back")}</p>
            <button type="button" className="btn btn-soft !min-h-9 text-sm" onClick={() => setSel(selectAll(rc))}>{tr("إرجاع الكل", "Return all")}</button>
          </div>
          {rc.returned > 0n && (
            <p className="rounded-lg px-3 py-2 text-xs" style={{ background: "var(--p-gold-soft, #FCF3DF)", color: GOLD_TEXT }}>
              {tr("سبق إرجاع جزء من هذه الفاتورة بقيمة", "Part of this invoice was already returned, worth")} <Money ctx={ctx} minor={rc.returned} inline />
            </p>
          )}
          <ul className="divide-y rounded-xl border" style={{ borderColor: LINE }}>
            {rc.lines.map((l) => {
              const q = sel[l.invoiceLineId] ?? 0n;
              const done = l.qtyLeft <= 0n;
              return (
                <li key={l.invoiceLineId} className="flex items-center gap-3 px-3 py-2.5" style={{ borderColor: LINE, opacity: done ? 0.55 : 1 }}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{l.name}</span>
                    <span className="block text-xs" style={{ color: MUTED }}>
                      {tr("المباع", "Sold")} <span className="num" dir="ltr">{qtyText(l.qtySold)}</span>
                      {" · "}{tr("يمكن إرجاع", "Returnable")} <span className="num" dir="ltr">{qtyText(l.qtyLeft)}</span>
                      {" · "}<Money ctx={ctx} minor={l.unitMinor} code={false} inline />
                    </span>
                  </span>
                  {done ? <span className="text-xs font-semibold" style={{ color: MUTED }}>{tr("مُرجع", "Returned")}</span>
                    : <QtyField label={l.name} value={q} max={l.qtyLeft} onChange={(v) => setSel((s) => ({ ...s, [l.invoiceLineId]: v }))} />}
                </li>
              );
            })}
          </ul>

          {rc.hasContact && (
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={tr("طريقة الرد", "How to settle")}>
              {(purchase
                ? [["credit_first", "خصم من دين المورد أولاً", "Off what I owe first"], ["cash", "استلام المبلغ نقداً", "Take it in cash"]] as const
                : [["credit_first", "خصم من الدين أولاً", "Take off the debt first"], ["cash", "رد المبلغ نقداً", "Refund in cash"]] as const).map(([k, ar, en]) => (
                <button key={k} type="button" role="radio" aria-checked={mode === k} onClick={() => setMode(k)}
                  className="chip border px-3 py-2 text-sm font-semibold"
                  style={mode === k ? { background: "var(--p-royal, #1769E0)", borderColor: "var(--p-royal, #1769E0)", color: "#fff" } : { borderColor: LINE }}>
                  {tr(ar, en)}
                </button>
              ))}
            </div>
          )}

          <label className="block">
            <span className="mb-1 block text-sm font-semibold">{tr("سبب الإرجاع (اختياري)", "Reason (optional)")}</span>
            <input className="field" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={tr("مثلاً: تالف، مقاس غير مناسب", "e.g. damaged, wrong size")} />
          </label>

          <div className="space-y-1 rounded-xl border p-3 text-sm" style={{ borderColor: LINE }}>
            {preview && preview.tax > 0n && (
              <div className="flex justify-between"><span style={{ color: MUTED }}>{tr("منها ضريبة", "Of which tax")}</span><Money ctx={ctx} minor={preview.tax} code={false} inline /></div>
            )}
            <div className="flex justify-between text-base font-bold"><span>{tr("قيمة المرتجع", "Return value")}</span><Money ctx={ctx} minor={preview?.total ?? 0n} className="text-end" /></div>
            {split.credit > 0n && <div className="flex justify-between font-semibold" style={{ color: GOLD_TEXT }}><span>{purchase ? tr("يُخصم مما عليك للمورد", "Off what you owe the supplier") : tr("يُخصم من دين الزبون", "Off the customer's debt")}</span><Money ctx={ctx} minor={split.credit} code={false} className="text-end" /></div>}
            {split.refund > 0n && <div className="flex justify-between font-semibold" style={{ color: GREEN }}><span>{purchase ? tr("تستلمه نقداً في الصندوق", "Cash into the till") : tr("يُرَدّ نقداً من الصندوق", "Cash back from the till")}</span><Money ctx={ctx} minor={split.refund} code={false} className="text-end" /></div>}
          </div>

          <button type="button" className="btn btn-primary w-full" disabled={busy || !preview || preview.total <= 0n} onClick={() => void submit()}>
            <RotateCcw className="h-4 w-4" />{busy ? tr("جارٍ التسجيل…", "Recording…") : tr("تسجيل المرتجع", "Record return")}
          </button>
          <p className="text-center text-xs leading-5" style={{ color: MUTED }}>
            {tr("تعود الأصناف إلى المخزون بتكلفتها، ولا تُعدَّل الفاتورة الأصلية.", "Items go back to stock at their cost; the original invoice is not changed.")}
          </p>
        </div>
      )}
    </Sheet>
  );
}
