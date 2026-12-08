"use client";

// The three financial statements in the shop's currency with the other currency under each
// figure: profit and loss for a period, the balance sheet and the trial balance at its end,
// and closing a period (owner/admin). Every figure comes from the general ledger, exact.

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { closeBooks, loadFinancialReports, todayISO, type FinancialReportsData, type ShopContext } from "@/lib/shop";
import { balanceSheet, periodRange, profitAndLoss, trialBalance, type Period, type Row } from "@/lib/financial-reports";
import { Money, useFx } from "@/components/premium/fx";
import { useLang, useTr } from "@/components/premium/i18n";
import { localizeErrorText } from "@/lib/rpc-errors";
import { dateText } from "./ShopBits";

type Notify = (kind: "ok" | "err", msg: string) => void;
type View = "pl" | "bs" | "tb";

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
  const [data, setData] = useState<FinancialReportsData | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState<string | null>(null);
  const [closeDate, setCloseDate] = useState(today);
  const [closing, setClosing] = useState(false);

  const load = useCallback(async () => {
    if (range.from > range.to) { setFailed(tr("تاريخ البداية بعد تاريخ النهاية", "The start date is after the end date")); setBusy(false); return; }
    setBusy(true); setFailed(null);
    try { setData(await loadFinancialReports(supabase, ctx, range.from, range.to)); }
    catch (e) { setFailed(localizeErrorText(e instanceof Error ? e.message : String(e))); }
    setBusy(false);
  }, [ctx, range.from, range.to, tr]);
  useEffect(() => { void load(); }, [load, fx?.rate]);

  const cur = ctx.currency;
  const pl = data ? profitAndLoss(data.period, cur) : null;
  const bs = data ? balanceSheet(data.toDate, cur) : null;
  const tb = data ? trialBalance(data.toDate, cur) : null;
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

  const money = (v: bigint) => <Money ctx={ctx} minor={v} className="text-end font-bold" subClassName="text-end" />;
  const line = (label: string, v: bigint, opts: { strong?: boolean; color?: string; key?: string } = {}) => (
    <div key={opts.key ?? label} className={`flex min-w-0 items-start justify-between gap-3 py-2 ${opts.strong ? "border-t border-[var(--p-line,#E5E7EB)] font-bold" : ""}`}>
      <span className="min-w-0 truncate" style={opts.color ? { color: opts.color } : undefined}>{label}</span>
      <span className="shrink-0 text-end" style={opts.color ? { color: opts.color } : undefined}>{money(v)}</span>
    </div>
  );
  const rows = (list: Row[]) => list.map((r) => line(r.name || r.code, r.amount, { key: r.code }));
  const empty = <p className="py-2 text-sm" style={{ color: MUTED }}>{tr("لا شيء", "Nothing")}</p>;

  const tabs: Array<[View, string, string]> = [["pl", "الأرباح والخسائر", "Profit & loss"], ["bs", "الميزانية", "Balance sheet"], ["tb", "ميزان المراجعة", "Trial balance"]];
  const periods: Array<[Period, string, string]> = [["today", "اليوم", "Today"], ["month", "هذا الشهر", "This month"], ["year", "هذه السنة", "This year"], ["custom", "فترة", "Range"]];

  return (
    <section className="print-area rep-print mx-auto w-full max-w-2xl min-w-0 space-y-4 pb-10" data-testid="financial-reports">
      <style>{PRINT_CSS}</style>
      <h2 className="text-lg font-bold">{ctx.orgName} — {tr("القوائم المالية", "Financial statements")}</h2>
      <div className="stmt-noprint flex min-w-0 gap-1 overflow-x-auto rounded-2xl border border-[var(--p-line,#E5E7EB)] bg-[var(--p-surface,#fff)] p-1" role="tablist">
        {tabs.map(([k, ar, en]) => (
          <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}
            className={`min-h-11 flex-1 whitespace-nowrap rounded-xl px-3 text-sm font-bold ${view === k ? "bg-[var(--p-royal,#1D4ED8)] text-white" : "text-[var(--p-muted)]"}`}>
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
          {view === "pl"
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
          {pl.revenue.length ? rows(pl.revenue) : empty}
          {line(tr("مجموع الإيرادات", "Total income"), pl.revenueTotal, { strong: true })}
          {line(tr("تكلفة البضاعة المباعة", "Cost of goods sold"), -pl.cogs)}
          {line(tr("مجمل الربح", "Gross profit"), pl.grossProfit, { strong: true, color: pl.grossProfit < 0n ? RED : undefined })}
          <h3 className="mb-1 mt-4 font-bold">{tr("المصاريف", "Expenses")}</h3>
          {pl.expenses.length ? rows(pl.expenses) : empty}
          {line(tr("مجموع المصاريف", "Total expenses"), -pl.expensesTotal, { strong: true })}
          <div className="mt-3 rounded-2xl p-3" style={{ background: pl.net < 0n ? "rgba(224,36,36,.08)" : "rgba(14,159,110,.08)" }}>
            {line(pl.net < 0n ? tr("صافي الخسارة", "Net loss") : tr("صافي الربح", "Net profit"), pl.net, { strong: true, color: pl.net < 0n ? RED : GREEN })}
          </div>
        </div>
      )}

      {data && bs && view === "bs" && (
        <div className="tile min-w-0 p-4" data-testid="report-bs">
          <h3 className="mb-1 font-bold">{tr("ما يملكه المحل", "What the shop has")}</h3>
          {bs.assets.length ? rows(bs.assets) : empty}
          {line(tr("مجموع الأصول", "Total assets"), bs.assetsTotal, { strong: true })}
          <h3 className="mb-1 mt-4 font-bold">{tr("ما على المحل", "What the shop owes")}</h3>
          {bs.liabilities.length ? rows(bs.liabilities) : empty}
          {line(tr("مجموع الالتزامات", "Total liabilities"), bs.liabilitiesTotal, { strong: true })}
          <h3 className="mb-1 mt-4 font-bold">{tr("حقوق المالك", "Owner's equity")}</h3>
          {rows(bs.equity)}
          {line(tr("أرباح محتجزة ونتيجة الفترة", "Retained and current earnings"), bs.earnings)}
          {line(tr("مجموع الالتزامات وحقوق المالك", "Liabilities and equity"), bs.liabilitiesTotal + bs.equityTotal + bs.earnings, { strong: true })}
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
            <div key={r.code} className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-3 border-b border-[var(--p-line,#E5E7EB)] py-2 text-sm">
              <span className="min-w-0 truncate"><span className="num me-1.5 text-xs" dir="ltr" style={{ color: MUTED }}>{r.code}</span>{r.name}</span>
              <span className="text-end">{r.debit ? <Money ctx={ctx} minor={r.debit} code={false} /> : "—"}</span>
              <span className="text-end">{r.credit ? <Money ctx={ctx} minor={r.credit} code={false} /> : "—"}</span>
            </div>
          ))}
          <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-x-3 pt-2 text-sm font-bold">
            <span>{tr("المجموع", "Total")}</span>
            <span className="text-end"><Money ctx={ctx} minor={tb.debitTotal} code={false} /></span>
            <span className="text-end"><Money ctx={ctx} minor={tb.creditTotal} code={false} /></span>
          </div>
          <Check ok={tb.balanced} okText={tr("الميزان متوازن: مجموع المدين = مجموع الدائن", "Balanced: total debit = total credit")}
            badText={tr("الميزان غير متوازن؛ افتح «فحص البيانات» من الإعدادات", "Not balanced; open the data check in settings")} diff={tb.debitTotal - tb.creditTotal} ctx={ctx} />
        </div>
      )}

      {data && otherCurrencies.length > 0 && (
        <p className="text-xs" style={{ color: MUTED }}>
          {tr(`توجد حركات بعملات أخرى (${otherCurrencies.join("، ")}) تُعرض في قيودها ولا تدخل هذه القوائم.`, `There are entries in other currencies (${otherCurrencies.join(", ")}); they are not part of these statements.`)}
        </p>
      )}

      {data && (
        <div className="stmt-noprint flex gap-2">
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
