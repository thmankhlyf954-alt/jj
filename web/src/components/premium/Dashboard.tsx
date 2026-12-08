"use client";
// Premium dashboard: real figures only. Period KPIs and charts come from lib/dashboard.ts (read-only);
// "today" figures come from the existing loadToday (same numbers the old Today screen showed).
import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, ChevronLeft, ChevronRight, Clock3, HandCoins, PiggyBank, RefreshCw, Store, TrendingUp, Wallet } from "lucide-react";
import { dualText, Money, useDual, useFx } from "./fx";
import { formatRate, otherCurrency } from "@/lib/fx";
import { supabase } from "@/lib/supabase";
import { formatMinor } from "@/lib/money";
import { clock, qtyText } from "@/lib/share";
import { loadDashboard, pctChange, type DashboardData, type Period } from "@/lib/dashboard";
import { loadRecent, type RecentItem, type ShopContext, type TodayFigures } from "@/lib/shop";
import type { Notify } from "@/components/shop/ShopScreens";
import { ChartLegend, DonutChart, LineChart, compactNumber } from "./Charts";
import { Icon3D, type Icon3DName, type Icon3DTone } from "./Icon3D";
import { useLang, useTr } from "./i18n";
import type { Tab } from "./types";
import type { QuickAction } from "./Chrome";
import { versionLabel } from "@/lib/app-update";

const COLORS = { sales: "#1769E0", purchases: "#18B879", expenses: "#F08A3C" };

/** Exact amount; drops the decimal part only when it is exactly zero ("125,750,000"). */
export function money(ctx: ShopContext, v: bigint): string {
  const s = formatMinor(v, ctx.decimals);
  return ctx.decimals > 0 && /\.0+$/.test(s) ? s.replace(/\.0+$/, "") : s;
}
const toNum = (ctx: ShopContext, v: bigint) => Number(v) / 10 ** ctx.decimals;

/** Every amount on the dashboard shows its equivalent in the other currency under it. */
function Amount({ ctx, value, className = "", sign }: { ctx: ShopContext; value: bigint; className?: string; sign?: "+" | "-" }) {
  return <Money ctx={ctx} minor={value} sign={sign} className={className} subClassName="!text-[11px] !leading-4" />;
}

function Trend({ cur, prev, invert }: { cur: bigint; prev: bigint; invert?: boolean }) {
  const tr = useTr();
  const p = pctChange(cur, prev);
  if (p === null) return <span className="p-trend is-flat" title={tr("لا توجد بيانات للفترة السابقة", "No data for the previous period")}>{cur > 0n ? tr("جديد", "New") : "—"}</span>;
  const up = p > 0;
  const good = invert ? !up : up;
  const cls = p === 0 ? "is-flat" : good ? "is-up" : "is-down";
  return (
    <span className={`p-trend ${cls}`} dir="ltr">
      {p !== 0 && (up ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />)}
      {p > 0 ? "+" : ""}{p}%
    </span>
  );
}

type Kpi = { id: string; ar: string; en: string; icon: Icon3DName; tile: Icon3DTone; soft: string; value: bigint; prev?: bigint; invert?: boolean; sub?: React.ReactNode; go?: () => void; tone?: string };

function KpiCard({ ctx, k, i }: { ctx: ShopContext; k: Kpi; i: number }) {
  const tr = useTr();
  const Tag = k.go ? "button" : "div";
  return (
    <Tag type={k.go ? "button" : undefined} onClick={k.go} className={`p-kpi p-rise p-rise-${(i % 4) + 1}`} style={{ ["--kpi-soft" as string]: k.soft }}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13.5px] font-semibold text-[var(--p-muted)]">{tr(k.ar, k.en)}</div>
          <div className={`p-kpi-value mt-1.5 ${k.tone ?? ""}`}><Amount ctx={ctx} value={k.value} /></div>
        </div>
        <Icon3D name={k.icon} tile={k.tile} size={54} />
      </div>
      <div className="mt-3 flex min-h-[22px] flex-wrap items-center gap-2 text-[12px] text-[var(--p-muted)]">
        {k.prev !== undefined && <><Trend cur={k.value} prev={k.prev} invert={k.invert} /><span>{tr("مقارنة بالفترة السابقة", "vs previous period")}</span></>}
        {k.sub}
      </div>
    </Tag>
  );
}

