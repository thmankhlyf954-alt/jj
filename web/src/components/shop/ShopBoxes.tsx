"use client";

// «صناديق المحل»: the boxes as the owner sees the money, exact, from the ledger.
//   الصندوق — the cash; البضاعة — the goods on the shelf at cost; الأرباح — collected and still
//   in customers' debts (it comes in with each payment); العام — what the shop is worth.
// The last figures are kept on the device, so the card shows them offline (marked as such).

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, HandCoins, Landmark, Package, PiggyBank, RefreshCw, Wallet } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { listLinkedDebts, type ShopContext } from "@/lib/shop";
import { unbookedDifference } from "@/lib/linked-debt";
import { collectedPercent, netProfit, parseShopBoxes, revalueBoxes, type ShopBoxes } from "@/lib/shop-boxes";
import { Money, otherOf, symbolOf, useDual } from "@/components/premium/fx";
import { formatMinor } from "@/lib/money";
import { decimalsOf } from "@/lib/fx";
import { useTr } from "@/components/premium/i18n";
import type { Tab } from "@/components/premium/types";

// Per company and shop currency: a company kept in one currency may sell in another (0084).
const KEY = (org: string, cur: string) => `sama-boxes:${org}:${cur.toUpperCase()}`;

function readSaved(org: string, cur: string): { boxes: ShopBoxes; at: number } | null {
  try {
    const raw = localStorage.getItem(KEY(org, cur));
    if (!raw) return null;
    const o = JSON.parse(raw) as { data: unknown; at: number; fx?: string };
    return { boxes: revalueBoxes(parseShopBoxes(o.data), BigInt(o.fx ?? "0")), at: Number(o.at) || 0 };
  } catch { return null; }
}

/** One calm colour per box (light and dark): white small text on each has a contrast of 4.5 or more. */
const TONE = { stock: "#3876CC", profit: "#AD6400", cash: "#12855F", other: "#147F89", general: "#655DC4", debts: "#C0513A", loss: "#C23A58" };

