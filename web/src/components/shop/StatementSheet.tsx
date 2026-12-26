"use client";
// كشف حساب: every posted sale (customer) or purchase (supplier) of one contact, item by item,
// with the ledger's payments and running balance. Printable (80 mm) and shareable as text.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { FileText, Image as ImageIcon, Printer, QrCode, RotateCcw, Search, Share2 } from "lucide-react";
import { shareNodeAsImage } from "@/lib/share-image";
import { supabase } from "@/lib/supabase";
import { Money as FxMoney } from "@/components/premium/fx";
import { isNative, openExternal, shareText } from "@/lib/native-share";
import { clock, dialCodeFor, normalizePhone, qtyText, whatsappLink } from "@/lib/share";
import { endDebtLink, getLinkedDebt, type ShopContext } from "@/lib/shop";
import type { LinkedDebt } from "@/lib/linked-debt";
import {
  filterInvoices, invoiceRemaining, invoiceReturned, loadStatement, paidLater, movementLabel, parseIssueDate, statementText, sumInvoices,
  type Statement, type StatementPeriod,
} from "@/lib/statement";
import { useLang, useTr } from "@/components/premium/i18n";
import { dateText } from "./ShopBits";
import { DebtLinkSheet } from "./DebtLinkSheet";
import { Sheet, type Notify } from "./ShopScreens";

export type StatementContact = { id: string; name: string; phone: string | null; side: "receivable" | "payable" };

const SURFACE = "var(--p-surface, #fff)";
const LINE = "var(--p-line, var(--line))";
const MUTED = "var(--p-muted, var(--muted))";
const ROYAL = "var(--p-royal, #1769E0)";
const GREEN = "var(--p-green, #18B879)";
const RED = "var(--p-red, #E84B59)";
const GOLD = "var(--p-gold, #E8AD36)";
/** Gold dark enough to read on white. */
const GOLD_TEXT = "#9a6b0b";

// Printing: only the statement, flowing over as many 80 mm pages as it needs (the sheet normally scrolls).
const PRINT_CSS = `@media print {
  body:has(.stmt-print) *:not(:has(.stmt-print)):not(.stmt-print):not(.stmt-print *) { display: none !important; }
  body:has(.stmt-print) *:has(.stmt-print) { position: static !important; display: block !important; max-height: none !important; height: auto !important; min-height: 0 !important; overflow: visible !important; margin: 0 !important; padding: 0 !important; background: none !important; box-shadow: none !important; transform: none !important; }
  .sama .stmt-print { position: static !important; width: 72mm !important; margin: 0 !important; padding: 0 !important; }
  .stmt-print .stmt-card { break-inside: avoid; border-color: #999 !important; }
  .stmt-print .stmt-noprint { display: none !important; }
}`;

/** An amount with its equivalent in the other currency under it (also on the statement picture). */
function Money({ ctx, value, className = "", style }: { ctx: ShopContext; value: bigint; className?: string; style?: CSSProperties }) {
  return <span style={style}><FxMoney ctx={ctx} minor={value} className={className} /></span>;
}

function WhatsAppIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .1-3.3-.8-2.8-1.1-4.5-4-4.6-4.2-.1-.2-1.1-1.5-1.1-2.8 0-1.3.7-2 1-2.3.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.4.6-.4.4c-.1.2-.3.3-.1.6.2.3.8 1.4 1.8 2.2 1.2 1 2.2 1.4 2.5 1.5.3.2.5.1.7-.1l.9-1.1c.2-.3.4-.2.7-.1l2 .9c.3.1.5.2.5.3.1.2.1.7-.1 1.2Z" /></svg>
  );
}

function Skeleton() {
  const bar = (w: string, h = "h-4") => <span className={`block ${h} ${w} animate-pulse rounded-md`} style={{ background: LINE }} />;
  return (
    <div className="space-y-3" role="status" aria-busy="true">
      <div className="tile space-y-3 p-4">{bar("w-1/2", "h-5")}{bar("w-1/3")}<div className="grid grid-cols-3 gap-2">{bar("w-full", "h-12")}{bar("w-full", "h-12")}{bar("w-full", "h-12")}</div></div>
      {[0, 1, 2].map((i) => <div key={i} className="tile space-y-2 p-4">{bar("w-2/5")}{bar("w-full")}{bar("w-4/5")}</div>)}
    </div>
  );
}

