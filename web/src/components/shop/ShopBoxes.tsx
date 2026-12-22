"use client";

// «صناديق المحل»: the four boxes as the owner sees the money, exact, from the ledger.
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

/** العام comes after 4 + n tiles: it fills what is left of the last row of three (alone, a full row). */
function generalSpan(otherBoxes: number): 1 | 2 | 3 {
  const used = (4 + otherBoxes) % 3;
  return used === 0 ? 3 : used === 1 ? 2 : 1;
}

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
      // The boxes in the shop's own currency (0084). A server without it yet answers in the
      // company's currency, and the amounts are then shown in that currency (never relabelled).
      const [first, linked] = await Promise.all([
        supabase.rpc("get_shop_boxes", { p_org: ctx.orgId, p_currency: ctx.currency }),
        listLinkedDebts(supabase, ctx),
      ]);
      let { data, error } = first;
      if (error && (error.code === "PGRST202" || /could not find the function/i.test(error.message))) {
        ({ data, error } = await supabase.rpc("get_shop_boxes", { p_org: ctx.orgId }));
      }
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

  // One small tile per box: icon and name, the amount, and its dollar value under it. Tapping opens its screen.
  const tile = (key: string, label: React.ReactNode, icon: React.ReactNode, v: bigint, cur: string, bg: string, onClick: () => void, foot?: React.ReactNode, span: 1 | 2 | 3 = 1) => (
    <button type="button" onClick={onClick} data-box={key} key={key}
      className={`relative flex min-w-0 flex-col justify-between gap-0.5 rounded-xl px-2 py-1.5 text-start text-white shadow-sm ${span === 3 ? "col-span-3" : span === 2 ? "col-span-2" : ""}`} style={{ background: bg }}>
      <div className="flex min-w-0 items-center gap-1 text-[10.5px] font-bold text-white/95">
        <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-white/20">{icon}</span>
        <span className="min-w-0 leading-tight">{label}</span>
      </div>
      <div className="min-w-0">
        <TileAmount ctx={ctx} minor={v} currency={cur} />
        {foot}
      </div>
    </button>
  );

  return (
    <section className="min-w-0 space-y-2" aria-labelledby="boxes-title" data-testid="shop-boxes">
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
          : <div className="grid grid-cols-3 gap-1.5" aria-hidden>{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-[62px] animate-pulse rounded-xl bg-[var(--p-surface-2,#F1F5F9)]" />)}</div>
      ) : (
        <>
          <div className="grid min-w-0 grid-cols-3 gap-1.5">
            {tile("cash", boxes.cash < 0n ? tr("الصندوق (بالسالب)", "Cash (below zero)") : tr("الصندوق", "Cash"), <Wallet className="h-3.5 w-3.5" />, boxes.cash, boxes.currency,
              boxes.cash < 0n ? "linear-gradient(135deg,#E0245E,#B91C47)" : "linear-gradient(135deg,#10B981,#047857)", () => go("cash"))}
            {boxes.otherCash.map((o) => tile(`cash-${o.currency}`, tr(`صندوق ${o.currency}`, `${o.currency} box`), <Wallet className="h-3.5 w-3.5" />, o.minor, o.currency,
              o.minor < 0n ? "linear-gradient(135deg,#E0245E,#B91C47)" : "linear-gradient(135deg,#14B8A6,#0F766E)", () => go("cash")))}
            {tile("stock", tr("البضاعة", "Goods"), <Package className="h-3.5 w-3.5" />, boxes.stock, boxes.currency, "linear-gradient(135deg,#3B82F6,#1D4ED8)", () => go("stock"))}
            {tile("collected", boxes.profit < 0n ? tr("الخسارة", "Loss") : tr("ربح محصّل", "Collected"), <PiggyBank className="h-3.5 w-3.5" />, boxes.collected, boxes.currency,
              boxes.profit < 0n ? "linear-gradient(135deg,#E0245E,#9F1239)" : "linear-gradient(135deg,#F59E0B,#B45309)", () => go("reports"),
              <div className="mt-0.5 flex items-center gap-1">
                <div className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-white/25" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
                  aria-label={tr("نسبة الربح المحصّل", "Share of profit collected")}>
                  {/* Inline colour: the app's dark mode remaps the white utility classes. */}
                  <div className="h-full rounded-full" style={{ width: `${pct}%`, background: "#FFFFFF" }} />
                </div>
                <span className="num text-[9px] font-bold leading-none" dir="ltr">{pct}%</span>
              </div>)}
            {tile("pending", boxes.pending < 0n ? tr("خسارة في الديون", "Loss in debts") : tr("ربح في الديون", "Profit in debts"), <HandCoins className="h-3.5 w-3.5" />, boxes.pending, boxes.currency, "linear-gradient(135deg,#FB923C,#C2410C)", () => go("debts"))}
            {/* العام: what the shop is worth; tap for what it is made of. Wider when it would stand alone. */}
            {tile("general", <span className="flex items-center gap-1">{tr("العام", "Overall")}<ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden /></span>,
              <Landmark className="h-3.5 w-3.5" />, boxes.worth, boxes.currency, "linear-gradient(135deg,#6366F1,#4338CA 55%,#312E81)", () => setOpen((o) => !o),
              undefined, generalSpan(boxes.otherCash.length))}
          </div>
          {open && (
            <div className="min-w-0 overflow-hidden rounded-3xl text-white shadow-md" style={{ background: "linear-gradient(135deg,#6366F1,#4338CA 55%,#312E81)" }} data-box="general-detail">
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
function TileAmount({ ctx, minor, currency }: { ctx: ShopContext; minor: bigint; currency: string }) {
  const dual = useDual(ctx);
  const cur = currency.toUpperCase();
  const own = cur === ctx.currency.toUpperCase();
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const text = (neg ? "−" : "") + formatMinor(abs, own ? ctx.decimals : decimalsOf(cur, dual.decimals));
  const o = otherOf(ctx, dual, abs, cur);
  const oText = o ? (neg ? "−" : "") + formatMinor(o.minor, o.decimals) : "";
  const big = text.length <= 7 ? "text-[15px]" : text.length <= 10 ? "text-[13.5px]" : text.length <= 13 ? "text-[12px]" : "text-[11px]";
  const small = oText.length <= 10 ? "text-[10.5px]" : oText.length <= 13 ? "text-[9.5px]" : "text-[8.5px]";
  return (
    <div className="min-w-0 leading-tight">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-1 font-extrabold" dir="ltr">
        <span className={`num ${big}`}><Breakable text={text} /></span>
        {!own && <span className="text-[9px] font-bold opacity-90">{cur}</span>}
      </div>
      {o && (
        <div className={`mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1 font-bold text-white/85 ${small}`} dir="ltr">
          <span className="num">≈ <Breakable text={oText} /></span><span>{symbolOf(o.currency)}</span>
        </div>
      )}
    </div>
  );
}

/** A long figure may break after a thousands comma (never inside a group), never be cut. */
function Breakable({ text }: { text: string }) {
  const parts = text.split(",");
  return <>{parts.map((p, i) => <span key={i}>{p}{i < parts.length - 1 && <>,<wbr /></>}</span>)}</>;
}