export function ShopBoxesCard({ ctx, go, reloadKey }: { ctx: ShopContext; go: (t: Tab) => void; reloadKey: number }) {
  const tr = useTr();
  const [boxes, setBoxes] = useState<ShopBoxes | null>(() => readSaved(ctx.orgId, ctx.currency)?.boxes ?? null);
  const [savedAt, setSavedAt] = useState<number | null>(() => readSaved(ctx.orgId, ctx.currency)?.at ?? null);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"" | "offline" | "bad" | "error">("");

  // Another shop currency: show that currency's saved figures (as not fresh) until it loads.
  const [shownCur, setShownCur] = useState(ctx.currency);
  if (shownCur !== ctx.currency) {
    setShownCur(ctx.currency);
    const saved = readSaved(ctx.orgId, ctx.currency);
    setBoxes(saved?.boxes ?? null); setSavedAt(saved?.at ?? null); setFresh(false);
  }

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [{ data, error }, linked] = await Promise.all([
        supabase.rpc("get_shop_boxes", { p_org: ctx.orgId, p_currency: ctx.currency }),
        listLinkedDebts(supabase, ctx),
      ]);
      if (error) throw new Error(error.message);
      let b: ShopBoxes;
      let fx = 0n;
      // The ledger holds linked debts at their last booked value; the boxes show them at today's rate.
      try { b = parseShopBoxes(data); fx = unbookedDifference(linked, b.currency); b = revalueBoxes(b, fx); } catch { setFailed("bad"); setBusy(false); return; } // figures that do not add up
      setBoxes(b); setFresh(true); setFailed(""); setSavedAt(Date.now());
      try { localStorage.setItem(KEY(ctx.orgId, ctx.currency), JSON.stringify({ data, at: Date.now(), fx: fx.toString() })); } catch { /* storage full or blocked */ }
    } catch {
      // Keep the last good figures on screen (marked as not fresh); never show zeros instead.
      setFailed(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "error");
    }
    setBusy(false);
  }, [ctx]);
  useEffect(() => { void load(); }, [load, reloadKey]);

  const pct = boxes ? collectedPercent(boxes) : 0;
  const stale = !fresh && boxes !== null;
  const [open, setOpen] = useState(false);

  // One small tile per box, all of one size and one type size: the icon and the name, the amount,
  // its dollar value. Three to a row, and a shorter last row sits in the middle (on a computer:
  // five to a row). Tapping opens its screen.
  type Box = { key: string; label: string; icon: React.ReactNode; v: bigint; cur: string; bg: string; onClick: () => void; pct?: number; expanded?: boolean };
  const list: Box[] = boxes ? [
    { key: "stock", label: tr("البضاعة", "Goods"), icon: <Package className="h-3 w-3" />, v: boxes.stock, cur: boxes.currency, bg: TONE.stock, onClick: () => go("stock") },
    { key: "collected", label: boxes.profit < 0n ? tr("الخسارة", "Loss") : tr("ربح محصّل", "Collected"), icon: <PiggyBank className="h-3 w-3" />, v: boxes.collected, cur: boxes.currency,
      bg: boxes.profit < 0n ? TONE.loss : TONE.profit, onClick: () => go("reports"), pct },
    { key: "cash", label: boxes.cash < 0n ? tr("الصندوق (بالسالب)", "Cash (below zero)") : tr("الصندوق", "Cash"), icon: <Wallet className="h-3 w-3" />, v: boxes.cash, cur: boxes.currency,
      bg: boxes.cash < 0n ? TONE.loss : TONE.cash, onClick: () => go("cash") },
    // العام: what the shop is worth; tap for what it is made of.
    { key: "general", label: tr("العام", "Overall"), icon: <Landmark className="h-3 w-3" />, v: boxes.worth, cur: boxes.currency, bg: TONE.general, onClick: () => setOpen((o) => !o), expanded: open },
    ...boxes.otherCash.map((o) => ({ key: `cash-${o.currency}`, label: tr(`صندوق ${o.currency}`, `${o.currency} box`), icon: <Wallet className="h-3 w-3" />, v: o.minor, cur: o.currency,
      bg: o.minor < 0n ? TONE.loss : TONE.other, onClick: () => go("cash") })),
    { key: "pending", label: boxes.pending < 0n ? tr("خسارة في الديون", "Loss in debts") : tr("ربح في الديون", "Profit in debts"), icon: <HandCoins className="h-3 w-3" />, v: boxes.pending, cur: boxes.currency,
      bg: boxes.pending < 0n ? TONE.loss : TONE.debts, onClick: () => go("debts") },
  ] : [];
  const longest = Math.max(0, ...list.map((b) => formatMinor(b.v, b.cur.toUpperCase() === ctx.currency.toUpperCase() ? ctx.decimals : 2).length));
  const place = (i: number, n: number) => (n % 3 === 2 && i === n - 2 ? "col-start-2 lg:col-start-auto" : n % 3 === 1 && i === n - 1 ? "col-start-3 lg:col-start-auto" : "");

  return (
    <section className="min-w-0 space-y-1 lg:space-y-2" aria-labelledby="boxes-title" data-testid="shop-boxes">
      <div className="flex min-w-0 items-center justify-between gap-2 px-1">
        <h2 id="boxes-title" className="truncate text-[15px] font-extrabold">{tr("صناديق المحل", "Shop boxes")}</h2>
        <div className="flex shrink-0 items-center gap-2">
          {stale && savedAt && (
            <span className="text-[11px] text-[var(--p-muted)]">{failed ? tr("آخر أرقام محفوظة", "Last saved figures") : tr("يُحدَّث…", "Updating…")}</span>
          )}
          <button type="button" onClick={() => void load()} disabled={busy} aria-label={tr("تحديث الصناديق", "Refresh boxes")}
            className="grid h-8 w-8 place-items-center rounded-full border border-[var(--p-line)] text-[var(--p-muted)]">
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {!boxes ? (
        failed
          ? <p className="p-card px-3 py-3 text-center text-sm text-[var(--p-muted)]" role="status">
              {failed === "offline" ? tr("تظهر الصناديق عند الاتصال بالإنترنت.", "The boxes show when you are online.")
                : failed === "bad" ? tr("أرقام الصناديق لا تتطابق، فلم تُعرض. افتح «فحص البيانات» من الإعدادات.", "The box figures do not add up, so they are not shown. Open the data check in settings.")
                : tr("تعذر تحميل الصناديق. اضغط زر التحديث.", "Could not load the boxes. Tap refresh.")}
            </p>
          : <div className="grid grid-cols-6 gap-1.5 lg:grid-cols-5 lg:gap-2.5" aria-hidden>{[0, 1, 2, 3, 4].map((i) => <div key={i} className={`col-span-2 h-[60px] animate-pulse rounded-xl bg-[var(--p-surface-2,#F1F5F9)] lg:col-span-1 ${place(i, 5)}`} />)}</div>
      ) : (
        <>
          <div className="grid min-w-0 auto-rows-fr grid-cols-6 gap-1.5 lg:grid-cols-5 lg:gap-2.5">
            {list.map((b, i) => (
              <button type="button" key={b.key} data-box={b.key} onClick={b.onClick} aria-expanded={b.expanded}
                className={`col-span-2 flex min-w-0 flex-col justify-center rounded-xl px-1.5 py-1.5 text-start text-white transition active:scale-[0.98] lg:col-span-1 ${place(i, list.length)}`} style={{ background: b.bg }}>
                <span className="flex min-w-0 items-center gap-[3px] text-[10.5px] font-semibold leading-[14px]">
                  <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-white/15">{b.icon}</span>
                  <span className="min-w-0">{b.label}</span>
                  {b.expanded !== undefined && <ChevronDown className={`h-3 w-3 shrink-0 transition-transform ${b.expanded ? "rotate-180" : ""}`} aria-hidden />}
                  {b.pct !== undefined && <span className="num ms-auto text-[9px]" dir="ltr"><span className="sr-only">{tr("نسبة الربح المحصّل", "Share of profit collected")} </span>{b.pct}%</span>}
                </span>
                <TileAmount ctx={ctx} minor={b.v} currency={b.cur} longest={longest} />
              </button>
            ))}
          </div>
          {open && (
            <div className="min-w-0 overflow-hidden rounded-2xl text-white" style={{ background: TONE.general }} data-box="general-detail">
              <dl className="space-y-1 px-3.5 py-3 text-[12.5px]">
                <Line label={tr("الصندوق", "Cash")} sign="+" v={boxes.cash} ctx={ctx} cur={boxes.currency} />
                <Line label={tr("البضاعة", "Goods")} sign="+" v={boxes.stock} ctx={ctx} cur={boxes.currency} />
                <Line label={tr("الديون", "Debts")} sign="+" v={boxes.receivable} ctx={ctx} cur={boxes.currency} />
                <Line label={tr("عليك للموردين", "You owe suppliers")} sign="−" v={boxes.payable} ctx={ctx} cur={boxes.currency} />
                {boxes.other !== 0n && <Line label={tr("أخرى", "Other")} sign="+" v={boxes.other} ctx={ctx} cur={boxes.currency} />}
                <Line label={tr("الربح بعد المصروفات", "Profit after expenses")} sign="" v={netProfit(boxes)} ctx={ctx} cur={boxes.currency} />
                {boxes.otherCash.length > 0 && (
                  <p className="pt-1 text-[11px] text-white/80">{tr(`بعملة المحل (${boxes.currency}). صناديق ${boxes.otherCash.map((o) => o.currency).join("، ")} لا تدخل هذا المجموع.`, `In the shop's currency (${boxes.currency}). ${boxes.otherCash.map((o) => o.currency).join(", ")} boxes are not in this total.`)}</p>
                )}
              </dl>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Line({ label, sign, v, ctx, cur }: { label: string; sign: string; v: bigint; ctx: ShopContext; cur: string }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 border-t border-white/15 pt-1">
      <dt className="min-w-0 truncate text-white/85">{label}</dt>
      <dd className="num shrink-0 font-bold" dir="ltr">{sign} <Money ctx={ctx} minor={v} currency={cur} code={cur !== ctx.currency.toUpperCase()} inline subClassName="!text-[10px] !text-white/70" /></dd>
    </div>
  );
}

/** A box's amount and, under it, its value in the other currency (the dollar). The type gets
 *  smaller as the figure gets longer and the currency code may move to its own line, so a whole
 *  figure always fits a small square; nothing is cut or rounded. */
function TileAmount({ ctx, minor, currency, longest }: { ctx: ShopContext; minor: bigint; currency: string; longest: number }) {
  const dual = useDual(ctx);
  const cur = currency.toUpperCase();
  const own = cur === ctx.currency.toUpperCase();
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const text = (neg ? "−" : "") + formatMinor(abs, own ? ctx.decimals : decimalsOf(cur, dual.decimals));
  const o = otherOf(ctx, dual, abs, cur);
  const oText = o ? (neg ? "−" : "") + formatMinor(o.minor, o.decimals) : "";
  // The size follows the longest figure of all the boxes, so every box has the same one.
  const big = longest <= 10 ? "text-[15px]" : longest <= 12 ? "text-[13px]" : "text-[11.5px]";
  return (
    <span className="mt-0.5 block min-w-0 leading-tight">
      <span className="flex min-w-0 flex-wrap items-baseline justify-end gap-x-1 font-extrabold" dir="ltr">
        <span className={`num ${big}`}><Breakable text={text} /></span>
        {!own && <span className="text-[9px] font-bold">{cur}</span>}
      </span>
      {o && <span className="num block text-end text-[10.5px] font-semibold" dir="ltr">≈ <Breakable text={oText} /> {symbolOf(o.currency)}</span>}
    </span>
  );
}

/** A long figure may break after a thousands comma (never inside a group), never be cut. */
function Breakable({ text }: { text: string }) {
  const parts = text.split(",");
  return <>{parts.map((p, i) => <span key={i}>{p}{i < parts.length - 1 && <>,<wbr /></>}</span>)}</>;
}