const PERIODS: Array<{ id: Period; ar: string; en: string }> = [
  { id: "7d", ar: "7 أيام", en: "7 days" },
  { id: "30d", ar: "30 يوماً", en: "30 days" },
  { id: "12m", ar: "12 شهراً", en: "12 months" },
];

const SECTIONS: Array<{ tab: Tab; ar: string; en: string; icon: Icon3DName; full?: boolean }> = [
  { tab: "sell", ar: "المبيعات", en: "Sales", icon: "sales" },
  { tab: "stock", ar: "المخزون", en: "Inventory", icon: "inventory", full: true },
  { tab: "debts", ar: "العملاء والديون", en: "Customers & debts", icon: "debts" },
  { tab: "expense", ar: "المصروفات", en: "Expenses", icon: "expenses", full: true },
  { tab: "settings", ar: "الإعدادات", en: "Settings", icon: "settings" },
  { tab: "help", ar: "الدعم الفني", en: "Support", icon: "support" },
];

/** Time-of-day greeting in the shop's language. */
function greeting(tr: (ar: string, en: string) => string): string {
  const h = new Date().getHours();
  return h < 12 ? tr("صباح الخير", "Good morning") : h < 18 ? tr("نهارك سعيد", "Good afternoon") : tr("مساء الخير", "Good evening");
}

