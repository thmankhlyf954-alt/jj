"use client";

// The financial reports in the shop's currency with the other currency under each figure: profit
// and loss for a period (against the one before), where the cash went, the balance sheet and the
// trial balance at its end, any account's statement (tap its line), and closing a period
// (owner/admin). Every figure comes from the general ledger, exact.

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { closeBooks, loadFinancialReports, todayISO, type FinancialReportsData, type ShopContext } from "@/lib/shop";
import {
  balanceSheet, periodRange, previousRange, profitAndLoss, profitUsd, reportText, trialBalance, usdAt, type CashGroup, type CashKind, type Period, type Row,
} from "@/lib/financial-reports";
import { pctChange } from "@/lib/dashboard";
import { formatMinor } from "@/lib/money";
import { shareText } from "@/lib/native-share";
import { AccountStatementSheet } from "./AccountStatement";
import { Money, useFx } from "@/components/premium/fx";
import { useLang, useTr } from "@/components/premium/i18n";
import { localizeErrorText } from "@/lib/rpc-errors";
import { dateText } from "./ShopBits";

type Notify = (kind: "ok" | "err", msg: string) => void;
type View = "pl" | "cash" | "bs" | "tb";
type Opened = { id: string; name: string; from: string | null };

const CASH_LABEL: Record<CashKind, [string, string]> = {
  sales: ["مبيعات مقبوضة", "Sales received"], collections: ["ديون محصّلة", "Debts collected"],
  purchases: ["مشتريات مدفوعة", "Purchases paid"], supplier_payments: ["دفعات للموردين", "Paid to suppliers"],
  expenses: ["مصاريف", "Expenses"], sales_returns: ["مرتجعات الزبائن", "Customer refunds"], purchase_returns: ["مرتجعات للموردين", "Supplier refunds"],
  owner: ["مال المالك", "Owner's money"], other_income: ["إيرادات أخرى", "Other income"], count: ["فرق جرد الصندوق", "Till count difference"], other: ["حركات أخرى", "Other"],
};
/** Money that normally goes out coming back in (or the reverse) is a cancelled or returned operation. */
const USUALLY_IN = new Set<CashKind>(["sales", "collections", "purchase_returns", "other_income"]);
const BOTH_WAYS = new Set<CashKind>(["owner", "count", "other"]);

const GREEN = "var(--p-green,#0E9F6E)";
const RED = "var(--p-red,#E02424)";
const MUTED = "var(--p-muted,#6B7280)";

