"use client";
// «الصندوق»: today's box and the general box in the shop currency with their dollar equivalents,
// today's rate, and every past day with its own rate. Read-only; the books do the work.
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatMinor } from "@/lib/money";
import { formatRate } from "@/lib/fx";
import { loadCashBook, type ShopContext } from "@/lib/shop";
import { needsTodayRate, todayOf, type CashBook as Book, type CashDay } from "@/lib/cash-book";
import { otherOf, useDual, useFx } from "@/components/premium/fx";
import type { ReactNode } from "react";
import { useLang, useTr } from "@/components/premium/i18n";
import { dateText } from "./ShopBits";
import { PendingOps } from "./PendingOps";
import type { OutboxItem, QueuedTotals } from "@/lib/outbox";

const MUTED = "var(--p-muted, var(--muted))";
const GREEN = "var(--p-green, #18B879)";
const RED = "var(--p-red, #E84B59)";

function rateText(r: string | null): string {
  if (!r) return "—";
  try { return formatRate(r); } catch { return r; }
}

/** onRate: opens the rate editor (owner/admin/accountant); null hides the button. */
export function CashBook({ ctx, onRate, onTill = null, reloadKey = 0, queued = null, pending = [] }: {
  ctx: ShopContext; onRate: (() => void) | null;
  /** Operations waiting on this device: added to today's box and the general box, and listed. */
  queued?: QueuedTotals | null; pending?: OutboxItem[];
  /** Opens the till: counting the drawer, or the opening cash of a new box. */
  onTill?: (() => void) | null; reloadKey?: number;
}) {
  const tr = useTr();
  const lang = useLang();
  const { fx } = useFx(ctx.orgId);
  const dual = useDual(ctx);
  const [book, setBook] = useState<(Book & { offline?: boolean }) | null>(null);
  const [older, setOlder] = useState<CashDay[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setBusy(true); setFailed(false);
    try {
      const b = await loadCashBook(supabase, ctx);
      setBook(b); setOlder([]); setMore(b.days.length === 30);
    } catch { setFailed(true); }
    setBusy(false);
  }, [ctx]);
  // Reload when the rate changes on this device, or after an operation elsewhere in the app.
  useEffect(() => { void load(); }, [load, fx?.rate, reloadKey]);

  const loadOlder = async () => {
    const last = [...(book?.days ?? []), ...older].at(-1);
    if (!last) return;
    setBusy(true);
    try {
      const b = await loadCashBook(supabase, ctx, last.day);
      setOlder((cur) => [...cur, ...b.days]); setMore(b.days.length === 30);
    } catch { setFailed(true); }
    setBusy(false);
  };

  const m = (v: bigint) => formatMinor(v, book?.decimals ?? ctx.decimals);
  /**
   * The other currency of an amount: the dollar value saved with that day (a lira shop), or the
   * amount at today's rate (a dollar shop shows lira). null when no rate is known.
   */
  const eq = (v: bigint, savedUsd: bigint | null): string | null => {
    // A dollar shop's "dollar value" is the amount itself: it shows the lira value instead.
    if (savedUsd !== null && savedUsd !== undefined && (book?.currency ?? ctx.currency) !== "USD") return `$${formatMinor(savedUsd < 0n ? -savedUsd : savedUsd, 2)}`;
    const o = otherOf(ctx, dual, v < 0n ? -v : v);
    return o ? `${formatMinor(o.minor, o.decimals)} ${o.currency}` : null;
  };
  /** The small box under a figure with its value in the other currency. */
  const box = (text: string | null, neg = false): ReactNode => text === null ? null : (
    <span className="num mt-1 inline-block rounded-lg bg-[var(--p-surface-2,#F2F4F8)] px-2 py-0.5 text-[13px] font-bold" dir="ltr" style={{ color: MUTED }}>≈ {neg ? "−" : ""}{text}</span>
  );
  const today = book ? todayOf(book) : null;
  const past = [...(book?.days ?? []).filter((d) => d.day !== book?.today), ...older];
  const rateToday = book?.rate ?? null;
  const rateIsToday = !!book && !needsTodayRate(book.rateDate, book.today);

  const tillButton = onTill && (
    <button type="button" className="btn btn-soft w-full !min-h-12" onClick={onTill}>
      {tr("عدّ الصندوق · رصيد البداية", "Count the till · opening cash")}
    </button>
  );

  if (!book) {
    return (
      <div className="space-y-3">
      {tillButton}
      <div className="tile px-6 py-8 text-center" role="status" aria-busy={busy}>
        {failed ? (
          <>
            <p className="font-semibold">{tr("تعذر تحميل الصندوق", "Couldn't load the cash box")}</p>
            <button type="button" className="btn btn-soft mt-3" onClick={() => void load()}>{tr("أعد المحاولة", "Try again")}</button>
          </>
        ) : <span className="block h-24 animate-pulse rounded-xl" style={{ background: "var(--p-line, var(--line))" }} />}
      </div>
      </div>
    );
  }

  // Waiting operations count in the shop currency only; their dollar value is known once sent.
  const q = queued && book.currency === ctx.currency && queued.cash !== 0n ? queued : null;
  const cashIn = (today?.cashIn ?? 0n) + (q?.cashInToday ?? 0n);
  const cashOut = (today?.cashOut ?? 0n) + (q?.cashOutToday ?? 0n);
  const net = cashIn - cashOut;
  const netUsd = !q && today && today.inUsd !== null && today.outUsd !== null ? today.inUsd - today.outUsd : null;
  const closing = (today?.closing ?? past[0]?.closing ?? 0n) + (q?.cash ?? 0n);
  const closingUsd = !q && today ? today.closingUsd : null;

  return (
    <div className="space-y-3 pb-4">
      {tillButton}
      {book.offline && <p className="rounded-xl bg-[var(--warn-soft,#FFF4E5)] p-3 text-[13px]">{tr("دون إنترنت: آخر نسخة محفوظة على الجهاز، مع العمليات التي تنتظر الإرسال.", "Offline: the last copy saved on this device, with operations waiting to be sent.")}</p>}
      {book.currency !== "USD" && <div className="tile flex items-center gap-3 px-4 py-3">
        <span className="min-w-0 flex-1">
          <span className="block text-[13px]" style={{ color: MUTED }}>{tr("سعر اليوم", "Today's rate")}</span>
          <span className="num block text-lg font-extrabold" dir="ltr">1$ = {rateText(rateToday)} <span className="text-xs font-bold opacity-80">{book.currency}</span></span>
        </span>
        {onRate && (
          <button type="button" className={`btn !min-h-10 shrink-0 ${rateIsToday ? "btn-soft" : "btn-pome"}`} onClick={onRate}>
            {rateIsToday ? tr("تعديل", "Edit") : tr("اكتب سعر اليوم", "Set today's rate")}
          </button>
        )}
      </div>}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="tile px-4 py-4">
          <p className="text-[13px] font-bold" style={{ color: MUTED }}>{tr("صندوق اليوم", "Today's box")}</p>
          <p className="mt-1 text-2xl font-extrabold" style={{ color: net < 0n ? RED : undefined }}>
            <span className="num" dir="ltr">{net < 0n ? "−" : ""}{m(net < 0n ? -net : net)}</span> <span className="cur-code text-sm font-bold opacity-80">{book.currency}</span>
          </p>
          {box(eq(net, netUsd), net < 0n)}
          {(cashIn > 0n || cashOut > 0n) && (
            <div className="mt-2 flex justify-between text-[13px]">
              <span className="num" dir="ltr" style={{ color: GREEN, visibility: cashIn > 0n ? undefined : "hidden" }}>+{m(cashIn)}{eq(cashIn, !q ? today?.inUsd ?? null : null) ? ` · ${eq(cashIn, !q ? today?.inUsd ?? null : null)}` : ""}</span>
              <span className="num" dir="ltr" style={{ color: RED, visibility: cashOut > 0n ? undefined : "hidden" }}>−{m(cashOut)}{eq(cashOut, !q ? today?.outUsd ?? null : null) ? ` · ${eq(cashOut, !q ? today?.outUsd ?? null : null)}` : ""}</span>
            </div>
          )}
        </div>
        <div className="tile px-4 py-4">
          <p className="text-[13px] font-bold" style={{ color: MUTED }}>{tr("الصندوق العام", "General box")}</p>
          <p className="mt-1 text-2xl font-extrabold"><span className="num" dir="ltr">{m(closing)}</span> <span className="cur-code text-sm font-bold opacity-80">{book.currency}</span></p>
          <div>{box(eq(closing, closingUsd), closing < 0n)}</div>
        </div>
      </div>

      <PendingOps ctx={ctx} items={pending} cashOnly />

      {past.length > 0 && (
        <ul className="tile divide-y px-4 py-1" style={{ borderColor: "var(--p-line, var(--line))" }}>
          {past.map((d) => {
            const n = d.cashIn - d.cashOut;
            return (
              <li key={d.day} className="flex items-center gap-3 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-bold">{dateText(new Date(`${d.day}T12:00:00`), lang)}</span>
                  <span className="num block text-[12px]" dir="ltr" style={{ color: MUTED }}>1$ = {rateText(d.rate)}</span>
                </span>
                <span className="shrink-0 text-end">
                  <span className="num block text-[13px] font-bold" dir="ltr" style={{ color: n < 0n ? RED : n > 0n ? GREEN : MUTED }}>{n < 0n ? "−" : n > 0n ? "+" : ""}{m(n < 0n ? -n : n)}{n !== 0n && eq(n, d.inUsd !== null && d.outUsd !== null ? d.inUsd - d.outUsd : null) ? <span className="text-[11px]" style={{ color: MUTED }}> · {eq(n, d.inUsd !== null && d.outUsd !== null ? d.inUsd - d.outUsd : null)}</span> : null}</span>
                  <span className="num block text-[14px] font-extrabold" dir="ltr">{m(d.closing)}{eq(d.closing, d.closingUsd) ? <span className="text-[11px] font-bold" style={{ color: MUTED }}> · {eq(d.closing, d.closingUsd)}</span> : null}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {more && (
        <button type="button" disabled={busy} className="btn btn-soft w-full" onClick={() => void loadOlder()}>{busy ? "…" : tr("عرض الأقدم", "Show older")}</button>
      )}
    </div>
  );
}
