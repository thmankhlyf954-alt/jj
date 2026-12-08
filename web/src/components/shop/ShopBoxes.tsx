"use client";

// «صناديق المحل»: the four boxes as the owner sees the money, exact, from the ledger.
//   الصندوق — the cash; البضاعة — the goods on the shelf at cost; الأرباح — collected and still
//   in customers' debts (it comes in with each payment); العام — what the shop is worth.
// The last figures are kept on the device, so the card shows them offline (marked as such).

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, HandCoins, Landmark, Package, PiggyBank, RefreshCw, Wallet } from "lucide-react";
import { supabase } from "@/lib/supabase";
import type { ShopContext } from "@/lib/shop";
import { collectedPercent, netProfit, parseShopBoxes, type ShopBoxes } from "@/lib/shop-boxes";
import { formatMinor } from "@/lib/money";
import { Money, useDual } from "@/components/premium/fx";
import { decimalsOf } from "@/lib/fx";
import { useTr } from "@/components/premium/i18n";
import type { Tab } from "@/components/premium/types";

const KEY = (org: string) => `sama-boxes:${org}`;

function readSaved(org: string): { boxes: ShopBoxes; at: number } | null {
  try {
    const raw = localStorage.getItem(KEY(org));
    if (!raw) return null;
    const o = JSON.parse(raw) as { data: unknown; at: number };
    return { boxes: parseShopBoxes(o.data), at: Number(o.at) || 0 };
  } catch { return null; }
}