/** A YYYY-MM-DD date as a local Date (midnight), for dateText. */
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`);

// The app's global print rule prints only .print-area at receipt width; statements print full page.
const PRINT_CSS = `@media print {
  @page { size: A4; margin: 12mm; }
  .sama .print-area.rep-print { position: static !important; width: auto !important; }
  .rep-print .stmt-noprint { display: none !important; }
}`;

export function canCloseBooks(ctx: ShopContext): boolean {
  return ctx.role === "owner" || ctx.role === "admin";
}

export function FinancialReports({ ctx, notify }: { ctx: ShopContext; notify: Notify }) {
  const tr = useTr();
  const lang = useLang();
  const { fx } = useFx(ctx.orgId);
  const today = todayISO();
  const [view, setView] = useState<View>("pl");
  const [period, setPeriod] = useState<Period>("month");
  const [custom, setCustom] = useState({ from: `${today.slice(0, 7)}-01`, to: today });
  const range = useMemo(() => periodRange(period, today, custom), [period, today, custom]);
  const prev = useMemo(() => previousRange(period, range), [period, range]);
  // Figures are shown only under the dates they were read for, whatever order the replies come in.
  const asked = `${range.from}:${range.to}`;
  const [loaded, setLoaded] = useState<{ asked: string; data: FinancialReportsData } | null>(null);
  const data = loaded?.asked === asked ? loaded.data : null;
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [closeDate, setCloseDate] = useState(today);
  const [closing, setClosing] = useState(false);
  const [opened, setOpened] = useState<Opened | null>(null);
  const closeAccount = useCallback(() => setOpened(null), []);

  const load = useCallback(async () => {
    if (range.from > range.to) { setFailed(tr("تاريخ البداية بعد تاريخ النهاية", "The start date is after the end date")); setBusy(false); return; }
    setBusy(true); setFailed(null);
    const key = `${range.from}:${range.to}`;
    try { const d = await loadFinancialReports(supabase, ctx, range.from, range.to, prev); setLoaded({ asked: key, data: d }); }
    catch (e) { setFailed(localizeErrorText(e instanceof Error ? e.message : String(e))); }
    setBusy(false);
  }, [ctx, prev, range, tr]);
  useEffect(() => { void load(); }, [load, fx?.rate]);

  const cur = ctx.currency;
  const pl = data ? profitAndLoss(data.period, cur, data.usd) : null;
  const usd = data && pl ? profitUsd(pl, data.usd) : null;
  const before = data?.previous ? profitAndLoss(data.previous, cur) : null;
  const cash = data?.cash ?? null;
  const bs = data ? balanceSheet(data.toDate, cur) : null;
  const tb = data ? trialBalance(data.toDate, cur) : null;
  // A balance is shown in dollars at the rate of its own date, like the period's figures.
  const usdEnd = (v: bigint) => usdAt(v, cur, ctx.decimals, data?.rates.end ?? null);
  const usdStart = (v: bigint) => usdAt(v, cur, ctx.decimals, data?.rates.start ?? null);
  const otherCurrencies = data ? [...new Set(data.toDate.map((a) => a.currency.toUpperCase()))].filter((c) => c !== cur.toUpperCase()) : [];

  const doClose = async () => {
    if (!canCloseBooks(ctx) || closing) return;
    const msg = tr(
      `إقفال الدفتر حتى ${dateText(day(closeDate), lang)}؟ لن تُقبل بعدها أي عملية بتاريخ قبله أو فيه، ولا يمكن إعادة الفتح.`,
      `Close the books through ${dateText(day(closeDate), lang)}? No operation dated on or before it will be accepted, and it cannot be reopened.`,
    );
    if (!window.confirm(msg)) return;
    setClosing(true);
    try {
      const d = await closeBooks(supabase, ctx, closeDate);
      notify("ok", tr(`أُقفل الدفتر حتى ${dateText(day(d), lang)}`, `Books closed through ${dateText(day(d), lang)}`));
      await load();
    } catch (e) { notify("err", localizeErrorText(e instanceof Error ? e.message : String(e))); }
    setClosing(false);
  };

  /** usdMinor: the dollar value at each day's own rate; without it Money shows today's rate. */
  const money = (v: bigint, usdMinor?: bigint | null) => (
    <Money ctx={ctx} minor={v} className="text-end font-bold" subClassName="text-end"
      equiv={usdMinor === undefined || usdMinor === null ? null : { minor: usdMinor, currency: "USD", decimals: 2 }} />
  );
  const equivEnd = (v: bigint) => { const u = usdEnd(v); return u === null ? null : { minor: u, currency: "USD", decimals: 2 }; };
  type LineOpts = { strong?: boolean; color?: string; key?: string; usd?: bigint | null; open?: () => void };
  const line = (label: string, v: bigint, opts: LineOpts = {}) => {
    const color = opts.color ? { color: opts.color } : undefined;
    const body = (
      <>
        <span className="min-w-0 truncate" style={color}>{label}{opts.open && <span aria-hidden className="stmt-noprint ms-1 opacity-50">‹</span>}</span>
        <span className="shrink-0 text-end" style={color}>{money(v, opts.usd)}</span>
      </>
    );
    const cls = `flex w-full min-w-0 items-start justify-between gap-3 py-2 text-start ${opts.strong ? "border-t border-[var(--p-line,#E5E7EB)] font-bold" : ""}`;
    return opts.open
      ? <button key={opts.key ?? label} type="button" className={`${cls} min-h-11`} onClick={opts.open} title={tr("عرض كشف الحساب", "Show the account's statement")}>{body}</button>
      : <div key={opts.key ?? label} className={cls}>{body}</div>;
  };
  // A period report opens the account's lines of that period; a balance opens all of them.
  const opener = (r: { id: string; name: string; code: string }, from: string | null) => (r.id ? () => setOpened({ id: r.id, name: r.name || r.code, from }) : undefined);
  const rows = (list: Row[], from: string | null, usdOf?: (r: Row) => bigint | null) =>
    list.map((r) => line(r.name || r.code, r.amount, { key: r.code, usd: usdOf?.(r), open: opener(r, from) }));
  const cogsAccount = data?.period.find((a) => a.code === "5000" && a.currency.toUpperCase() === cur.toUpperCase());
  const cashName = (g: CashGroup, way: "in" | "out") => {
    const back = !BOTH_WAYS.has(g.kind) && USUALLY_IN.has(g.kind) !== (way === "in");
    return tr(CASH_LABEL[g.kind][0], CASH_LABEL[g.kind][1]) + (back ? tr(" (ملغاة)", " (cancelled)") : "");
  };
  const compare = (label: string, now: bigint, then: bigint, goodUp = true) => {
    const pct = pctChange(now, then);
    const good = now === then ? undefined : (now > then) === goodUp ? GREEN : RED;
    return (
      <div key={label} className="flex min-w-0 items-start justify-between gap-3 py-1.5 text-sm">
        <span className="min-w-0 truncate">{label}</span>
        <span className="flex shrink-0 items-start gap-2 text-end">
          <span className="num whitespace-nowrap" dir="ltr">{then < 0n ? "−" : ""}{formatMinor(then < 0n ? -then : then, ctx.decimals)}</span>
          <span className="num min-w-14 font-bold" dir="ltr" style={{ color: good }}>{pct === null ? "—" : `${pct > 0 ? "+" : ""}${pct}%`}</span>
        </span>
      </div>
    );
  };

  const minus = (v: bigint | null) => (v === null ? null : -v);
  const usdSum = (list: CashGroup[]) => (list.length && list.every((g) => g.usd !== null) ? list.reduce((t, g) => t + (g.usd ?? 0n), 0n) : null);

  const share = () => {
    if (!data || !pl || !bs || !tb) return;
    const amount = (v: bigint) => `${v < 0n ? "-" : ""}${formatMinor(v < 0n ? -v : v, ctx.decimals)} ${cur}`;
    const span = view === "bs" || view === "tb" ? dateText(day(range.to), lang) : `${dateText(day(range.from), lang)} - ${dateText(day(range.to), lang)}`;
    const named = (list: Row[], sign = 1n): Array<[string, bigint]> => list.map((r) => [r.name || r.code, r.amount * sign]);
    const title = tabs.find(([k]) => k === view)!;
    const lines: Array<[string, bigint] | null> =
      view === "pl" ? [...named(pl.revenue), [tr("تكلفة البضاعة المباعة", "Cost of goods sold"), -pl.cogs], [tr("مجمل الربح", "Gross profit"), pl.grossProfit], null,
        ...named(pl.expenses, -1n), null, [pl.net < 0n ? tr("صافي الخسارة", "Net loss") : tr("صافي الربح", "Net profit"), pl.net]]
      : view === "cash" ? (cash ? [[tr("رصيد البداية", "Opening balance"), cash.opening], null, ...cash.moneyIn.map((g): [string, bigint] => [cashName(g, "in"), g.amount]),
        ...cash.moneyOut.map((g): [string, bigint] => [cashName(g, "out"), -g.amount]), null, [tr("رصيد النهاية", "Closing balance"), cash.closing]] : [])
      : view === "bs" ? [...named(bs.assets), [tr("مجموع الأصول", "Total assets"), bs.assetsTotal], null, ...named(bs.liabilities), ...named(bs.equity),
        [tr("أرباح محتجزة ونتيجة الفترة", "Retained and current earnings"), bs.earnings], null,
        [tr("مجموع الالتزامات وحقوق المالك", "Liabilities and equity"), bs.liabilitiesTotal + bs.equityTotal + bs.earnings]]
      : tb.rows.map((r) => [`${r.code} ${r.name}`, r.debit - r.credit]);
    void shareText(tr(title[1], title[2]), reportText(`${ctx.orgName} - ${tr(title[1], title[2])}`, span, lines, amount))
      .catch((e: unknown) => notify("err", localizeErrorText(e instanceof Error ? e.message : String(e))));
  };

  const empty = <p className="py-2 text-sm" style={{ color: MUTED }}>{tr("لا شيء", "Nothing")}</p>;

  const tabs: Array<[View, string, string]> = [["pl", "الأرباح والخسائر", "Profit & loss"], ["cash", "حركة الصندوق", "Cash flow"], ["bs", "الميزانية", "Balance sheet"], ["tb", "ميزان المراجعة", "Trial balance"]];
  const periods: Array<[Period, string, string]> = [["today", "اليوم", "Today"], ["month", "هذا الشهر", "This month"], ["year", "هذه السنة", "This year"], ["custom", "فترة", "Range"]];

  return (
    <section className="print-area rep-print mx-auto w-full max-w-2xl min-w-0 space-y-4 pb-10" data-testid="financial-reports">
      <style>{PRINT_CSS}</style>
      <h2 className="text-lg font-bold">{ctx.orgName} — {tr("القوائم المالية", "Financial statements")}</h2>
      <div className="stmt-noprint flex min-w-0 gap-1 overflow-x-auto rounded-2xl border border-[var(--p-line,#E5E7EB)] bg-[var(--p-surface,#fff)] p-1" role="tablist">
        {tabs.map(([k, ar, en]) => (
          <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}
            className={`min-h-11 flex-1 whitespace-nowrap rounded-xl px-2 text-[13px] font-bold ${view === k ? "bg-[var(--p-royal,#1D4ED8)] text-white" : "text-[var(--p-muted)]"}`}>
            {tr(ar, en)}
          </button>
        ))}
      </div>

      <div className="stmt-noprint card min-w-0 space-y-3 p-3">
        <div className="flex min-w-0 flex-wrap gap-1.5" role="group" aria-label={tr("الفترة", "Period")}>
          {periods.map(([k, ar, en]) => (
            <button key={k} type="button" aria-pressed={period === k} onClick={() => setPeriod(k)}
              className={`min-h-9 rounded-full border px-3 text-sm font-semibold ${period === k ? "border-transparent bg-[var(--p-royal,#1D4ED8)] text-white" : "border-[var(--p-line,#E5E7EB)]"}`}>
              {tr(ar, en)}
            </button>
          ))}
        </div>
        {period === "custom" && (
          <div className="grid min-w-0 grid-cols-2 gap-2">
            <label className="min-w-0 text-xs" style={{ color: MUTED }}>{tr("من", "From")}
              <input type="date" className="field mt-1" value={custom.from} max={today} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            </label>
            <label className="min-w-0 text-xs" style={{ color: MUTED }}>{tr("إلى", "To")}
              <input type="date" className="field mt-1" value={custom.to} max={today} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
            </label>
          </div>
        )}
        <p className="text-xs" style={{ color: MUTED }}>
          {view === "pl" || view === "cash"
            ? tr(`من ${dateText(day(range.from), lang)} إلى ${dateText(day(range.to), lang)}`, `${dateText(day(range.from), lang)} to ${dateText(day(range.to), lang)}`)
            : tr(`كما في ${dateText(day(range.to), lang)}`, `As at ${dateText(day(range.to), lang)}`)}
        </p>
      </div>

      {busy && !data && <p className="py-6 text-center text-sm" style={{ color: MUTED }}>{tr("جارٍ التحميل…", "Loading…")}</p>}
      {failed && (
        <div className="tile p-4 text-sm" role="alert">
          <p style={{ color: RED }}>{failed}</p>
          <button type="button" className="btn btn-soft mt-3" onClick={() => void load()}>{tr("إعادة المحاولة", "Retry")}</button>
        </div>
      )}

      {data && pl && view === "pl" && (
        <div className="tile min-w-0 p-4" data-testid="report-pl">
          <h3 className="mb-1 font-bold">{tr("المبيعات والإيرادات", "Sales and income")}</h3>
          {pl.revenue.length ? rows(pl.revenue, range.from, usd ? (r) => usd.of(r.code) : undefined) : empty}
          {line(tr("مجموع الإيرادات", "Total income"), pl.revenueTotal, { strong: true, usd: usd?.revenueTotal })}
          {line(tr("تكلفة البضاعة المباعة", "Cost of goods sold"), -pl.cogs, { usd: usd ? -usd.cogs : null, open: cogsAccount ? opener(cogsAccount, range.from) : undefined })}
          {line(tr("مجمل الربح", "Gross profit"), pl.grossProfit, { strong: true, usd: usd?.grossProfit, color: pl.grossProfit < 0n ? RED : undefined })}
          <h3 className="mb-1 mt-4 font-bold">{tr("المصاريف", "Expenses")}</h3>
          {pl.expenses.length ? rows(pl.expenses, range.from, usd ? (r) => usd.of(r.code) : undefined) : empty}
          {line(tr("مجموع المصاريف", "Total expenses"), -pl.expensesTotal, { strong: true, usd: usd ? -usd.expensesTotal : null })}
          <div className="mt-3 rounded-2xl p-3" style={{ background: pl.net < 0n ? "rgba(224,36,36,.08)" : "rgba(14,159,110,.08)" }}>
            {line(pl.net < 0n ? tr("صافي الخسارة", "Net loss") : tr("صافي الربح", "Net profit"), pl.net, { strong: true, usd: usd?.net, color: pl.net < 0n ? RED : GREEN })}
          </div>
          {cur.toUpperCase() !== "USD" && (
            <p className="mt-2 text-xs" style={{ color: MUTED }} data-testid="pl-usd-note">
              {usd ? tr("قيمة الدولار محسوبة بسعر يوم كل عملية، والمرتجع بسعر يوم بيعه.", "Dollar values use the rate of each operation's own day; a return uses its sale's.")
                : tr("قيمة الدولار بسعر اليوم.", "Dollar values use today's rate.")}
            </p>
          )}
        </div>
      )}

      {data && pl && before && view === "pl" && (
        <div className="tile min-w-0 p-4" data-testid="report-compare">
          <h3 className="font-bold">{tr("مقارنة بالفترة السابقة", "Against the period before")}</h3>
          <p className="mb-1 text-xs" style={{ color: MUTED }}>
            {tr(`من ${dateText(day(prev.from), lang)} إلى ${dateText(day(prev.to), lang)}`, `${dateText(day(prev.from), lang)} to ${dateText(day(prev.to), lang)}`)}
          </p>
          {compare(tr("الإيرادات", "Income"), pl.revenueTotal, before.revenueTotal)}
          {compare(tr("مجمل الربح", "Gross profit"), pl.grossProfit, before.grossProfit)}
          {compare(tr("المصاريف", "Expenses"), pl.expensesTotal, before.expensesTotal, false)}
          {compare(tr("صافي الربح", "Net profit"), pl.net, before.net)}
        </div>
      )}

      {data && view === "cash" && !cash && (
        <p className="tile p-4 text-sm" role="alert">{tr("تعذر تحميل حركة الصندوق الآن. أعد المحاولة بعد قليل.", "The cash flow could not be loaded. Try again shortly.")}</p>
      )}
      {cash && view === "cash" && (
        <div className="tile min-w-0 p-4" data-testid="report-cash">
          {line(tr("رصيد البداية", "Opening balance"), cash.opening, { usd: usdStart(cash.opening) })}
          <h3 className="mb-1 mt-4 font-bold">{tr("دخل إلى الصندوق", "Money in")}</h3>
          {cash.moneyIn.length ? cash.moneyIn.map((g) => line(cashName(g, "in"), g.amount, { key: g.kind, usd: g.usd })) : empty}
          {line(tr("مجموع الداخل", "Total in"), cash.inTotal, { strong: true, color: GREEN, usd: usdSum(cash.moneyIn) })}
          <h3 className="mb-1 mt-4 font-bold">{tr("خرج من الصندوق", "Money out")}</h3>
          {cash.moneyOut.length ? cash.moneyOut.map((g) => line(cashName(g, "out"), -g.amount, { key: g.kind, usd: minus(g.usd) })) : empty}
          {line(tr("مجموع الخارج", "Total out"), -cash.outTotal, { strong: true, color: RED, usd: minus(usdSum(cash.moneyOut)) })}
          {line(tr("رصيد النهاية", "Closing balance"), cash.closing, { strong: true, usd: usdEnd(cash.closing) })}
          <Check ok={cash.balanced} okText={tr("مطابق: البداية + الداخل − الخارج = النهاية", "It adds up: opening + in − out = closing")}
            badText={tr("الحركة لا تطابق الرصيد؛ افتح «فحص البيانات» من الإعدادات", "It does not add up; open the data check in settings")} diff={cash.difference} ctx={ctx} />
          {cur.toUpperCase() !== "USD" && (
            <p className="mt-2 text-xs" style={{ color: MUTED }}>{cash.rated && data?.rates.start && data.rates.end ? tr("الدولار: الداخل والخارج بسعر يوم كل عملية، وكل رصيد بسعر يومه.", "Dollars: in and out at each operation's own day rate, each balance at its own date's.")
              : cash.rated ? tr("الدولار: الداخل والخارج بسعر يوم كل عملية. الرصيد الذي لا سعر محفوظ لتاريخه بسعر اليوم.", "Dollars: in and out at each operation's own day rate. A balance with no rate saved for its date uses today's.")
              : tr("قيمة الدولار بسعر اليوم: بعض العمليات أقدم من أول سعر صرف محفوظ.", "Dollar values use today's rate: some operations are older than the first saved rate.")}</p>
          )}
        </div>
      )}

      {data && bs && view === "bs" && (
        <div className="tile min-w-0 p-4" data-testid="report-bs">
          <h3 className="mb-1 font-bold">{tr("ما يملكه المحل", "What the shop has")}</h3>
          {bs.assets.length ? rows(bs.assets, null, (r) => usdEnd(r.amount)) : empty}
          {line(tr("مجموع الأصول", "Total assets"), bs.assetsTotal, { strong: true, usd: usdEnd(bs.assetsTotal) })}
          <h3 className="mb-1 mt-4 font-bold">{tr("ما على المحل", "What the shop owes")}</h3>
          {bs.liabilities.length ? rows(bs.liabilities, null, (r) => usdEnd(r.amount)) : empty}
          {line(tr("مجموع الالتزامات", "Total liabilities"), bs.liabilitiesTotal, { strong: true, usd: usdEnd(bs.liabilitiesTotal) })}
          <h3 className="mb-1 mt-4 font-bold">{tr("حقوق المالك", "Owner's equity")}</h3>
          {rows(bs.equity, null, (r) => usdEnd(r.amount))}
          {line(tr("أرباح محتجزة ونتيجة الفترة", "Retained and current earnings"), bs.earnings, { usd: usdEnd(bs.earnings) })}
          {line(tr("مجموع الالتزامات وحقوق المالك", "Liabilities and equity"), bs.liabilitiesTotal + bs.equityTotal + bs.earnings, { strong: true, usd: usdEnd(bs.liabilitiesTotal + bs.equityTotal + bs.earnings) })}
          <Check ok={bs.balanced} okText={tr("الميزانية متوازنة: الأصول = الالتزامات + حقوق المالك", "Balanced: assets = liabilities + equity")}
            badText={tr("الميزانية غير متوازنة؛ افتح «فحص البيانات» من الإعدادات", "Not balanced; open the data check in settings")} diff={bs.difference} ctx={ctx} />
        </div>
      )}

      {data && tb && view === "tb" && (
        <div className="tile min-w-0 overflow-hidden p-4" data-testid="report-tb">
          <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-3 border-b border-[var(--p-line,#E5E7EB)] pb-2 text-xs font-bold" style={{ color: MUTED }}>
            <span>{tr("الحساب", "Account")}</span><span className="text-end">{tr("مدين", "Debit")}</span><span className="text-end">{tr("دائن", "Credit")}</span>
          </div>
          {tb.rows.length === 0 && empty}
          {tb.rows.map((r) => (
            <button key={r.code} type="button" disabled={!r.id} onClick={opener(r, null)} className="grid w-full grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-3 border-b border-[var(--p-line,#E5E7EB)] py-2 text-start text-sm">
              <span className="min-w-0 truncate"><span className="num me-1.5 text-xs" dir="ltr" style={{ color: MUTED }}>{r.code}</span>{r.name}</span>
              <span className="text-end">{r.debit ? <Money ctx={ctx} minor={r.debit} code={false} equiv={equivEnd(r.debit)} /> : "—"}</span>
              <span className="text-end">{r.credit ? <Money ctx={ctx} minor={r.credit} code={false} equiv={equivEnd(r.credit)} /> : "—"}</span>
            </button>
          ))}
          <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-3 pt-2 text-sm font-bold">
            <span>{tr("المجموع", "Total")}</span>
            <span className="text-end"><Money ctx={ctx} minor={tb.debitTotal} code={false} equiv={equivEnd(tb.debitTotal)} /></span>
            <span className="text-end"><Money ctx={ctx} minor={tb.creditTotal} code={false} equiv={equivEnd(tb.creditTotal)} /></span>
          </div>
          <Check ok={tb.balanced} okText={tr("الميزان متوازن: مجموع المدين = مجموع الدائن", "Balanced: total debit = total credit")}
            badText={tr("الميزان غير متوازن؛ افتح «فحص البيانات» من الإعدادات", "Not balanced; open the data check in settings")} diff={tb.debitTotal - tb.creditTotal} ctx={ctx} />
        </div>
      )}

      {data && (view === "bs" || view === "tb") && cur.toUpperCase() !== "USD" && (
        <p className="text-xs" style={{ color: MUTED }} data-testid="balance-usd-note">
          {data.rates.end ? tr(`قيمة الدولار بسعر صرف ${dateText(day(range.to), lang)}.`, `Dollar values use the rate of ${dateText(day(range.to), lang)}.`)
            : tr("قيمة الدولار بسعر اليوم: لا سعر صرف محفوظ لذلك التاريخ.", "Dollar values use today's rate: no rate was saved for that date.")}
        </p>
      )}
      {data && otherCurrencies.length > 0 && (
        <p className="text-xs" style={{ color: MUTED }}>
          {tr(`توجد حركات بعملات أخرى (${otherCurrencies.join("، ")}) تُعرض في قيودها ولا تدخل هذه القوائم.`, `There are entries in other currencies (${otherCurrencies.join(", ")}); they are not part of these statements.`)}
        </p>
      )}

      {data && (
        <div className="stmt-noprint flex gap-2">
          <button type="button" className="btn btn-primary flex-1" onClick={share}>{tr("مشاركة", "Share")}</button>
          <button type="button" className="btn btn-soft flex-1" onClick={() => window.print()}>{tr("طباعة", "Print")}</button>
        </div>
      )}

      {data && (
        <div className="stmt-noprint card min-w-0 space-y-2 p-4" data-testid="close-books">
          <h3 className="font-bold">{tr("إقفال الفترة", "Close a period")}</h3>
          <p className="text-sm" style={{ color: MUTED }}>
            {data.closedThrough
              ? tr(`الدفتر مقفل حتى ${dateText(day(data.closedThrough), lang)}.`, `Books are closed through ${dateText(day(data.closedThrough), lang)}.`)
              : tr("لم تُقفَل أي فترة بعد.", "No period has been closed yet.")}
            {" "}{tr("بعد الإقفال لا تُقبل أي عملية بتاريخ قبله، فتبقى أرقام الفترة كما هي.", "After closing, nothing dated before it is accepted, so the period's figures stay as they are.")}
          </p>
          {canCloseBooks(ctx) && (
            <div className="flex min-w-0 flex-wrap items-end gap-2">
              <label className="min-w-0 flex-1 text-xs" style={{ color: MUTED }}>{tr("أقفل حتى تاريخ", "Close through")}
                <input type="date" className="field mt-1" value={closeDate} max={today} min={data.closedThrough ?? undefined}
                  onChange={(e) => setCloseDate(e.target.value)} />
              </label>
              <button type="button" className="btn btn-pome min-h-11" disabled={closing || !closeDate} onClick={() => void doClose()}>
                {closing ? tr("جارٍ الإقفال…", "Closing…") : tr("إقفال", "Close")}
              </button>
            </div>
          )}
        </div>
      )}

      {opened && <AccountStatementSheet key={opened.id} ctx={ctx} account={opened} from={opened.from} to={range.to} rates={data?.rates} onClose={closeAccount} />}
    </section>
  );
}

function Check({ ok, okText, badText, diff, ctx }: { ok: boolean; okText: string; badText: string; diff: bigint; ctx: ShopContext }) {
  return (
    <div role="status" className="mt-3 rounded-2xl p-3 text-sm font-semibold" data-balanced={ok ? "yes" : "no"}
      style={{ background: ok ? "rgba(14,159,110,.08)" : "rgba(224,36,36,.08)", color: ok ? GREEN : RED }}>
      {ok ? `✓ ${okText}` : <>⚠ {badText} <Money ctx={ctx} minor={diff} inline /></>}
    </div>
  );
}