export function StatementSheet({ ctx, notify, contact, onClose, onReturn, version = 0 }: {
  ctx: ShopContext; notify: Notify; contact: StatementContact; onClose: () => void;
  /** Opens the sales-return sheet for an invoice (customers only, roles that may return). */
  onReturn?: (invoiceId: string) => void;
  /** Bumped by the parent after a change (e.g. a return) to reload the statement. */
  version?: number;
}) {
  const tr = useTr();
  const lang = useLang();
  const [data, setData] = useState<Statement | null>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const [imgBusy, setImgBusy] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  async function sendImage() {
    if (!paperRef.current) return;
    setImgBusy(true);
    try {
      await shareNodeAsImage(paperRef.current, `${tr("كشف", "statement")}-${contact.name}.png`, tr(`كشف حساب ${contact.name}`, `Statement ${contact.name}`));
    } catch (e) { notify("err", tr("تعذر تجهيز الصورة: ", "Could not prepare the picture: ") + (e instanceof Error ? e.message : String(e))); }
    setImgBusy(false);
  }
  const [failed, setFailed] = useState(false);
  const [period, setPeriod] = useState<StatementPeriod>("all");
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0);
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);

  const sales = contact.side === "receivable";
  // Dollar link (0058): customers only, in a shop that does not already keep its books in dollars.
  const canLink = sales && ctx.currency !== "USD";
  const mayLink = canLink && ["owner", "admin", "accountant"].includes(ctx.role);
  const [linked, setLinked] = useState<LinkedDebt | null>(null);
  const [linkFailed, setLinkFailed] = useState(false);
  // Nothing is shown (or can be sent) before it is known whether the debt follows the dollar.
  const [linkChecked, setLinkChecked] = useState(!canLink);
  const [linkBusy, setLinkBusy] = useState(false);
  useEffect(() => {
    if (!canLink) { setLinkChecked(true); return; }
    let live = true;
    setLinkChecked(false);
    getLinkedDebt(supabase, ctx, contact.id)
      .then((d) => { if (live) { setLinked(d); setLinkFailed(false); } })
      .catch(() => { if (live) { setLinked(null); setLinkFailed(true); } })
      .finally(() => { if (live) setLinkChecked(true); });
    return () => { live = false; };
  }, [canLink, ctx, contact.id, reload, version]);
  // Debts are in lira. A link made by an earlier version can only be ended.
  const unlink = async () => {
    setLinkBusy(true);
    try {
      await endDebtLink(supabase, ctx, contact.id);
      notify("ok", tr("أُلغي ربط الدَّين؛ بقي الرصيد بقيمته بسعر اليوم.", "Unlinked; the balance stays at today's value."));
      setReload((n) => n + 1);
    } catch (e) { notify("err", e instanceof Error ? e.message : tr("حدث خطأ", "Something went wrong")); }
    setLinkBusy(false);
  };

  useEffect(() => {
    let live = true;
    setData(null); setFailed(false);
    loadStatement(supabase, ctx, contact.id, contact.side)
      .then((s) => { if (live) setData(s); })
      .catch((e: unknown) => {
        if (!live) return;
        setFailed(true);
        notifyRef.current("err", e instanceof Error ? e.message : tr("تعذر تحميل كشف الحساب", "Couldn't load the statement"));
      });
    return () => { live = false; };
  }, [ctx, contact.id, contact.side, reload, version, tr]);

  const shown = useMemo(() => (data ? filterInvoices(data.invoices, period, query) : []), [data, period, query]);
  const viewSums = useMemo(() => sumInvoices(shown), [shown]);
  const filtered = period !== "all" || query.trim() !== "";

  const periodLabels: Record<StatementPeriod, [string, string]> = {
    all: ["الكل", "All"], "30d": ["آخر 30 يوماً", "Last 30 days"], month: ["هذا الشهر", "This month"],
  };
  const phone = normalizePhone(contact.phone, dialCodeFor(ctx.currency));
  const now = new Date();

  // A dollar-linked customer owes today's value, not the last booked balance.
  const balance = data ? linked?.due ?? data.totals.balance : 0n;
  const rateDiff = data ? balance - data.totals.balance : 0n;

  const text = () => data ? statementText({
    shop: ctx.orgName, contactName: contact.name, side: contact.side, currency: ctx.currency, decimals: ctx.decimals,
    invoices: shown, totals: data.totals, dueToday: linked?.due, movements: filtered ? undefined : data.movements,
    periodLabel: period !== "all" ? periodLabels[period][0] : query.trim() ? `بحث: ${query.trim()}` : undefined,
  }) : "";

  const balanceColor = data && balance === 0n ? MUTED : sales ? GOLD_TEXT : RED;
  const title = tr(`كشف حساب ${contact.name}`, `Statement — ${contact.name}`);

  return (<>
    <Sheet title={title} onClose={onClose}>
      <style>{PRINT_CSS}</style>
      {(!data || !linkChecked) && !failed ? <Skeleton /> : failed || !data ? (
        <div className="tile flex flex-col items-center gap-3 px-6 py-10 text-center">
          <p className="font-semibold">{tr("تعذر تحميل كشف الحساب", "Couldn't load the statement")}</p>
          <button type="button" className="btn btn-soft" onClick={() => setReload((n) => n + 1)}>{tr("إعادة المحاولة", "Try again")}</button>
        </div>
      ) : (
        <>
          {sales && ctx.role !== "viewer" && (
            <button type="button" className="btn btn-soft mb-2 w-full !min-h-12 font-bold" onClick={() => setLinkOpen(true)}>
              <QrCode className="h-5 w-5" />{tr("رابط الديون والباركود للزبون", "Debt link & barcode for the customer")}
            </button>
          )}
          {/* Controls (not printed) */}
          <div className="mb-3 space-y-2">
            <div className="flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]" role="group" aria-label={tr("الفترة", "Period")}>
              {(Object.keys(periodLabels) as StatementPeriod[]).map((p) => (
                <button key={p} type="button" onClick={() => setPeriod(p)} aria-pressed={period === p}
                  className="chip shrink-0 border px-4 py-2 text-sm font-semibold"
                  style={period === p ? { background: ROYAL, borderColor: ROYAL, color: "#fff" } : { background: SURFACE, borderColor: LINE }}>
                  {tr(periodLabels[p][0], periodLabels[p][1])}
                </button>
              ))}
            </div>
            <label className="relative block">
              <span className="sr-only">{tr("بحث باسم الصنف", "Search by item")}</span>
              <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2" style={{ color: MUTED }} />
              <input className="field !ps-9" type="search" value={query} onChange={(e) => setQuery(e.target.value)}
                placeholder={tr("ابحث باسم الصنف أو رقم الفاتورة", "Search by item name or invoice number")} />
            </label>
          </div>

          <div ref={paperRef} className="paper print-area stmt-print mx-1 mb-6 px-4 pb-6 pt-5">
            {/* Header */}
            <div className="text-center">
              <div className="text-xl font-bold">{ctx.orgName}</div>
              <div className="mt-1 text-sm" style={{ color: MUTED }}>
                {sales ? tr("كشف حساب زبون", "Customer statement") : tr("كشف حساب مورد", "Supplier statement")}
              </div>
              <div className="mt-2 text-lg font-bold">{contact.name}</div>
              {contact.phone && <div className="num text-sm" dir="ltr" style={{ color: MUTED }}>{contact.phone}</div>}
              <div className="mt-1 text-xs" style={{ color: MUTED }}>
                {tr("تاريخ الكشف", "Statement date")}: {dateText(now, lang)} <span className="num" dir="ltr">{clock(now)}</span>
                {period !== "all" && <> · {tr(periodLabels[period][0], periodLabels[period][1])}</>}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-2 text-center">
              <div className="stmt-card rounded-xl border px-2 py-2.5" style={{ borderColor: LINE, background: SURFACE }}>
                <div className="text-[11px]" style={{ color: MUTED }}>{sales ? tr("إجمالي المبيعات", "Total sales") : tr("إجمالي المشتريات", "Total purchases")}</div>
                <Money ctx={ctx} value={data.totals.invoiced} className="mt-0.5 block text-[15px] font-bold" />
              </div>
              <div className="stmt-card rounded-xl border px-2 py-2.5" style={{ borderColor: LINE, background: SURFACE }}>
                <div className="text-[11px]" style={{ color: MUTED }}>{tr("المدفوع", "Paid")}</div>
                <Money ctx={ctx} value={data.totals.paid} className="mt-0.5 block text-[15px] font-bold" style={{ color: GREEN }} />
              </div>
              <div className="stmt-card rounded-xl border-2 px-2 py-2.5" style={{ borderColor: sales ? GOLD : RED, background: SURFACE }}>
                <div className="text-[11px]" style={{ color: MUTED }}>{sales ? tr("الباقي عليه", "Still owes") : tr("الباقي له", "Still owed")}</div>
                <Money ctx={ctx} value={balance} className="mt-0.5 block text-[15px] font-bold" style={{ color: balanceColor }} />
              </div>
            </div>
            {canLink && linked && (
              <div className="stmt-card mt-3 rounded-xl border px-3 py-2.5 text-sm" style={{ borderColor: GREEN, background: SURFACE }}>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-semibold" style={{ color: GREEN }}>{tr("دَين يتبع سعر الصرف", "Dollar-linked debt")}</span>
                      <FxMoney ctx={ctx} minor={linked.linked} currency="USD" className="text-lg font-bold" />
                    </div>
                    {linked.due !== null && (
                      <div className="mt-1 flex items-baseline justify-between gap-2">
                        <span style={{ color: MUTED }}>{tr("المطلوب اليوم", "Due today")} <span className="num text-xs" dir="ltr">(1$ = {linked.rate})</span></span>
                        <Money ctx={ctx} value={linked.due} className="font-bold" style={{ color: GOLD_TEXT }} />
                      </div>
                    )}
                {mayLink && (
                  <button type="button" className="stmt-noprint btn btn-soft mt-2 w-full !min-h-9 text-sm" disabled={linkBusy} onClick={() => void unlink()}>
                    {linkBusy ? "…" : tr("أوقف تتبّع سعر الصرف", "Unlink from the dollar")}
                  </button>
                )}
              </div>
            )}
            {rateDiff !== 0n && (
              <p className="mt-2 text-center text-xs" style={{ color: MUTED }}>
                {tr("فرق سعر الصرف", "Exchange-rate difference")} <Money ctx={ctx} value={rateDiff} className="font-semibold" />
              </p>
            )}
            {linkFailed && (
              <p className="stmt-noprint mt-2 rounded-lg px-3 py-2 text-xs leading-5" style={{ background: "var(--p-gold-soft, var(--warn-soft))", color: GOLD_TEXT }}>
                {tr("تعذر التحقق من ربط الدَّين بالدولار؛ قد لا يكون الباقي بسعر اليوم.", "Couldn't check the dollar link; the balance may not be at today's rate.")}
              </p>
            )}
            {data.totals.opening !== 0n && (
              <p className="mt-2 text-center text-xs" style={{ color: MUTED }}>
                {tr("يشمل رصيداً افتتاحياً", "Includes an opening balance of")} <Money ctx={ctx} value={data.totals.opening} className="font-semibold" />
              </p>
            )}
            {data.movementsFailed && (
              <p className="stmt-noprint mt-2 rounded-lg px-3 py-2 text-xs leading-5" style={{ background: "var(--p-gold-soft, var(--warn-soft))", color: GOLD_TEXT }}>
                {tr("تعذر تحميل الدفعات اللاحقة؛ الأرقام محسوبة من الفواتير فقط.", "Later payments couldn't be loaded; figures are from the invoices only.")}
              </p>
            )}
            {data.returnsFailed && (
              <p className="stmt-noprint mt-2 rounded-lg px-3 py-2 text-xs leading-5" style={{ background: "var(--p-gold-soft, var(--warn-soft))", color: GOLD_TEXT }}>
                {tr("تعذر تحميل المرتجعات؛ الرصيد النهائي صحيح من الدفتر.", "Returns couldn't be loaded; the final balance is still exact from the ledger.")}
              </p>
            )}
            {(data.totals.returned ?? 0n) > 0n && (
              <p className="mt-2 text-center text-xs" style={{ color: MUTED }}>
                {tr("إجمالي المرتجع", "Total returned")} <Money ctx={ctx} value={data.totals.returned ?? 0n} className="font-semibold" />
              </p>
            )}
            {data.truncated && (
              <p className="stmt-noprint mt-2 text-xs" style={{ color: MUTED }}>{tr("تظهر أحدث الفواتير فقط.", "Only the most recent invoices are shown.")}</p>
            )}

            <div className="rule my-4" />

            {/* Invoices */}
            <div className="mb-2 flex items-baseline justify-between">
              <h3 className="text-[15px] font-bold">{sales ? tr("فواتير البيع", "Sales") : tr("فواتير الشراء", "Purchases")} <span className="num text-sm font-normal" dir="ltr" style={{ color: MUTED }}>({shown.length})</span></h3>
              {filtered && shown.length > 0 && <Money ctx={ctx} value={viewSums.invoiced} className="text-sm font-semibold" />}
            </div>

            {!data.invoices.length && !data.movements.length ? (
              <div className="flex flex-col items-center gap-2 py-8 text-center">
                <FileText className="h-8 w-8" style={{ color: MUTED }} aria-hidden />
                <p className="font-semibold">{sales ? tr("لا مبيعات مسجلة لهذا الزبون بعد", "No sales recorded for this customer yet") : tr("لا مشتريات مسجلة من هذا المورد بعد", "No purchases recorded from this supplier yet")}</p>
                <p className="max-w-xs text-sm leading-6" style={{ color: MUTED }}>{tr("عند البيع أو الشراء بالدَّين باسمه تظهر الفاتورة هنا بأصنافها.", "Sales or purchases on credit under this name appear here with their items.")}</p>
              </div>
            ) : !shown.length ? (
              <p className="py-6 text-center text-sm" style={{ color: MUTED }}>
                {data.invoices.length ? tr("لا فواتير تطابق هذا الاختيار.", "No invoices match this filter.") : sales ? tr("لا فواتير بيع.", "No sales invoices.") : tr("لا فواتير شراء.", "No purchase invoices.")}
              </p>
            ) : (
              <ul className="space-y-3">
                {shown.map((inv) => {
                  const rest = invoiceRemaining(inv);
                  const created = new Date(inv.createdAt);
                  return (
                    <li key={inv.id} className="stmt-card rounded-xl border p-3" style={{ borderColor: LINE, background: SURFACE }}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-bold">{dateText(parseIssueDate(inv.date), lang)}{!Number.isNaN(created.getTime()) && <span className="num mx-1.5 font-normal" dir="ltr" style={{ color: MUTED }}>{clock(created)}</span>}</div>
                          <div className="text-xs" style={{ color: MUTED }}>{sales ? tr("فاتورة بيع", "Sale") : tr("فاتورة شراء", "Purchase")} <span className="num" dir="ltr">{inv.number}</span></div>
                        </div>
                        {rest > 0n ? (
                          <span className="chip shrink-0 px-2.5 py-1 text-[11px] font-bold" style={{ background: sales ? "var(--p-gold-soft, #FCF3DF)" : "var(--p-red-soft, #FDE8EA)", color: sales ? GOLD_TEXT : RED }}>
                            {tr("باقي", "Due")} <FxMoney ctx={ctx} minor={rest} code={false} inline />
                          </span>
                        ) : (
                          invoiceReturned(inv).returned >= inv.total ? (
                            <span className="chip shrink-0 px-2.5 py-1 text-[11px] font-bold" style={{ background: "var(--p-red-soft, #FDE8EA)", color: RED }}>{tr("مُرجعة", "Returned")}</span>
                          ) : (
                            <span className="chip shrink-0 px-2.5 py-1 text-[11px] font-bold" style={{ background: "var(--p-green-soft, #E3F7EF)", color: GREEN }}>{tr("مدفوعة", "Paid")}</span>
                          )
                        )}
                      </div>
                      <table className="mt-2 w-full text-[13px]">
                        <thead>
                          <tr className="text-[11px]" style={{ color: MUTED }}>
                            <th className="pb-1 text-start font-medium">{tr("الصنف", "Item")}</th>
                            <th className="pb-1 text-center font-medium">{tr("العدد", "Qty")}</th>
                            <th className="pb-1 text-center font-medium">{tr("السعر", "Price")}</th>
                            <th className="pb-1 text-end font-medium">{tr("المبلغ", "Amount")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {inv.lines.length ? inv.lines.map((l, i) => {
                            const hit = query.trim() && l.name.toLowerCase().includes(query.trim().toLowerCase());
                            return (
                              <tr key={i} className="align-top" style={hit ? { background: "var(--p-royal-soft, #E8F1FD)" } : undefined}>
                                <td className="py-1 pe-2 font-semibold">{l.name}</td>
                                <td className="py-1 text-center"><span className="num" dir="ltr">{qtyText(l.qtyMilli)}</span></td>
                                <td className="py-1 text-center"><FxMoney ctx={ctx} minor={l.unitMinor} code={false} subClassName="!text-[10px]" /></td>
                                <td className="py-1 text-end font-semibold"><FxMoney ctx={ctx} minor={l.total} code={false} subClassName="!text-[10px]" /></td>
                              </tr>
                            );
                          }) : (
                            <tr><td colSpan={4} className="py-1 text-xs" style={{ color: MUTED }}>{tr("بلا أصناف", "No items")}</td></tr>
                          )}
                        </tbody>
                      </table>
                      <div className="mt-2 space-y-0.5 border-t pt-2 text-sm" style={{ borderColor: LINE }}>
                        <div className="flex justify-between font-bold"><span>{tr("المجموع", "Total")}</span><Money ctx={ctx} value={inv.total} /></div>
                        <div className="flex justify-between"><span style={{ color: MUTED }}>{tr("المدفوع عند الفاتورة", "Paid at invoice")}</span><Money ctx={ctx} value={inv.paid} style={{ color: GREEN }} /></div>
                        {paidLater(inv) > 0n && <div className="flex justify-between"><span style={{ color: MUTED }}>{tr("دُفع لاحقاً", "Paid later")}</span><Money ctx={ctx} value={paidLater(inv)} style={{ color: GREEN }} /></div>}
                        {(inv.returns ?? []).map((r) => (
                          <div key={r.number} className="flex justify-between" style={{ color: RED }}>
                            <span>{tr("مرتجع", "Return")} <span className="num text-xs" dir="ltr">{r.number}</span> <span className="text-xs" style={{ color: MUTED }}>{dateText(parseIssueDate(r.date), lang)}</span></span>
                            <FxMoney ctx={ctx} minor={-r.total} code={false} />
                          </div>
                        ))}
                        {rest > 0n && <div className="flex justify-between font-semibold"><span>{tr("الباقي", "Remaining")}</span><Money ctx={ctx} value={rest} style={{ color: sales ? GOLD_TEXT : RED }} /></div>}
                      </div>
                      {onReturn && (
                        <button type="button" className="stmt-noprint btn btn-soft mt-2 w-full !min-h-9 text-sm" onClick={() => onReturn(inv.id)}>
                          <RotateCcw className="h-4 w-4" />{sales ? tr("مرتجع من هذه الفاتورة", "Return items from this invoice") : tr("إرجاع بضاعة للمورد", "Return goods to the supplier")}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {filtered && shown.length > 0 && (
              <div className="mt-3 space-y-0.5 text-sm">
                <div className="flex justify-between"><span style={{ color: MUTED }}>{tr("مجموع الفواتير المعروضة", "Total of shown invoices")}</span><Money ctx={ctx} value={viewSums.invoiced} className="font-semibold" /></div>
                <div className="flex justify-between"><span style={{ color: MUTED }}>{tr("المدفوع عليها", "Paid on them")}</span><Money ctx={ctx} value={viewSums.paid} className="font-semibold" /></div>
              </div>
            )}

            {/* Ledger movements (whole history, independent of the filter) */}
            {!filtered && data.movements.length > 0 && (
              <>
                <div className="rule my-4" />
                <h3 className="mb-2 text-[15px] font-bold">{tr("الدفعات والحركات", "Payments & movements")}</h3>
                <ul className="divide-y" style={{ borderColor: LINE }}>
                  {data.movements.map((m) => {
                    const d = new Date(m.createdAt);
                    const ok = !Number.isNaN(d.getTime());
                    return (
                      <li key={m.id} className="flex items-center gap-3 py-2" style={{ borderColor: LINE }}>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold">
                            {movementLabel(m.kind, lang)}
                            {m.invoiceNumber && <span className="num mx-1.5 text-xs font-normal" dir="ltr" style={{ color: MUTED }}>{m.invoiceNumber}</span>}
                          </span>
                          {ok && <span className="block text-xs" style={{ color: MUTED }}>{dateText(d, lang)} <span className="num" dir="ltr">{clock(d)}</span></span>}
                        </span>
                        <span className="text-end">
                          <span className="block text-sm font-bold" style={{ color: m.direction === -1 ? GREEN : "inherit" }}>
                            <FxMoney ctx={ctx} minor={m.amount} sign={m.direction === -1 ? "-" : "+"} code={false} />
                          </span>
                          <span className="block text-[11px]" style={{ color: MUTED }}>{tr("الرصيد", "Balance")} <FxMoney ctx={ctx} minor={m.balanceAfter} code={false} inline /></span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}

            <div className="rule my-4" />
            <div className="flex items-baseline justify-between">
              <span className="font-bold">{sales ? tr("الرصيد المتبقي عليه", "Balance owed to you") : tr("الرصيد المتبقي له", "Balance you owe")}</span>
              <Money ctx={ctx} value={balance} className="text-2xl font-bold" style={{ color: balanceColor }} />
            </div>
            <p className="mt-4 text-center text-sm" style={{ color: MUTED }}>{tr("شكراً لتعاملكم", "Thank you for your business")}</p>
            <p className="mt-1 text-center text-[11px]" style={{ color: MUTED }}>{tr("تم إنشاء الكشف ببرنامج سما المحاسبي", "Statement made with Sama accounting app")}</p>
          </div>

          {/* Actions: the statement goes to the customer as a picture first, text stays as a fallback. */}
          <button type="button" disabled={imgBusy} className="btn mb-2 w-full !min-h-14 !bg-[#0F8A4B] text-base font-bold !text-white" onClick={() => void sendImage()}>
            <ImageIcon className="h-5 w-5" />{imgBusy ? tr("جارِ تجهيز الصورة…", "Preparing the picture…") : tr("إرسال الكشف كصورة (واتساب)", "Send as a picture (WhatsApp)")}
          </button>
          <div className={`grid gap-2 ${["grid-cols-1", "grid-cols-2", "grid-cols-3"][(isNative() ? 0 : 1) + (phone ? 1 : 0)]}`}>
            {!isNative() && (
              <button type="button" className="btn btn-soft" onClick={() => window.print()}><Printer className="h-4 w-4" />{tr("طباعة", "Print")}</button>
            )}
            <button type="button" className="btn btn-primary" onClick={() => void shareText(tr("كشف حساب", "Statement"), text()).catch((e: unknown) => notify("err", e instanceof Error ? e.message : tr("حدث خطأ", "Something went wrong")))}>
              <Share2 className="h-4 w-4" />{tr("مشاركة نصاً", "Share text")}
            </button>
            {phone && (
              <button type="button" className="btn btn-mint" onClick={() => openExternal(whatsappLink(phone, text()))}><WhatsAppIcon />{tr("واتساب نصاً", "WhatsApp text")}</button>
            )}
          </div>
          {isNative() && <p className="mt-3 text-center text-xs leading-5" style={{ color: MUTED }}>{tr("للطباعة على طابعة حرارية: «مشاركة» ثم اختر تطبيق الطابعة.", "To print on a thermal printer: tap “Share”, then choose the printer app.")}</p>}
        </>
      )}
    </Sheet>
    {/* Beside the statement, not inside it: sheets are never nested. */}
    {linkOpen && <DebtLinkSheet ctx={ctx} contact={contact} notify={notify} onClose={() => setLinkOpen(false)} />}
  </>);
}