export function ShopBoxesCard({ ctx, go, reloadKey }: { ctx: ShopContext; go: (t: Tab) => void; reloadKey: number }) {
  const tr = useTr();
  const dual = useDual(ctx);
  const [boxes, setBoxes] = useState<ShopBoxes | null>(() => readSaved(ctx.orgId)?.boxes ?? null);
  const [savedAt, setSavedAt] = useState<number | null>(() => readSaved(ctx.orgId)?.at ?? null);
  const [fresh, setFresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"" | "offline" | "bad" | "error">("");

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const { data, error } = await supabase.rpc("get_shop_boxes", { p_org: ctx.orgId });
      if (error) throw new Error(error.message);
      let b: ShopBoxes;
      try { b = parseShopBoxes(data); } catch { setFailed("bad"); setBusy(false); return; } // figures that do not add up
      setBoxes(b); setFresh(true); setFailed(""); setSavedAt(Date.now());
      try { localStorage.setItem(KEY(ctx.orgId), JSON.stringify({ data, at: Date.now() })); } catch { /* storage full or blocked */ }
    } catch {
      // Keep the last good figures on screen (marked as not fresh); never show zeros instead.
      setFailed(typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "error");
    }
    setBusy(false);
  }, [ctx.orgId]);
  useEffect(() => { void load(); }, [load, reloadKey]);

  const pct = boxes ? collectedPercent(boxes) : 0;
  const stale = !fresh && boxes !== null;
  const [open, setOpen] = useState(false);

  // One compact tile: label, amount, its value in the other currency. Tapping opens its screen.
  const tile = (key: string, label: React.ReactNode, icon: React.ReactNode, v: bigint, bg: string, onClick: () => void, foot?: React.ReactNode) => (
    <button type="button" onClick={onClick} data-box={key}
      className="relative min-w-0 overflow-hidden rounded-2xl px-3 py-2.5 text-start text-white shadow-md" style={{ background: bg }}>
      <div className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-bold text-white/90">
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-white/20">{icon}</span>
        <span className="truncate">{label}</span>
      </div>
      <div className="num mt-1 truncate text-[18px] font-extrabold leading-tight" dir="ltr">
        <Money ctx={ctx} minor={v} code={false} subClassName="!text-[10px] !font-semibold !text-white/75" />
      </div>
      {foot}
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
          : <div className="grid grid-cols-2 gap-2" aria-hidden>{[0, 1, 2, 3].map((i) => <div key={i} className="h-[76px] animate-pulse rounded-2xl bg-[var(--p-surface-2,#F1F5F9)]" />)}</div>
      ) : (
        <>
          <div className="grid min-w-0 grid-cols-2 gap-2">
            {tile("cash", boxes.cash < 0n ? tr("الصندوق (بالسالب)", "Cash (below zero)") : tr("الصندوق", "Cash"), <Wallet className="h-3.5 w-3.5" />, boxes.cash,
              boxes.cash < 0n ? "linear-gradient(135deg,#E0245E,#B91C47)" : "linear-gradient(135deg,#10B981,#047857)", () => go("cash"),
              boxes.otherCash.length > 0 && (
                <div className="mt-0.5 truncate text-[10.5px] font-bold text-white/85">
                  {boxes.otherCash.map((o) => (
                    <span key={o.currency} className="me-2">{tr(`صندوق ${o.currency}`, `${o.currency} box`)} <span className="num" dir="ltr">{formatMinor(o.minor, decimalsOf(o.currency, dual.decimals))}</span></span>
                  ))}
                </div>
              ))}
            {tile("stock", tr("البضاعة", "Goods"), <Package className="h-3.5 w-3.5" />, boxes.stock, "linear-gradient(135deg,#3B82F6,#1D4ED8)", () => go("stock"))}
            <div data-box="profit" className="contents">
              {tile("collected", boxes.profit < 0n ? tr("الخسارة", "Loss") : <>{tr("ربح محصّل", "Profit collected")} <span className="num" dir="ltr">{pct}%</span></>, <PiggyBank className="h-3.5 w-3.5" />, boxes.collected,
                boxes.profit < 0n ? "linear-gradient(135deg,#E0245E,#9F1239)" : "linear-gradient(135deg,#F59E0B,#B45309)", () => go("reports"),
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/25" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
                  aria-label={tr("نسبة الربح المحصّل", "Share of profit collected")}>
                  {/* Inline colour: the app's dark mode remaps the white utility classes. */}
                  <div className="h-full rounded-full" style={{ width: `${pct}%`, background: "#FFFFFF" }} />
                </div>)}
              {tile("pending", tr("ربح في الديون", "Profit in debts"), <HandCoins className="h-3.5 w-3.5" />, boxes.pending, "linear-gradient(135deg,#FB923C,#C2410C)", () => go("debts"))}
            </div>
          </div>

          {/* العام: one line; tap for what it is made of. */}
          <div className="min-w-0 overflow-hidden rounded-2xl text-white shadow-md" style={{ background: "linear-gradient(135deg,#6366F1,#4338CA 55%,#312E81)" }} data-box="general">
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
              className="flex w-full min-w-0 items-center gap-2 px-3 py-2.5 text-start">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-white/20"><Landmark className="h-3.5 w-3.5" /></span>
              <span className="shrink-0 text-[12.5px] font-bold">{tr("العام", "Overall")}</span>
              <span className="num min-w-0 flex-1 truncate text-end text-[16px] font-extrabold" dir="ltr">
                <Money ctx={ctx} minor={boxes.worth} code={false} inline subClassName="!text-[10px] !text-white/75" />
              </span>
              <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
            </button>
            {open && (
              <dl className="space-y-1 px-3 pb-2.5 text-[12px]">
                <Line label={tr("الصندوق", "Cash")} sign="+" v={boxes.cash} ctx={ctx} />
                <Line label={tr("البضاعة", "Goods")} sign="+" v={boxes.stock} ctx={ctx} />
                <Line label={tr("لك على الزبائن", "Customers owe you")} sign="+" v={boxes.receivable} ctx={ctx} />
                <Line label={tr("عليك للموردين", "You owe suppliers")} sign="−" v={boxes.payable} ctx={ctx} />
                {boxes.other !== 0n && <Line label={tr("أخرى", "Other")} sign="+" v={boxes.other} ctx={ctx} />}
                <Line label={tr("الربح بعد المصروفات", "Profit after expenses")} sign="" v={netProfit(boxes)} ctx={ctx} />
                {boxes.otherCash.length > 0 && (
                  <p className="pt-1 text-[11px] text-white/80">{tr(`بعملة المحل (${boxes.currency}). صناديق ${boxes.otherCash.map((o) => o.currency).join("، ")} لا تدخل هذا المجموع.`, `In the shop's currency (${boxes.currency}). ${boxes.otherCash.map((o) => o.currency).join(", ")} boxes are not in this total.`)}</p>
                )}
              </dl>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function Line({ label, sign, v, ctx }: { label: string; sign: string; v: bigint; ctx: ShopContext }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 border-t border-white/15 pt-1">
      <dt className="min-w-0 truncate text-white/85">{label}</dt>
      <dd className="num shrink-0 font-bold" dir="ltr">{sign} <Money ctx={ctx} minor={v} code={false} inline subClassName="!text-[10px] !text-white/70" /></dd>
    </div>
  );
}
