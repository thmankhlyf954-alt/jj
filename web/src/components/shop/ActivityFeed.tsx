"use client";
// «سجل العمليات» inside the notifications sheet: every past operation, newest first, with paging.
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { ACTIVITY_LABEL, canCancel, fetchActivity, type Activity, type ActivityKind } from "@/lib/activity";
import { cancelOperation } from "@/lib/shop";
import { usdCents } from "@/lib/cash-book";
import type { ShopContext } from "@/lib/shop";
import { useLang, useTr } from "@/components/premium/i18n";
import { Money } from "@/components/premium/fx";
import { Icon3D, type Icon3DName, type Icon3DTone } from "@/components/premium/Icon3D";
import { PendingOps } from "./PendingOps";
import type { OutboxItem } from "@/lib/outbox";

const ICON: Record<ActivityKind, { icon: Icon3DName; tile: Icon3DTone }> = {
  sale: { icon: "sales", tile: "green" }, purchase: { icon: "purchases", tile: "blue" }, return: { icon: "invoice", tile: "orange" },
  received: { icon: "wallet", tile: "green" }, paid: { icon: "wallet", tile: "red" }, expense: { icon: "expenses", tile: "red" }, stock: { icon: "inventory", tile: "purple" },
};

/** What a cancel does, shown before the confirm tap. */
const EFFECT: Partial<Record<ActivityKind, [string, string]>> = {
  sale: ["ترجع البضاعة للمخزون، ويُخصم الدين أولاً ثم يُعاد الباقي من الصندوق.", "Goods go back to stock; the debt is cleared first, the rest refunded from the cash box."],
  purchase: ["تخرج البضاعة من المخزون، ويرجع المدفوع إلى الصندوق.", "Goods leave stock; what was paid returns to the cash box."],
  received: ["يرجع الدين على الزبون ويخرج المبلغ من الصندوق.", "The customer owes it again; the amount leaves the cash box."],
  paid: ["يرجع الدين للمورد ويعود المبلغ إلى الصندوق.", "The supplier is owed it again; the amount returns to the cash box."],
  expense: ["يُلغى المصروف ويرجع مبلغه إلى الصندوق.", "The expense is cancelled and its amount returns to the cash box."],
};
const DONE: Record<ActivityKind, [string, string]> = {
  sale: ["تم إلغاء البيع", "Sale cancelled"], purchase: ["تم إلغاء الشراء", "Purchase cancelled"],
  received: ["تم إلغاء الدفعة", "Payment cancelled"], paid: ["تم إلغاء الدفعة", "Payment cancelled"],
  expense: ["تم إلغاء المصروف", "Expense cancelled"], return: ["تم", "Done"], stock: ["تم", "Done"],
};

