"use client";

// «صناديق المحل»: the boxes as the owner sees the money, exact, from the ledger.
//   الصندوق — the cash; البضاعة — the goods on the shelf at cost; الأرباح — collected and still
//   in customers' debts (it comes in with each payment); العام — what the shop is worth.
// The last figures are kept on the device, so the card shows them offline (marked as such).

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, HandCoins, Landmark, Package, PiggyBank, RefreshCw, Store, Wallet, type LucideIcon } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { listLinkedDebts, todayISO, type ShopContext } from "@/lib/shop";
import { readShopHome } from "@/lib/shop-home";
import { parseLinkedDebts, unbookedDifference } from "@/lib/linked-debt";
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

/** The shop's blue card and its boxes as cards of one size, turned by hand like a wallet. The edge of the
 *  next card always shows, and the row of names under them lists every box, so none is hidden.
 *  On a computer they all stand side by side. */
export function ShopBoxesCard({ ctx, go, reloadKey, lead }: { ctx: ShopContext; go: (t: Tab) => void; reloadKey: number; lead: React.ReactNode }) {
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
      // The same request as today's figures (asked at the same moment).
      const home = await readShopHome(supabase, ctx, todayISO());
      const [{ data, error }, linked] = home?.boxes ? [{ data: home.boxes, error: null }, parseLinkedDebts(home.linked)] as const : await Promise.all([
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

  type Box = { key: string; label: string; short?: string; hint: string; icon: LucideIcon; v: bigint; cur: string; bg: string; onClick: () => void; pct?: number; expanded?: boolean };
  const list: Box[] = boxes ? [
    { key: "general", label: tr("العام", "Overall"), hint: tr("صافي قيمة المحل", "What the shop is worth"), icon: Landmark, v: boxes.worth, cur: boxes.currency, bg: TONE.general, onClick: () => setOpen((o) => !o), expanded: open },
    { key: "cash", label: boxes.cash < 0n ? tr("الصندوق (بالسالب)", "Cash (below zero)") : tr("الصندوق", "Cash"), short: tr("الصندوق", "Cash"), hint: tr("النقد الموجود الآن", "The cash you have now"), icon: Wallet, v: boxes.cash, cur: boxes.currency,
      bg: boxes.cash < 0n ? TONE.loss : TONE.cash, onClick: () => go("cash") },
    { key: "stock", label: tr("البضاعة", "Goods"), hint: tr("بسعر التكلفة", "At cost"), icon: Package, v: boxes.stock, cur: boxes.currency, bg: TONE.stock, onClick: () => go("stock") },
    { key: "collected", label: boxes.profit < 0n ? tr("الخسارة", "Loss") : tr("ربح محصّل", "Collected"), hint: tr("من الربح وصل إليك", "of the profit reached you"), icon: PiggyBank, v: boxes.collected, cur: boxes.currency,
      bg: boxes.profit < 0n ? TONE.loss : TONE.profit, onClick: () => go("reports"), pct },
    { key: "pending", label: boxes.pending < 0n ? tr("خسارة في الديون", "Loss in debts") : tr("ربح في الديون", "Profit in debts"), short: tr("ربح الديون", "In debts"), hint: tr("يصلك عندما يسدد الزبائن", "Comes in as customers pay"), icon: HandCoins, v: boxes.pending, cur: boxes.currency,
      bg: boxes.pending < 0n ? TONE.loss : TONE.debts, onClick: () => go("debts") },
    ...boxes.otherCash.map((o) => ({ key: `cash-${o.currency}`, label: tr(`صندوق ${o.currency}`, `${o.currency} box`), hint: tr("نقد بعملة أخرى", "Cash in another currency"), icon: Wallet, v: o.minor, cur: o.currency,
      bg: o.minor < 0n ? TONE.loss : TONE.other, onClick: () => go("cash") })),
  ] : [];

  // The card in front: the one nearest the start of the row, read as the hand moves it.
  const row = useRef<HTMLDivElement>(null);
  const [front, setFront] = useState(0);
  const onScroll = () => {
    const el = row.current;
    if (!el) return;
    const mid = el.getBoundingClientRect().left + el.clientWidth / 2;
    let best = 0, gap = Infinity;
    Array.from(el.children).forEach((c, i) => { const r = c.getBoundingClientRect(); const d = Math.abs(r.left + r.width / 2 - mid); if (d < gap) { gap = d; best = i; } });
    setFront(best);
  };
  const show = (i: number) => {
    const el = row.current, c = el?.children[i];
    if (!el || !c) return;
    const a = el.getBoundingClientRect(), b = c.getBoundingClientRect();
    el.scrollBy({ left: b.left + b.width / 2 - (a.left + a.width / 2), behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };
  const names: Array<{ key: string; label: string; icon: LucideIcon; bg: string }> = [
    { key: "shop", label: tr("المحل", "Shop"), icon: Store, bg: "#1462D3" }, ...list.map((b) => ({ key: b.key, label: b.short ?? b.label, icon: b.icon, bg: b.bg })),
  ];
  const refresh = (
    <button type="button" onClick={() => void load()} disabled={busy} aria-label={tr("تحديث الصناديق", "Refresh boxes")}
      className="grid h-9 w-9 shrink-0 place-items-center rounded-full border border-[var(--p-line)] text-[var(--p-muted)]">
      <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
    </button>
  );

  return (
    <section className="min-w-0 space-y-1.5" aria-label={tr("صناديق المحل", "Shop boxes")} data-testid="shop-boxes">
      <div ref={row} onScroll={onScroll} className={boxes
        ? "p-swipe -mx-2 flex snap-x snap-mandatory gap-2 overflow-x-auto px-2 lg:mx-0 lg:grid lg:grid-cols-5 lg:gap-2.5 lg:overflow-visible lg:px-0"
        : "grid"}>
        <div className={boxes ? "w-[88%] shrink-0 snap-center *:h-full lg:col-span-5 lg:w-auto" : ""}>{lead}</div>
        {list.map((b, i) => (
          <button type="button" key={b.key} data-box={b.key} onClick={b.onClick} aria-expanded={b.expanded}
            className="flex min-h-[104px] w-[88%] min-w-0 shrink-0 snap-center flex-col justify-between rounded-2xl px-3 py-2.5 text-start text-white lg:w-auto" style={{ background: b.bg }}>
            <span className="flex w-full min-w-0 items-center gap-2">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-white/15"><b.icon className="h-[18px] w-[18px]" /></span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1 text-[15px] font-bold leading-tight">{b.label}{b.expanded !== undefined && <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${b.expanded ? "rotate-180" : ""}`} aria-hidden />}</span>
                <span className="block text-[11.5px] leading-tight">{b.pct !== undefined && <span className="num me-1 font-bold" dir="ltr">{b.pct}%</span>}{" "}{b.hint}</span>
              </span>
            </span>
            {/* The peeking edge shows the box's colour and icon only: half a figure reads as a wrong one. */}
            <span className={`block w-full transition-opacity duration-200 ${front === i + 1 ? "" : "max-lg:opacity-0"}`}><TileAmount ctx={ctx} minor={b.v} currency={b.cur} /></span>
          </button>
        ))}
      </div>

      {boxes ? (
        <div className="flex min-w-0 items-center gap-1 lg:justify-end">
          <div className="flex min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] lg:hidden" role="group" aria-label={tr("اختر الصندوق", "Choose a box")}>
            {names.map((n, i) => (
              <button key={n.key} type="button" onClick={() => show(i)} aria-pressed={front === i}
                className={`flex min-h-11 min-w-[46px] flex-1 flex-col items-center justify-center gap-0.5 rounded-lg text-[10px] leading-tight ${front === i ? "font-bold text-[var(--p-text)]" : "font-medium text-[var(--p-muted)]"}`}>
                <span className="grid h-6 w-6 place-items-center rounded-lg text-white transition-opacity" style={{ background: n.bg, opacity: front === i ? 1 : 0.55 }}><n.icon className="h-3.5 w-3.5" aria-hidden /></span>
                <span className="whitespace-nowrap">{n.label}</span>
              </button>
            ))}
          </div>
          {stale && savedAt && <span className="hidden text-[11px] text-[var(--p-muted)] lg:inline">{failed ? tr("آخر أرقام محفوظة", "Last saved figures") : tr("يُحدَّث…", "Updating…")}</span>}
          {refresh}
        </div>
      ) : failed ? (
        <div className="p-card flex items-center gap-2 px-3 py-2">
          <p className="min-w-0 flex-1 text-center text-sm text-[var(--p-muted)]" role="status">
            {failed === "offline" ? tr("تظهر الصناديق عند الاتصال بالإنترنت.", "The boxes show when you are online.")
              : failed === "bad" ? tr("أرقام الصناديق لا تتطابق، فلم تُعرض. افتح «فحص البيانات» من الإعدادات.", "The box figures do not add up, so they are not shown. Open the data check in settings.")
              : tr("تعذر تحميل الصناديق. اضغط زر التحديث.", "Could not load the boxes. Tap refresh.")}
          </p>
          {refresh}
        </div>
      ) : <div className="h-11 animate-pulse rounded-xl bg-[var(--p-surface-2,#F1F5F9)]" aria-hidden />}
      {boxes && stale && savedAt && <p className="px-1 text-[11px] text-[var(--p-muted)] lg:hidden">{failed ? tr("آخر أرقام محفوظة", "Last saved figures") : tr("يُحدَّث…", "Updating…")}</p>}

      {boxes && open && (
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

/** A box's amount and beside it its value in the other currency (the dollar). A longer figure gets a
 *  smaller type and may continue on a second line, so it is always whole; nothing is cut or rounded. */
function TileAmount({ ctx, minor, currency }: { ctx: ShopContext; minor: bigint; currency: string }) {
  const dual = useDual(ctx);
  const cur = currency.toUpperCase();
  const own = cur === ctx.currency.toUpperCase();
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const text = (neg ? "−" : "") + formatMinor(abs, own ? ctx.decimals : decimalsOf(cur, dual.decimals));
  const o = otherOf(ctx, dual, abs, cur);
  const oText = o ? (neg ? "−" : "") + formatMinor(o.minor, o.decimals) : "";
  const big = text.length <= 10 ? "text-[30px] lg:text-[24px]" : text.length <= 14 ? "text-[25px] lg:text-[18px]" : "text-[20px] lg:text-[14px]";
  return (
    <span className="flex w-full min-w-0 flex-wrap items-baseline justify-end gap-x-3 leading-tight lg:flex-col-reverse lg:items-end" dir="ltr">
      {o && <span className="num text-[14px] font-semibold">≈ <Breakable text={oText} /> {symbolOf(o.currency)}</span>}
      <span className="flex min-w-0 items-baseline gap-1 font-extrabold"><span className={`num ${big}`}><Breakable text={text} /></span>{!own && <span className="text-[12px] font-bold">{cur}</span>}</span>
    </span>
  );
}

/** A long figure may break after a thousands comma (never inside a group), never be cut. */
function Breakable({ text }: { text: string }) {
  const parts = text.split(",");
  return <>{parts.map((p, i) => <span key={i}>{p}{i < parts.length - 1 && <>,<wbr /></>}</span>)}</>;
}
