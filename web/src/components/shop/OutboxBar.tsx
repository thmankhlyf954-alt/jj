"use client";
// Operations (sales, purchases, expenses, debt payments) saved on this device while offline: how many wait, which were refused and why.
import { useState } from "react";
import { CloudOff, RefreshCw } from "lucide-react";
import { Money } from "@/components/premium/fx";
import { describeItem, outboxSummary, refusedForItsDate, retryDated, retryFailed, type OutboxItem } from "@/lib/outbox";
import { todayISO, type ShopContext } from "@/lib/shop";
import { useTr } from "@/components/premium/i18n";

export function OutboxBar({ ctx, items, open, onToggle, onSync, onChange }: {
  ctx: ShopContext; items: OutboxItem[]; open: boolean; onToggle: () => void; onSync: () => void; onChange: (change: (current: OutboxItem[]) => OutboxItem[]) => void;
}) {
  const tr = useTr();
  const [confirm, setConfirm] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const stockRefused = items.some((x) => x.status === "failed" && /المخزون|stock/i.test(x.error ?? ""));
  const s = outboxSummary(items);
  return (
    <div className="mb-3 rounded-2xl border p-3 text-sm" style={{ borderColor: s.failed ? "var(--p-red, #E84B59)" : "var(--p-gold, #E3A008)", background: s.failed ? "var(--p-red-soft, #FDE8EA)" : "var(--p-gold-soft, #FCF3DF)" }}>
      <button type="button" className="flex w-full items-center gap-2 text-start" aria-expanded={open} onClick={onToggle}>
        <CloudOff className="h-5 w-5 shrink-0" aria-hidden />
        <span className="flex-1 font-semibold">
          {s.pending > 0 && tr(`${s.pending} عملية بانتظار الإرسال`, `${s.pending} operation(s) waiting to be sent`)}
          {s.pending > 0 && s.failed > 0 && " · "}
          {s.failed > 0 && tr(`${s.failed} مرفوض`, `${s.failed} refused`)}
        </span>
        <span className="text-xs underline">{open ? tr("إخفاء", "Hide") : tr("التفاصيل", "Details")}</span>
      </button>
      {open && (
        <div className="mt-2 space-y-2">
          {s.failed > 1 && (
            <div className="rounded-xl bg-white/70 p-2 text-xs">
              {stockRefused && <p className="mb-2 leading-5">{tr("رُفض البيع لأن المخزون المسجّل لا يكفي. إن كانت البضاعة موجودة فعلاً: سجّل استلامها من «المخزون»، ثم اضغط «أعد إرسال الكل».", "Refused because recorded stock is too low. If the goods really exist, record their purchase, then tap «Retry all».")}</p>}
              {confirmAll ? (
                <div className="flex items-center gap-2">
                  <span className="flex-1">{tr(`حذف ${s.failed} عملية مرفوضة نهائياً؟ لن تُسجَّل أبداً.`, `Delete ${s.failed} refused operations for good? They will never be recorded.`)}</span>
                  <button type="button" className="btn btn-soft !min-h-8 !px-2 text-xs" onClick={() => { onChange((cur) => cur.filter((i) => i.status !== "failed")); setConfirmAll(false); }}>{tr("احذف", "Delete")}</button>
                  <button type="button" className="btn btn-soft !min-h-8 !px-2 text-xs" onClick={() => setConfirmAll(false)}>{tr("لا", "No")}</button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <button type="button" className="btn btn-primary !min-h-9 flex-1 text-xs" onClick={() => onChange((cur) => cur.map((i) => (i.status === "failed" ? { ...i, status: "pending" as const, error: undefined } : i)))}>
                    <RefreshCw className="h-4 w-4" />{tr("أعد إرسال الكل", "Retry all")}
                  </button>
                  <button type="button" className="btn btn-soft !min-h-9 text-xs" onClick={() => setConfirmAll(true)}>{tr("احذف المرفوض كله", "Delete all refused")}</button>
                </div>
              )}
            </div>
          )}
          {items.map((x) => { const d = describeItem(x, tr); return (
            <div key={x.key} className="rounded-xl bg-white/70 p-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate">{d.title}</span>
                {d.amount && <Money ctx={ctx} minor={BigInt(d.amount)} code={false} className="shrink-0 text-end font-bold" subClassName="!text-[10.5px]" />}
              </div>
              <div className="text-xs opacity-80"><span className="num" dir="ltr">{x.date}</span>{x.error ? ` · ${x.error}` : ""}</div>
              {x.status === "failed" && (confirm === x.key ? (
                <div className="mt-1 flex gap-2 text-xs">
                  <span className="flex-1">{tr("حذفها يعني أن العملية لن تُسجَّل أبداً. متأكد؟", "Deleting means this operation is never recorded. Sure?")}</span>
                  <button type="button" className="btn btn-soft !min-h-8 !px-2 text-xs" onClick={() => { onChange((cur) => cur.filter((i) => i.key !== x.key)); setConfirm(null); }}>{tr("احذف", "Delete")}</button>
                  <button type="button" className="btn btn-soft !min-h-8 !px-2 text-xs" onClick={() => setConfirm(null)}>{tr("لا", "No")}</button>
                </div>
              ) : (
                <div className="mt-1 flex gap-2">
                  <button type="button" className="btn btn-soft !min-h-8 flex-1 text-xs" onClick={() => onChange((cur) => (refusedForItsDate(x) ? retryDated(cur, x.key, todayISO()) : retryFailed(cur, x.key)))}>{refusedForItsDate(x) ? tr("سجّلها بتاريخ اليوم", "Record it with today's date") : tr("أعد المحاولة", "Retry")}</button>
                  <button type="button" className="btn btn-soft !min-h-8 text-xs" onClick={() => setConfirm(x.key)}>{tr("حذف", "Delete")}</button>
                </div>
              ))}
            </div>
          ); })}
          {s.pending > 0 && (
            <button type="button" className="btn btn-soft w-full" onClick={onSync}><RefreshCw className="h-4 w-4" />{tr("أرسل الآن", "Send now")}</button>
          )}
        </div>
      )}
    </div>
  );
}