export function Dashboard({ ctx, notify, today, todayBusy, onRefreshToday, fullAccess, go, openReceipt, openPro, reloadKey, shortcuts, learned, boxes }: {
  ctx: ShopContext; notify: Notify; today: TodayFigures | null; todayBusy: boolean; onRefreshToday: () => void;
  fullAccess: boolean; go: (t: Tab) => void; openReceipt: (id: string) => void; openPro: ((section: string) => void) | null;
  userName: string; reloadKey: number; shortcuts: QuickAction[]; learned: boolean;
  /** «صناديق المحل», shown right under the welcome card (owner, admin, accountant). */
  boxes?: React.ReactNode;
}) {
  const tr = useTr();
  const dual = useDual(ctx);
  const version = versionLabel(tr);
  const lang = useLang();
  const [period, setPeriod] = useState<Period>("30d");
  const [data, setData] = useState<DashboardData | null>(null);
  const [recent, setRecent] = useState<RecentItem[] | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const [d, r] = await Promise.allSettled([loadDashboard(supabase, ctx, period, lang), loadRecent(supabase, ctx, 6)]);
    if (d.status === "fulfilled") setData(d.value); else notify("err", d.reason instanceof Error ? d.reason.message : String(d.reason));
    if (r.status === "fulfilled") setRecent(r.value); else setRecent([]);
    setLoading(false);
  }, [ctx, period, lang, notify]);
  useEffect(() => { void load(); }, [load, reloadKey]);

  const periodLabel = tr(...((p) => [p.ar, p.en] as [string, string])(PERIODS.find((p) => p.id === period)!));

  const kpis: Kpi[] = useMemo(() => {
    if (!data) return [];
    const list: Kpi[] = [
      { id: "sales", ar: "إجمالي المبيعات", en: "Total sales", icon: "sales", tile: "green", soft: "var(--p-green-soft)", value: data.sales, prev: data.salesPrev, go: () => go("sell"),
        sub: <span className="ms-auto num">{data.salesCount} {tr("فاتورة", "invoices")}</span> },
    ];
    if (fullAccess) list.push({ id: "purchases", ar: "إجمالي المشتريات", en: "Total purchases", icon: "purchases", tile: "blue", soft: "var(--p-royal-soft)", value: data.purchases, prev: data.purchasesPrev, go: () => go("buy") });
    if (data.profit) list.push({ id: "profit", ar: "صافي الأرباح", en: "Net profit", icon: "profit", tile: "purple", soft: "var(--p-purple-soft)", value: data.profit.net, prev: data.profit.netPrev,
      tone: data.profit.net < 0n ? "text-[var(--p-red)]" : "" });
    list.push({ id: "cash", ar: "رصيد الصندوق", en: "Cash balance", icon: "wallet", tile: "orange", soft: "var(--p-orange-soft)", value: data.cash,
      sub: <span>{tr("الرصيد الحالي", "Current balance")}</span>, go: openPro ? () => openPro("cash") : undefined });
    list.push({ id: "receivables", ar: "الديون المستحقة لك", en: "Receivables due", icon: "debts", tile: "gold", soft: "var(--p-gold-soft)", value: data.receivables, go: () => go("debts"),
      sub: <span>{tr("عليك للموردين:", "You owe:")} <Amount ctx={ctx} value={data.payables} className="font-semibold text-[var(--p-red)]" /></span> });
    if (fullAccess) list.push({ id: "stock", ar: "قيمة المخزون", en: "Inventory value", icon: "inventory", tile: "sky", soft: "var(--p-royal-soft)", value: data.inventoryValue, go: () => go("stock"),
      sub: <span>{tr("بسعر التكلفة", "At cost")}</span> });
    return list;
  }, [data, fullAccess, go, openPro, ctx, tr]);

  const series = useMemo(() => {
    if (!data) return null;
    const s = [{ name: tr("المبيعات", "Sales"), color: COLORS.sales, values: data.series.sales.map((v) => toNum(ctx, v)), display: data.series.sales.map((v) => dualText(ctx, dual, v)) }];
    if (fullAccess) s.push({ name: tr("المشتريات", "Purchases"), color: COLORS.purchases, values: data.series.purchases.map((v) => toNum(ctx, v)), display: data.series.purchases.map((v) => dualText(ctx, dual, v)) });
    return s;
  }, [data, ctx, fullAccess, tr, dual]);

  const donut = useMemo(() => {
    if (!data) return null;
    const segs = [{ label: tr("مبيعات", "Sales"), value: toNum(ctx, data.sales), color: COLORS.sales, raw: data.sales }];
    if (fullAccess) segs.push({ label: tr("مشتريات", "Purchases"), value: toNum(ctx, data.purchases), color: COLORS.purchases, raw: data.purchases });
    if (data.profit) segs.push({ label: tr("مصروفات", "Expenses"), value: toNum(ctx, data.profit.expenses > 0n ? data.profit.expenses : 0n), color: COLORS.expenses, raw: data.profit.expenses });
    const total = segs.reduce((t, s) => t + s.value, 0);
    return segs.map((s) => ({ ...s, pct: total > 0 ? Math.round((s.value / total) * 100) : 0 }));
  }, [data, ctx, fullAccess, tr]);

  const Chevron = lang === "ar" ? ChevronLeft : ChevronRight;
  const visibleSections = SECTIONS.filter((s) => !s.full || fullAccess);
  const profitToday = today?.profit ?? null;
  const { fx } = useFx(ctx.orgId);
  let fxLine = "";
  if (fx && otherCurrency(ctx.currency, fx)) {
    try { fxLine = `1$ = ${formatRate(fx.rate)}`; } catch { fxLine = `1$ = ${fx.rate}`; }
  }

  return (
    <div className="space-y-5">
      {/* Phone welcome + quick sections (mirrors the mobile mockup) */}
      <section className="space-y-4 lg:hidden">
        <div className="p-welcome p-rise">
          <div className="relative z-[1]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-white/20 ring-1 ring-white/30 backdrop-blur"><Store className="h-6 w-6" /></span>
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-white/80">{greeting(tr)}</div>
                  <h1 className="truncate text-[26px] font-extrabold leading-tight tracking-tight">{ctx.orgName}</h1>
                  {version && <div className="num text-[11px] font-medium text-white/70" dir="auto">{version}</div>}
                </div>
              </div>
              {fxLine && (
                <span className="shrink-0 rounded-2xl bg-white px-3 py-1.5 text-center text-[#1E3A8A] shadow-lg" title={tr("سعر الصرف", "Exchange rate")}>
                  <span className="block text-[10px] font-bold opacity-70">{tr("سعر الصرف", "Exchange rate")}</span>
                  <span className="num block text-[15px] font-extrabold" dir="ltr">{fxLine}</span>
                </span>
              )}
            </div>
            {(() => {
              // «صافي ربح اليوم» = sales − cost of goods sold − expenses, today. Owner/admin/accountant
              // only: the server gives a cashier no profit figure (today.profit is null for them).
              const cards: Array<{ ar: string; en: string; v: bigint | undefined | null; sub: string; icon: React.ReactNode; neg?: boolean }> = [
                { ar: "مبيعات اليوم", en: "Sales today", v: today?.salesToday, sub: today ? tr(`${today.salesCount} فاتورة`, `${today.salesCount} invoices`) : ctx.currency, icon: <TrendingUp className="h-4 w-4" /> },
                ...(fullAccess ? [{ ar: "صافي ربح اليوم", en: "Net profit today", v: profitToday?.net, neg: !!profitToday && profitToday.net < 0n,
                  sub: profitToday?.estimated ? tr("تقديري", "Estimate") : ctx.currency, icon: <PiggyBank className="h-4 w-4" /> }] : []),
                { ar: "في الصندوق", en: "Cash", v: today?.cash, sub: ctx.currency, icon: <Wallet className="h-4 w-4" /> },
                { ar: "الديون", en: "Debts", v: today?.owedToMe, sub: ctx.currency, icon: <HandCoins className="h-4 w-4" /> },
              ];
              return (
                <div className={`mt-4 grid gap-2 ${cards.length === 4 ? "grid-cols-2" : "grid-cols-3"}`}>
                  {cards.map((k) => (
                    <div key={k.ar} className="min-w-0 rounded-2xl bg-white/15 px-2.5 py-2.5 shadow-inner ring-1 ring-white/25 backdrop-blur">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-white/85"><span className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-white/20">{k.icon}</span><span className="truncate">{tr(k.ar, k.en)}</span></div>
                      <div className={`num mt-1.5 truncate text-[19px] font-extrabold ${k.neg ? "text-[#FFC2C8]" : ""}`} dir="ltr">{k.v === undefined || k.v === null ? (todayBusy ? "…" : "—") : <Money ctx={ctx} minor={k.v} code={false} subClassName="!text-[10.5px] !font-bold !text-white/75" />}</div>
                      <div className="truncate text-[10.5px] font-bold text-white/70">{k.sub}</div>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>
      </section>

      {boxes}

      {/* Smart shortcuts: ranked by this user's own habits */}
      <section className="p-card p-rise p-4" aria-label={tr("اختصاراتك الذكية", "Your smart shortcuts")}>
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="p-card-title"><Icon3D name="crown" size={24} />{tr("اختصاراتك الذكية", "Your smart shortcuts")}</div>
          <span className="text-[12px] text-[var(--p-muted)]">{learned ? tr("مرتّبة حسب استخدامك", "Ranked by your use") : tr("تتعلّم من استخدامك", "Learns from your use")}</span>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {shortcuts.map((a, i) => (
            <button key={a.id} type="button" onClick={a.run}
              className={`p-tile !min-h-[88px] !flex-row !justify-start !gap-3 !px-3 text-start ${i === 0 ? "!border-[var(--p-royal)] ring-1 ring-[var(--p-royal)]" : ""}`}>
              <Icon3D name={a.icon} tile={a.tile} size={44} />
              <span className="min-w-0">
                <span className="block text-[14.5px] font-bold leading-snug">{tr(a.ar, a.en)}</span>
                <span className="line-clamp-2 block text-[11.5px] font-medium leading-snug text-[var(--p-muted)]">{tr(a.hintAr, a.hintEn)}</span>
              </span>
            </button>
          ))}
        </div>
      </section>

      <section className="lg:hidden">
        <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
          {visibleSections.filter((s) => !shortcuts.some((a) => a.id === s.tab)).slice(0, 6).map((s, i) => (
            <button key={s.tab} type="button" className={`p-tile p-rise p-rise-${(i % 4) + 1}`} onClick={() => go(s.tab)}>
              <Icon3D name={s.icon} size={46} />
              <span>{tr(s.ar, s.en)}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Today */}
      <section className="p-card p-rise overflow-hidden lg:hidden">
        <TodayPanel ctx={ctx} today={today} busy={todayBusy} onRefresh={onRefreshToday} profitToday={profitToday} go={go} />
      </section>

      {/* Period selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[17px] font-bold">{tr("أداء الأعمال", "Business performance")}</h2>
          <p className="text-[12.5px] text-[var(--p-muted)]">{tr(`خلال ${periodLabel}`, `Last ${periodLabel}`)} · {ctx.currency}{data?.truncated ? ` · ${tr("عرض جزئي لكثرة الفواتير", "partial: too many invoices")}` : ""}</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="p-seg" role="group" aria-label={tr("الفترة", "Period")}>
            {PERIODS.map((p) => <button key={p.id} type="button" aria-pressed={period === p.id} onClick={() => setPeriod(p.id)}>{tr(p.ar, p.en)}</button>)}
          </div>
          <button type="button" className="p-icon-btn !h-10 !w-10" onClick={() => { void load(); onRefreshToday(); }} aria-label={tr("تحديث", "Refresh")}>
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* KPI cards */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6" aria-busy={loading}>
        {!data ? Array.from({ length: fullAccess ? 6 : 3 }, (_, i) => (
          <div key={i} className="p-kpi"><div className="p-skel h-4 w-24" /><div className="p-skel mt-3 h-7 w-40" /><div className="p-skel mt-4 h-4 w-28" /></div>
        )) : kpis.map((k, i) => <KpiCard key={k.id} ctx={ctx} k={k} i={i} />)}
      </section>

      {/* Charts */}
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="p-card p-rise min-w-0 xl:col-span-2">
          <div className="p-card-head">
            <div className="p-card-title"><Icon3D name="reports" size={26} />{tr(`أداء الأعمال خلال ${periodLabel}`, `Performance, last ${periodLabel}`)}</div>
            {series && <ChartLegend items={series.map((s) => ({ label: s.name, color: s.color }))} />}
          </div>
          <div className="overflow-hidden px-3 pb-3 pt-2">
            {series && data ? (
              <LineChart series={series} xLabels={data.series.labels} height={280} yFormat={compactNumber}
                tooltipTitle={(i) => data.series.titles[i] ?? ""} ariaLabel={tr("رسم المبيعات والمشتريات", "Sales and purchases chart")}
                emptyText={tr("لا توجد فواتير مرحّلة في هذه الفترة بعد", "No posted invoices in this period yet")} />
            ) : <div className="p-skel m-3 h-[260px]" />}
          </div>
        </div>
        <div className="p-card p-rise p-rise-2">
          <div className="p-card-head"><div className="p-card-title"><Icon3D name="profit" size={26} />{tr("توزيع العمليات", "Activity mix")}</div></div>
          <div className="flex flex-col items-center gap-4 p-5 sm:flex-row xl:flex-col 2xl:flex-row">
            {donut ? (
              <>
                <DonutChart segments={donut.map((s) => ({ label: s.label, value: s.value, color: s.color, display: dualText(ctx, dual, s.raw) }))}
                  size={176} centerTop={donut.some((s) => s.value > 0) ? "100%" : "—"} centerBottom={periodLabel}
                  ariaLabel={tr("توزيع المبيعات والمشتريات والمصروفات", "Sales, purchases and expenses split")} emptyText={tr("لا بيانات", "No data")} />
                <ul className="w-full min-w-0 flex-1 space-y-3">
                  {donut.map((s) => (
                    <li key={s.label} className="flex items-center gap-2 text-[14px]">
                      <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: s.color }} />
                      <span className="font-semibold">{s.label}</span>
                      <span className="num ms-auto font-bold">{s.pct}%</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : <div className="p-skel h-[176px] w-[176px] rounded-full" />}
          </div>
        </div>
      </section>

      {/* Recent operations · sections · today (desktop) */}
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="p-card p-rise">
          <div className="p-card-head">
            <div className="p-card-title"><Clock3 className="h-5 w-5 text-[var(--p-royal)]" />{tr("أحدث العمليات", "Latest transactions")}</div>
            <button type="button" className="p-link" onClick={() => go("sell")}>{tr("عرض الكل", "View all")}<Chevron className="h-4 w-4" /></button>
          </div>
          <div className="p-3">
            {recent === null ? <div className="space-y-2 p-2">{[0, 1, 2].map((i) => <div key={i} className="p-skel h-12" />)}</div>
              : recent.length ? (
                <ul>
                  {recent.map((r) => (
                    <li key={r.id}>
                      <button type="button" className="p-row" onClick={() => openReceipt(r.id)}>
                        <Icon3D name={r.kind === "sales" ? "sales" : "purchases"} size={36} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-bold">{r.kind === "sales" ? tr("فاتورة مبيعات", "Sales invoice") : tr("فاتورة مشتريات", "Purchase invoice")} <span className="num text-[var(--p-muted)]">#{r.number}</span></span>
                          <span className="block truncate text-[12px] text-[var(--p-muted)]">{r.party ?? (r.kind === "sales" ? tr("بيع نقدي", "Cash sale") : tr("شراء", "Purchase"))} · <span className="num">{new Date(r.createdAt).toLocaleDateString("en-CA")} {clock(new Date(r.createdAt))}</span></span>
                        </span>
                        <span className="text-end">
                          <Amount ctx={ctx} value={r.total} sign={r.kind === "sales" ? "+" : "-"} className={`block text-[15px] font-bold ${r.kind === "sales" ? "p-amount-in" : "p-amount-out"}`} />
                          {r.paid < r.total && <span className="text-[11px] font-bold text-[var(--p-gold)]">{tr("آجل", "Credit")}</span>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : <p className="px-3 py-6 text-center text-sm text-[var(--p-muted)]">{tr("لا عمليات بعد. ابدأ بأول بيعة من زر «إضافة عملية».", "No transactions yet. Start with your first sale.")}</p>}
          </div>
        </div>

        <div className="p-card p-rise p-rise-2 hidden lg:block">
          <div className="p-card-head"><div className="p-card-title">{tr("الأقسام الرئيسية", "Main sections")}</div></div>
          <div className="grid grid-cols-4 gap-2.5 p-4">
            {visibleSections.map((s) => (
              <button key={s.tab} type="button" className="p-tile !min-h-[92px] !text-[12.5px]" onClick={() => go(s.tab)}>
                <Icon3D name={s.icon} size={40} />
                <span>{tr(s.ar, s.en)}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="p-card p-rise p-rise-3 hidden overflow-hidden lg:block">
          <TodayPanel ctx={ctx} today={today} busy={todayBusy} onRefresh={onRefreshToday} profitToday={profitToday} go={go} />
        </div>
      </section>

      {today && today.lowStock.length > 0 && fullAccess && (
        <section className="p-card p-rise p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="p-card-title"><Icon3D name="inventory" size={26} />{tr("أصناف تنفد قريباً", "Running low")}</div>
            <button type="button" className="p-link" onClick={() => go("stock")}>{tr("المخزون", "Inventory")}<Chevron className="h-4 w-4" /></button>
          </div>
          <div className="flex flex-wrap gap-2">
            {today.lowStock.map((p) => (
              <span key={p.name} className="rounded-full bg-[var(--p-red-soft)] px-3 py-1.5 text-[13px] font-semibold text-[var(--p-red)]">{p.name} <span className="num">{qtyText(p.qtyMilli)}</span></span>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** Today's account (same figures and wording rules as the former Today screen). */
function TodayPanel({ ctx, today, busy, onRefresh, profitToday, go }: {
  ctx: ShopContext; today: TodayFigures | null; busy: boolean; onRefresh: () => void; profitToday: TodayFigures["profit"]; go: (t: Tab) => void;
}) {
  const tr = useTr();
  const row = (label: string, v: bigint, out?: boolean, hint?: string) => (
    <div className="flex items-baseline justify-between py-1.5 text-[14px]">
      <span>{label}{hint && <span className="ms-2 text-[12px] text-[var(--p-muted)]">{hint}</span>}</span>
      <Money ctx={ctx} minor={v} sign={out ? "-" : undefined} className={`text-end font-semibold ${out ? "text-[var(--p-red)]" : ""}`} code={false} />
    </div>
  );
  return (
    <div>
      <div className="flex items-center justify-between gap-3 bg-[linear-gradient(135deg,var(--p-gold-soft),transparent)] px-4 py-3">
        <div className="flex items-center gap-3">
          <Icon3D name="profit" size={44} />
          <div>
            <div className="text-[15px] font-bold">{profitToday ? tr("صافي أرباح اليوم", "Today's net profit") : tr("مبيعات اليوم", "Today's sales")}</div>
            <div className="text-[12px] text-[var(--p-muted)]">{tr("حتى الساعة", "As of")} <span className="num">{clock(new Date())}</span></div>
          </div>
        </div>
        <button type="button" onClick={onRefresh} disabled={busy} className="p-icon-btn !h-9 !w-9 !rounded-xl" aria-label={tr("تحديث", "Refresh")}>
          <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
        </button>
      </div>
      <div className="px-4 pb-4 pt-2">
        {!today ? <div className="space-y-2 py-2"><div className="p-skel h-5" /><div className="p-skel h-5" /><div className="p-skel h-9 w-2/3" /></div> : profitToday ? (
          <>
            {row(tr("المبيعات", "Sales"), profitToday.revenue, false, `${today.salesCount} ${tr("فاتورة", "invoices")}`)}
            {row(tr("تكلفة البضاعة المباعة", "Cost of goods sold"), profitToday.cogs, true)}
            {row(tr("المصاريف", "Expenses"), profitToday.expenses, true)}
            <div className="my-2 border-t border-dashed border-[var(--p-line)]" />
            <div className="flex items-end justify-between">
              <span className="text-[15px] font-bold">{tr("ربح اليوم", "Today's profit")}</span>
              <Amount ctx={ctx} value={profitToday.net} className={`text-[30px] font-bold leading-none ${profitToday.net < 0n ? "text-[var(--p-red)]" : "text-[var(--p-green)]"}`} />
            </div>
            {profitToday.estimated && (
              <p className="mt-3 rounded-xl bg-[var(--p-gold-soft)] px-3 py-2 text-[12.5px] leading-6">
                {tr("بعت أصنافاً لم تسجّل سعر شرائها، فالربح تقديري. سجّلها مرة في «شراء» ليصبح دقيقاً.", "Some items sold have no recorded purchase cost, so profit is an estimate. Record them once under Purchases.")}
              </p>
            )}
          </>
        ) : (
          <div className="flex items-end justify-between pt-1">
            <span className="text-[15px] font-bold">{tr("بعت اليوم", "Sold today")}<span className="ms-2 text-xs font-normal text-[var(--p-muted)]">{today.salesCount} {tr("فاتورة", "invoices")}</span></span>
            <Amount ctx={ctx} value={today.salesToday} className="text-[30px] font-bold leading-none text-[var(--p-green)]" />
          </div>
        )}
        {today && (
          <div className="mt-4 grid grid-cols-2 gap-2">
            <button type="button" onClick={() => go("debts")} className="rounded-2xl bg-[var(--p-surface-2)] px-3 py-2.5 text-start">
              <div className="text-[12px] text-[var(--p-muted)]">{tr("الديون", "Debts")}</div>
              <Amount ctx={ctx} value={today.owedToMe} className="text-[16px] font-bold text-[var(--p-gold)]" />
            </button>
            <button type="button" onClick={() => go("debts")} className="rounded-2xl bg-[var(--p-surface-2)] px-3 py-2.5 text-start">
              <div className="text-[12px] text-[var(--p-muted)]">{tr("دين خاص بي", "My debts")}</div>
              <Amount ctx={ctx} value={today.iOwe} className="text-[16px] font-bold text-[var(--p-red)]" />
            </button>
            <div className="col-span-2 flex items-center gap-3 rounded-2xl bg-[var(--p-surface-2)] px-3 py-2.5">
              <Icon3D name="wallet" size={32} />
              <span className="flex-1 text-[13px] font-semibold">{tr("في الصندوق الآن", "Cash in drawer")}</span>
              <Amount ctx={ctx} value={today.cash} className="text-[17px] font-bold" />
            </div>
            {!!today.queued && (
              <p className="col-span-2 rounded-xl bg-[var(--p-gold-soft)] px-3 py-2 text-[12.5px] leading-6">
                {tr(`تشمل الأرقام ${today.queued} عملية محفوظة على الجهاز بانتظار الإرسال.`, `Figures include ${today.queued} operation(s) kept on this device, waiting to be sent.`)}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
