"use client";

// «صناديق المحل»: the four boxes as the owner sees the money, exact, from the ledger.
//   الصندوق — the cash; البضاعة — the goods on the shelf at cost; الأرباح — collected and still
//   in customers' debts (it comes in with each payment); العام — what the shop is worth.
// The last figures are kept on the device, so the card shows them offline (marked as such).

import { useCallback, useEffect, useState } from "react";
import { HandCoins, Landmark, Package, PiggyBank, RefreshCw, Wallet } from "lucide-react";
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

  const m = (v: bigint, cls = "", sub = "!text-[11px] !font-semibold !text-white/75") =>
    <Money ctx={ctx} minor={v} code={false} className={cls} subClassName={sub} />;

  const pct = boxes ? collectedPercent(boxes) : 0;
  const stale = !fresh && boxes !== null;

  return (
    <section className="p-card p-rise min-w-0 overflow-hidden p-4" aria-labelledby="boxes-title" data-testid="shop-boxes">
      <div className="mb-3 flex min-w-0 items-center justify-between gap-2">
        <h2 id="boxes-title" className="p-card-title truncate">{tr("صناديق المحل", "Shop boxes")}</h2>
        <div className="flex shrink-0 items-center gap-2">
          {stale && savedAt && (
            <span className="text-[11px] text-[var(--p-muted)]">{failed ? tr("آخر أرقام محفوظة", "Last saved figures") : tr("يُحدَّث…", "Updating…")}</span>
          )}
          <button type="button" onClick={() => void load()} disabled={busy} aria-label={tr("تحديث الصناديق", "Refresh boxes")}
            className="grid h-9 w-9 place-items-center rounded-full border border-[var(--p-line)] text-[var(--p-muted)]">
            <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {!boxes ? (
        failed
          ? <p className="py-4 text-center text-sm text-[var(--p-muted)]" role="status">
              {failed === "offline" ? tr("تظهر الصناديق عند الاتصال بالإنترنت.", "The boxes show when you are online.")
                : failed === "bad" ? tr("أرقام الصناديق لا تتطابق، فلم تُعرض. افتح «فحص البيانات» من الإعدادات.", "The box figures do not add up, so they are not shown. Open the data check in settings.")
                : tr("تعذر تحميل الصناديق. اضغط زر التحديث.", "Could not load the boxes. Tap refresh.")}
            </p>
          : <div className="grid grid-cols-2 gap-2.5" aria-hidden>{[0, 1, 2, 3].map((i) => <div key={i} className="h-32 animate-pulse rounded-2xl bg-[var(--p-surface-2,#F1F5F9)]" />)}</div>
      ) : (
        <div className="grid min-w-0 grid-cols-2 gap-2.5">
          {/* الصندوق */}
          <button type="button" onClick={() => go("cash")} data-box="cash"
            className="relative min-w-0 overflow-hidden rounded-2xl p-3 text-start text-white shadow-lg"
            style={{ background: boxes.cash < 0n ? "linear-gradient(135deg,#E0245E,#B91C47)" : "linear-gradient(135deg,#10B981,#047857)" }}>
            <Head icon={<Wallet className="h-4 w-4" />} label={tr("الصندوق", "Cash")} />
            <div className="num mt-2 truncate text-[20px] font-extrabold leading-tight" dir="ltr">{m(boxes.cash)}</div>
            <div className="mt-1 truncate text-[11px] font-semibold text-white/85">
              {boxes.cash < 0n ? tr("بالسالب: عُدّ الصندوق واختر «من مالي»", "Below zero: count it and choose “My own money”") : tr("النقد في الصندوق", "Money in the box")}
            </div>
            {boxes.otherCash.map((o) => (
              <div key={o.currency} className="mt-1.5 min-w-0 rounded-lg bg-white/15 px-2 py-1 text-[11px] font-bold">
                <div className="text-white/85">{tr(`صندوق ${o.currency}`, `${o.currency} box`)}</div>
                <div className="num break-all text-[12.5px] leading-tight" dir="ltr">{formatMinor(o.minor, decimalsOf(o.currency, dual.decimals))}</div>
              </div>
            ))}
          </button>

          {/* البضاعة */}
          <button type="button" onClick={() => go("stock")} data-box="stock"
            className="relative min-w-0 overflow-hidden rounded-2xl p-3 text-start text-white shadow-lg"
            style={{ background: "linear-gradient(135deg,#3B82F6,#1D4ED8)" }}>
            <Head icon={<Package className="h-4 w-4" />} label={tr("البضاعة", "Goods")} />
            <div className="num mt-2 truncate text-[20px] font-extrabold leading-tight" dir="ltr">{m(boxes.stock)}</div>
            <div className="mt-1 truncate text-[11px] font-semibold text-white/85">{tr("على الرف بسعر الشراء", "On the shelf at cost")}</div>
          </button>

          {/* الأرباح */}
          <button type="button" onClick={() => go("reports")} data-box="profit"
            className="relative col-span-2 min-w-0 overflow-hidden rounded-2xl p-3 text-start text-white shadow-lg"
            style={{ background: boxes.profit < 0n ? "linear-gradient(135deg,#E0245E,#9F1239)" : "linear-gradient(135deg,#F59E0B,#B45309)" }}>
            <div className="flex min-w-0 items-start justify-between gap-3">
              <div className="min-w-0">
                <Head icon={<PiggyBank className="h-4 w-4" />} label={boxes.profit < 0n ? tr("الخسارة", "Loss") : tr("الأرباح", "Profit")} />
                <div className="num mt-2 truncate text-[22px] font-extrabold leading-tight" dir="ltr">{m(boxes.profit)}</div>
              </div>
              <div className="shrink-0 text-end text-[11px] font-semibold text-white/90">
                <div>{tr("بعد المصروفات", "After expenses")}</div>
                <div className="num text-[14px] font-extrabold" dir="ltr">{m(netProfit(boxes), "", "!text-[10px] !text-white/75")}</div>
              </div>
            </div>
            <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-white/25" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
              aria-label={tr("نسبة الربح المحصّل", "Share of profit collected")}>
              {/* Inline colour: the app's dark mode remaps the white utility classes. */}
              <div className="h-full rounded-full" style={{ width: `${pct}%`, background: "#FFFFFF" }} />
            </div>
            <div className="mt-2 grid min-w-0 grid-cols-2 gap-2 text-[12px]">
              <div className="min-w-0 rounded-xl bg-white/15 px-2.5 py-2" data-part="collected">
                <div className="font-semibold text-white/85">{tr("محصّل", "Collected")} <span className="num" dir="ltr">{pct}%</span></div>
                <div className="num truncate text-[15px] font-extrabold" dir="ltr">{m(boxes.collected, "", "!text-[10px] !text-white/75")}</div>
              </div>
              <div className="min-w-0 rounded-xl bg-white/15 px-2.5 py-2" data-part="pending">
                <div className="flex items-center gap-1 font-semibold text-white/85"><HandCoins className="h-3.5 w-3.5" />{tr("في الديون", "In debts")}</div>
                <div className="num truncate text-[15px] font-extrabold" dir="ltr">{m(boxes.pending, "", "!text-[10px] !text-white/75")}</div>
              </div>
            </div>
            <div className="mt-1.5 text-[11px] text-white/80">{tr("ربح البيع بالدين يُضاف مع كل تسديد بنسبته.", "Profit on credit sales comes in with each payment.")}</div>
          </button>

          {/* العام */}
          <button type="button" onClick={() => go("reports")} data-box="general"
            className="relative col-span-2 min-w-0 overflow-hidden rounded-2xl p-3 text-start text-white shadow-lg"
            style={{ background: "linear-gradient(135deg,#6366F1,#4338CA 55%,#312E81)" }}>
            <div className="flex min-w-0 items-start justify-between gap-3">
              <div className="min-w-0">
                <Head icon={<Landmark className="h-4 w-4" />} label={tr("العام: قيمة المحل", "Overall: the shop's worth")} />
                <div className="num mt-2 truncate text-[24px] font-extrabold leading-tight" dir="ltr">{m(boxes.worth)}</div>
              </div>
            </div>
            <dl className="mt-2 space-y-1 text-[12px]">
              <Line label={tr("الصندوق", "Cash")} sign="+" v={boxes.cash} ctx={ctx} />
              <Line label={tr("البضاعة", "Goods")} sign="+" v={boxes.stock} ctx={ctx} />
              <Line label={tr("لك على الزبائن", "Customers owe you")} sign="+" v={boxes.receivable} ctx={ctx} />
              <Line label={tr("عليك للموردين", "You owe suppliers")} sign="−" v={boxes.payable} ctx={ctx} />
              {boxes.other !== 0n && <Line label={tr("أخرى", "Other")} sign="+" v={boxes.other} ctx={ctx} />}
            </dl>
            {boxes.otherCash.length > 0 && (
              <p className="mt-1.5 text-[11px] text-white/80">{tr(`بعملة المحل (${boxes.currency}). صناديق ${boxes.otherCash.map((o) => o.currency).join("، ")} تُعرض في «الصندوق» ولا تدخل هذا المجموع.`, `In the shop's currency (${boxes.currency}). ${boxes.otherCash.map((o) => o.currency).join(", ")} boxes show under Cash and are not in this total.`)}</p>
            )}
          </button>
        </div>
      )}
    </section>
  );
}

function Head({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-bold text-white/95">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-white/20 ring-1 ring-white/30">{icon}</span>
      <span className="truncate">{label}</span>
    </div>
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