function when(at: string, lang: "ar" | "en") {
  const d = new Date(at);
  return d.toLocaleString(lang === "ar" ? "ar-SY-u-nu-latn" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/**
 * canCancelOps: owner/admin only (the button is a convenience; the server checks the role again).
 * onChanged: called after a cancel so balances and today's figures reload.
 */
export function ActivityFeed({ ctx, canCancelOps = false, notify, onChanged, pending = [] }: {
  /** Operations kept on this device, listed first with a «بانتظار الإرسال» mark. */
  pending?: OutboxItem[];
  ctx: ShopContext; canCancelOps?: boolean; notify?: (type: "ok" | "err", text: string) => void; onChanged?: () => void;
}) {
  const tr = useTr();
  const lang = useLang();
  const [items, setItems] = useState<Activity[]>([]);
  const [busy, setBusy] = useState(true);
  const [more, setMore] = useState(true);
  const [error, setError] = useState("");
  const [savedCopy, setSavedCopy] = useState(false);
  const load = useCallback(async (before: string | null) => {
    setBusy(true); setError("");
    try {
      const page = await fetchActivity(supabase, ctx.orgId, before, 40, before ? undefined : setSavedCopy);
      setItems((cur) => (before ? [...cur, ...page] : page));
      setMore(page.length === 40);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  }, [ctx.orgId]);
  useEffect(() => { void load(null); }, [load]);
  // Two taps: «إلغاء» then «تأكيد الإلغاء», so a cancel is never one accidental touch.
  const [asking, setAsking] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  async function cancel(a: Activity) {
    if (!a.id || !canCancel(a) || (a.kind !== "sale" && a.kind !== "expense" && a.kind !== "purchase" && a.kind !== "received" && a.kind !== "paid")) return;
    setCancelling(a.id);
    try {
      await cancelOperation(supabase, ctx, a.kind, a.id);
      setItems((cur) => cur.map((x) => (x.id === a.id ? { ...x, voided: true } : x)));
      notify?.("ok", tr(...DONE[a.kind]));
      onChanged?.();
      void load(null);
    } catch (e) { notify?.("err", e instanceof Error ? e.message : String(e)); }
    setCancelling(null); setAsking(null);
  }

  // Dollar equivalent at the rate saved with the operation (shop currency only).
  const usd = (a: Activity) => (a.currency === ctx.currency && a.currency !== "USD" ? usdCents(a.amountMinor, a.fxRate, ctx.decimals) : null);
  return (
    <div>
      {savedCopy && !error && <p className="mb-2 rounded-xl bg-[var(--warn-soft,#FFF4E5)] p-3 text-[13px]">{tr("دون إنترنت: آخر نسخة محفوظة على الجهاز.", "Offline: the last copy saved on this device.")}</p>}
      {pending.length > 0 && <div className="mb-3"><PendingOps ctx={ctx} items={pending} /></div>}
      {error && <p className="mb-2 rounded-xl bg-[var(--warn-soft,#FFF4E5)] p-3 text-[13px]">{tr("تعذر تحميل السجل. تحقق من الإنترنت.", "Could not load the history. Check the internet.")} <button type="button" className="ms-1 min-h-9 px-2 font-bold underline" onClick={() => void load(null)}>{tr("أعد المحاولة", "Try again")}</button></p>}
      {!busy && !items.length && !error && !pending.length && <p className="py-8 text-center text-sm text-[var(--p-muted)]">{tr("لا عمليات بعد.", "No operations yet.")}</p>}
      <ul className="space-y-1">
        {items.map((a, i) => (
          <li key={`${a.at}-${a.kind}-${i}`} className={`rounded-2xl px-2 py-2 hover:bg-[var(--p-surface-2,#F2F4F8)] ${a.voided ? "opacity-60" : ""}`}>
            <div className="flex items-center gap-3">
            <Icon3D name={ICON[a.kind].icon} tile={ICON[a.kind].tile} size={36} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-bold">{tr(...ACTIVITY_LABEL[a.kind])}{a.ref ? <span className="num mx-1.5 text-[12px] font-semibold text-[var(--p-muted)]" dir="ltr">{a.ref}</span> : null}{a.voided && <span className="ms-1 rounded-full bg-[var(--p-red-soft)] px-2 py-0.5 text-[11px] font-bold text-[var(--p-red)]">{tr("ملغاة", "Cancelled")}</span>}</span>
              <span className="block truncate text-[12px] text-[var(--p-muted)]">{a.party ? `${a.party} · ` : ""}{when(a.at, lang)}</span>
            </span>
            <span className="shrink-0 text-end">
              {/* The dollar value at the operation's own rate when it was saved; otherwise today's. */}
              <Money ctx={ctx} minor={a.amountMinor} currency={a.currency} className="block text-[14px] font-extrabold" subClassName="!text-[10.5px] !font-bold"
                equiv={usd(a) !== null ? { minor: usd(a)!, currency: "USD", decimals: 2 } : undefined} />
              {a.paidMinor !== null && a.paidMinor < a.amountMinor && (a.kind === "sale" || a.kind === "purchase") && (
                <span className="block text-[10.5px] font-bold text-[#9a6b0b]">{tr("دَين", "On credit")} <Money ctx={ctx} minor={a.amountMinor - a.paidMinor} currency={a.currency} code={false} inline subClassName="!text-[10px]" /></span>
              )}
            </span>
            </div>
            {canCancelOps && canCancel(a) && (
              asking === a.id ? (
                <div className="mt-2 flex items-center gap-2 rounded-xl bg-[var(--p-red-soft)] p-2">
                  <span className="min-w-0 flex-1 text-[12.5px] leading-5">
                    {EFFECT[a.kind] ? tr(...EFFECT[a.kind]!) : null}
                  </span>
                  <button type="button" className="btn !min-h-9 shrink-0 !bg-[var(--p-red)] !px-3 text-[13px] !text-white" disabled={cancelling === a.id} onClick={() => void cancel(a)}>{cancelling === a.id ? "…" : tr("تأكيد الإلغاء", "Confirm")}</button>
                  <button type="button" className="btn btn-soft !min-h-9 shrink-0 !px-3 text-[13px]" disabled={cancelling === a.id} onClick={() => setAsking(null)}>{tr("تراجع", "Keep")}</button>
                </div>
              ) : (
                <div className="mt-1 flex justify-end">
                  <button type="button" className="rounded-lg px-2 py-1 text-[12.5px] font-bold text-[var(--p-red)]" onClick={() => setAsking(a.id)} aria-label={tr(`إلغاء ${ACTIVITY_LABEL[a.kind][0]} ${a.ref ?? ""}`, `Cancel ${ACTIVITY_LABEL[a.kind][1]} ${a.ref ?? ""}`)}>{tr("إلغاء", "Cancel")}</button>
                </div>
              )
            )}
          </li>
        ))}
      </ul>
      {more && items.length > 0 && (
        <button type="button" disabled={busy} className="btn btn-soft mt-3 w-full" onClick={() => void load(items[items.length - 1].at)}>{busy ? "…" : tr("عرض الأقدم", "Show older")}</button>
      )}
      {busy && !items.length && <p className="py-6 text-center text-sm text-[var(--p-muted)]">{tr("جارِ التحميل…", "Loading…")}</p>}
    </div>
  );
}
