"use client";
// Premium dashboard: the shop's boxes, every section, the user's shortcuts, today and the latest
// operations. Real figures only, from loadToday; figures of longer periods are in the reports.
import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Clock3, PiggyBank, QrCode, RefreshCw, Store, TrendingUp } from "lucide-react";
import { Money, useFx } from "./fx";
import { formatRate, otherCurrency } from "@/lib/fx";
import { supabase } from "@/lib/supabase";
import { clock, qtyText } from "@/lib/share";
import { loadRecent, type RecentItem, type ShopContext, type TodayFigures } from "@/lib/shop";
import { Icon3D, type Icon3DName } from "./Icon3D";
import { useLang, useTr } from "./i18n";
import type { Tab } from "./types";
import { BrandLine, SectionGrid, SectionsTitle, type QuickAction } from "./Chrome";
import type { NavEntry } from "./nav";
import { versionLabel } from "@/lib/app-update";

/** Every amount on the dashboard shows its equivalent in the other currency under it. */
function Amount({ ctx, value, className = "", sign }: { ctx: ShopContext; value: bigint; className?: string; sign?: "+" | "-" }) {
  return <Money ctx={ctx} minor={value} sign={sign} className={className} subClassName="!text-[11px] !leading-4" />;
}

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

export function Dashboard({ ctx, today, todayBusy, onRefreshToday, fullAccess, go, openReceipt, reloadKey, shortcuts, learned, boxes, guide, sections, onSection, onDebtLink }: {
  ctx: ShopContext; today: TodayFigures | null; todayBusy: boolean; onRefreshToday: () => void;
  fullAccess: boolean; go: (t: Tab) => void; openReceipt: (id: string) => void;
  userName: string; reloadKey: number; shortcuts: QuickAction[]; learned: boolean;
  /** «صناديق المحل» around the shop's card (owner, admin, accountant). */
  boxes?: (shopCard: React.ReactNode) => React.ReactNode;
  /** The first steps of a new shop, above the shortcuts. */
  guide?: React.ReactNode;
  /** Every section this user may open, the same list as «المزيد». */
  sections: NavEntry[]; onSection: (e: NavEntry) => void;
  /** Always among the shortcuts, whatever the habits: send a customer their debt link. */
  onDebtLink?: () => void;
}) {
  const tr = useTr();
  const version = versionLabel(tr);
  const lang = useLang();
  const [recent, setRecent] = useState<RecentItem[] | null>(null);
  const load = useCallback(async () => {
    try { setRecent(await loadRecent(supabase, ctx, 6)); } catch { setRecent([]); }
  }, [ctx]);
  useEffect(() => { void load(); }, [load, reloadKey]);

  const Chevron = lang === "ar" ? ChevronLeft : ChevronRight;
  const visibleSections = SECTIONS.filter((s) => !s.full || fullAccess);
  const profitToday = today?.profit ?? null;
  const { fx } = useFx(ctx.orgId);
  let fxLine = "";
  if (fx && otherCurrency(ctx.currency, fx)) {
    try { fxLine = `1$ = ${formatRate(fx.rate)}`; } catch { fxLine = `1$ = ${fx.rate}`; }
  }

  // The shop's name, the exchange rate, and today's sales and net profit.
  const shopCard = (
    <section className="p-welcome p-rise !rounded-2xl !px-3 !py-2.5" aria-label={ctx.orgName}>
      <div className="relative z-[1]">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-white/20 ring-1 ring-white/30"><Store className="h-5 w-5" /></span>
            <div className="min-w-0">
              <div className="truncate text-[11.5px] font-medium text-white/80">{greeting(tr)}{version && <span className="mx-1.5 opacity-80">· {version}</span>}</div>
              <h1 className="truncate text-[18px] font-extrabold leading-tight tracking-tight">{ctx.orgName}</h1>
            </div>
          </div>
          {fxLine && (
            <span className="shrink-0 rounded-xl px-2.5 py-1 text-center text-[#1E3A8A]" style={{ background: "#FFFFFF" }} title={tr("سعر الصرف", "Exchange rate")}>
              <span className="block text-[9.5px] font-bold opacity-70">{tr("سعر الصرف", "Exchange rate")}</span>
              <span className="num block text-[13.5px] font-extrabold" dir="ltr">{fxLine}</span>
            </span>
          )}
        </div>
        <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/20 pt-1.5 text-[12px]">
          <span className="flex min-w-0 items-center gap-1.5">
            <TrendingUp className="h-3.5 w-3.5 shrink-0 text-white/85" />
            <span className="text-white/85">{tr("مبيعات اليوم", "Sales today")}</span>
            <span className="num font-extrabold" dir="ltr">{today?.salesToday === undefined || today?.salesToday === null ? (todayBusy ? "…" : "—") : <Money ctx={ctx} minor={today.salesToday} code={false} inline subClassName="!text-[10px] !text-white/70" />}</span>
          </span>
          {fullAccess && (
            <span className="flex min-w-0 items-center gap-1.5">
              <PiggyBank className="h-3.5 w-3.5 shrink-0 text-white/85" />
              <span className="text-white/85">{tr("صافي ربح اليوم", "Net profit today")}{profitToday?.estimated ? tr(" (تقديري)", " (estimate)") : ""}</span>
              <span className={`num font-extrabold ${profitToday && profitToday.net < 0n ? "text-[#FFC2C8]" : ""}`} dir="ltr">{!profitToday ? (todayBusy ? "…" : "—") : <Money ctx={ctx} minor={profitToday.net} code={false} inline subClassName="!text-[10px] !text-white/70" />}</span>
            </span>
          )}
        </div>
      </div>
    </section>
  );

  return (
    <div className="space-y-2 lg:space-y-3.5">
      {/* The shop's card first; the owner turns it by hand to the boxes. A cashier has the card alone. */}
      {boxes ? boxes(shopCard) : shopCard}

      {guide}

      {/* Smart shortcuts: ranked by this user's own habits */}
      <section className="p-card p-rise p-2 lg:p-3.5" aria-label={tr("اختصاراتك الذكية", "Your smart shortcuts")}>
        <div className="mb-1.5 flex items-center justify-between gap-2 px-1 lg:mb-3">
          <div className="p-card-title"><Icon3D name="crown" size={24} />{tr("اختصاراتك الذكية", "Your smart shortcuts")}</div>
          <span className="text-[12px] text-[var(--p-muted)]">{learned ? tr("مرتّبة حسب استخدامك", "Ranked by your use") : tr("تتعلّم من استخدامك", "Learns from your use")}</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:gap-2.5">
          {shortcuts.map((a, i) => (
            <button key={a.id} type="button" onClick={a.run}
              className={`p-tile p-sky !min-h-[64px] !flex-row !justify-start !gap-2 !px-2 !py-1.5 text-start ${i === 0 ? "!border-[var(--p-royal)] ring-1 ring-[var(--p-royal)]" : ""}`}>
              <Icon3D name={a.icon} tile={a.tile} size={44} />
              <span className="min-w-0">
                <span className="block text-[14.5px] font-bold leading-snug">{tr(a.ar, a.en)}</span>
                <span className="line-clamp-2 block text-[11.5px] font-medium leading-snug text-[var(--p-muted)]">{tr(a.hintAr, a.hintEn)}</span>
              </span>
            </button>
          ))}
          {onDebtLink && (
            <button type="button" onClick={onDebtLink} className="p-tile p-sky col-span-full !min-h-[56px] !flex-row !justify-start !gap-2 !px-2 !py-1.5 !text-start">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[13px] bg-[#0F8A4B] text-white"><QrCode className="h-6 w-6" aria-hidden /></span>
              <span className="min-w-0">
                <span className="block text-[14.5px] font-bold leading-snug">{tr("رابط ديون الزبون", "Customer debt link")}</span>
                <span className="block text-[11.5px] font-medium leading-snug text-[var(--p-muted)]">{tr("أرسل له رابطاً أو باركوداً يرى به دينه", "Send a link or barcode to check their debt")}</span>
              </span>
            </button>
          )}
        </div>
      </section>

      {/* Phones: every section on the home screen itself. */}
      <section className="lg:hidden" aria-label={tr("كل الأقسام", "All sections")}>
        <div className="mb-2 mt-1"><SectionsTitle /></div>
        <SectionGrid entries={sections} onPick={onSection} />
      </section>

      {/* Today */}
      <section className="p-card p-rise overflow-hidden lg:hidden">
        <TodayPanel ctx={ctx} today={today} busy={todayBusy} onRefresh={onRefreshToday} profitToday={profitToday} go={go} />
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
          <div className="grid grid-cols-3 gap-2.5 p-4">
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
      <div className="p-home-foot lg:hidden"><BrandLine /></div>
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
