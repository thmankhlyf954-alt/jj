"use client";
// What a customer sees when they open the link the shop sent: their debt, what they settled, what is
// left, the items with the price of one piece, and their payments. Read only; no account needed.
import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Store } from "lucide-react";
import { loadDebtPage, tokenFromHash, type DebtInvoice, type DebtPage } from "@/lib/debt-link";
import { formatMinor } from "@/lib/money";
import { arabicDate, clock, qtyText } from "@/lib/share";
import { parseIssueDate } from "@/lib/statement";
import { supabase } from "@/lib/supabase";
import { useTr } from "@/components/premium/i18n";
import { ShopOwnerLine } from "./InstallApp";
import { Notice, PublicShell } from "./PublicShell";

type State = { s: "loading" } | { s: "none" } | { s: "error" } | { s: "ok"; page: DebtPage };

export function DebtPageView() {
  const tr = useTr();
  const [state, setState] = useState<State>({ s: "loading" });
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const token = tokenFromHash(window.location.hash);
    if (!token) { setState({ s: "none" }); return; }
    setBusy(true);
    try {
      const page = await loadDebtPage(supabase, token);
      setState(page ? { s: "ok", page } : { s: "none" });
    } catch { setState({ s: "error" }); } // never old or partial figures
    setBusy(false);
  }, []);
  useEffect(() => {
    void load();
    const on = () => { setState({ s: "loading" }); void load(); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, [load]);

  if (state.s === "loading") return <PublicShell><p className="py-16 text-center text-[var(--p-muted)]" role="status">{tr("جارِ التحميل…", "Loading…")}</p></PublicShell>;
  if (state.s === "none") return <PublicShell><Notice title={tr("الرابط لا يعمل", "This link does not work")} body={tr("ربما أوقفه المحل أو غيّره. اطلب من صاحب المحل رابطاً جديداً.", "The shop may have stopped or replaced it. Ask the shop for a new link.")} /></PublicShell>;
  if (state.s === "error") return (
    <PublicShell>
      <Notice title={tr("تعذر تحميل الديون", "Could not load the debts")} body={tr("تحقق من الإنترنت ثم أعد المحاولة.", "Check your connection and try again.")}>
        <button type="button" className="btn btn-primary w-full" disabled={busy} onClick={() => void load()}>{tr("إعادة المحاولة", "Try again")}</button>
      </Notice>
    </PublicShell>
  );

  const { page } = state;
  const dec = (cur: string) => page.accounts.find((a) => a.currency === cur)?.decimals ?? 2;
  const many = page.accounts.length > 1;
  const money = (v: bigint, cur: string) => <span className="num" dir="ltr">{formatMinor(v, dec(cur))}{many ? ` ${cur}` : ""}</span>;
  const at = new Date(page.at);

  return (
    <PublicShell>
      <header className="p-welcome !rounded-2xl !px-3 !py-2.5">
        <div className="relative z-[1] flex items-center justify-between gap-2.5">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white/20 ring-1 ring-white/30"><Store className="h-5 w-5" aria-hidden /></span>
          <div className="min-w-0 flex-1">
            <p className="text-[12.5px] text-white/85">{tr("حسابك لدى", "Your account at")} <b>{page.shop}</b></p>
            <h1 className="mt-0.5 break-words text-[21px] font-extrabold leading-tight">{page.name}</h1>
          </div>
          <button type="button" onClick={() => void load()} disabled={busy} aria-label={tr("تحديث", "Refresh")} className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white/20">
            <RefreshCw className={`h-5 w-5 ${busy ? "animate-spin" : ""}`} />
          </button>
        </div>
        {!Number.isNaN(at.getTime()) && <p className="relative z-[1] mt-2 text-[12px] text-white/85">{tr("الأرقام حتى", "Figures as of")} {arabicDate(at)} <span className="num" dir="ltr">{clock(at)}</span></p>}
      </header>

      {page.accounts.map((a) => (
        <section key={a.currency} className="p-card mt-2 px-3 py-2.5" data-account={a.currency}>
          <p className="text-[13px] font-semibold text-[var(--p-muted)]">{a.left < 0n ? tr("الباقي لك", "Left for you") : tr("الباقي عليك", "Left to pay")}</p>
          <p className={`text-[32px] font-extrabold leading-tight ${a.left > 0n ? "text-[var(--p-red)]" : "text-[var(--p-green)]"}`} data-left>
            <span className="num" dir="ltr">{formatMinor(a.left < 0n ? -a.left : a.left, a.decimals)}</span> <span className="text-[14px] font-bold">{a.currency}</span>
          </p>
          <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-[var(--p-line)] pt-3">
            <div className="min-w-0"><dt className="text-[12.5px] text-[var(--p-muted)]">{tr("مجموع الديون", "All debts")}</dt><dd className="text-[17px] font-bold"><span className="num" dir="ltr" data-total>{formatMinor(a.total, a.decimals)}</span></dd></div>
            <div className="min-w-0"><dt className="text-[12.5px] text-[var(--p-muted)]">{tr("المسدد منها", "Settled")}</dt><dd className="text-[17px] font-bold text-[var(--p-green)]"><span className="num" dir="ltr" data-paid>{formatMinor(a.paid, a.decimals)}</span></dd></div>
          </dl>
          {a.opening !== 0n && <p className="mt-2 text-[12.5px] text-[var(--p-muted)]">{tr("منها دين سابق بلا تفاصيل أغراض:", "Includes an earlier debt with no item details:")} <b>{money(a.opening, a.currency)}</b></p>}
          {a.returned !== 0n && <p className="mt-1 text-[12.5px] text-[var(--p-muted)]">{tr("خُصم منها ثمن أغراض أرجعتها:", "Less the items you returned:")} <b>{money(a.returned, a.currency)}</b></p>}
          {a.refunded !== 0n && <p className="mt-1 text-[12.5px] text-[var(--p-muted)]">{tr("أُعيد لك نقداً، ومطروح من المسدد:", "Given back to you in cash, taken off what you settled:")} <b>{money(a.refunded, a.currency)}</b></p>}
          {a.byRate && <p className="mt-1 text-[12.5px] text-[var(--p-muted)]">{tr("هذا الدين يتبع سعر الصرف، فيتغير الباقي مع السعر.", "This debt follows the exchange rate, so what is left changes with it.")}</p>}
        </section>
      ))}

      <h2 className="mb-1.5 mt-3 px-1 text-[16px] font-extrabold">{tr("الأغراض التي أخذتها", "Items you took")}</h2>
      {page.invoices.length === 0 ? <p className="p-card p-4 text-center text-[14px] text-[var(--p-muted)]">{tr("لا مشتريات مسجّلة.", "No purchases recorded.")}</p>
        : <ul className="space-y-1.5">{page.invoices.map((i) => <Invoice key={i.number} i={i} money={money} />)}</ul>}

      <h2 className="mb-1.5 mt-3 px-1 text-[16px] font-extrabold">{tr("ما سدّدته", "What you paid")}</h2>
      {page.payments.length === 0 ? <p className="p-card p-4 text-center text-[14px] text-[var(--p-muted)]">{tr("لا دفعات مسجّلة.", "No payments recorded.")}</p> : (
        <ul className="p-card divide-y divide-[var(--p-line)] px-3">
          {page.payments.map((p, n) => (
            <li key={n} className="flex items-center justify-between gap-3 py-2 text-[14.5px]">
              <span>{arabicDate(parseIssueDate(p.date))}{p.cancelled && <span className="ms-2 text-[12px] font-bold text-[var(--p-red)]">{tr("أُلغيت", "Cancelled")}</span>}</span>
              <b className={p.cancelled ? "text-[var(--p-muted)] line-through" : "text-[var(--p-green)]"}>{money(p.amount, p.currency)}</b>
            </li>
          ))}
        </ul>
      )}
      {page.more && <p className="mt-3 text-center text-[12.5px] text-[var(--p-muted)]">{tr("تظهر آخر 200 فاتورة و200 دفعة؛ المجاميع أعلاه تشمل كل شيء.", "The latest 200 sales and 200 payments are listed; the totals above cover everything.")}</p>}
      <p className="mt-5 text-center text-[12.5px] leading-6 text-[var(--p-muted)]">{tr("للمشاهدة فقط. إن وجدت خطأ فراجع صاحب المحل. هذا الرابط يخصك، فلا ترسله لغيرك.", "View only. If something is wrong, ask the shop. This link is yours; do not pass it on.")}</p>
      <ShopOwnerLine />
    </PublicShell>
  );
}

function Invoice({ i, money }: { i: DebtInvoice; money: (v: bigint, cur: string) => React.ReactNode }) {
  const tr = useTr();
  return (
    <li className="p-card px-3 py-2.5" data-invoice={i.number}>
      <div className="flex items-baseline justify-between gap-2 text-[13px] text-[var(--p-muted)]">
        <b className="text-[14px] text-[var(--p-text)]">{arabicDate(parseIssueDate(i.date))}</b><span className="num" dir="ltr">{i.number}</span>
      </div>
      <table className="mt-2 w-full text-[14px]">
        <thead><tr className="text-[12px] text-[var(--p-muted)]">
          <th className="pb-1 text-start font-medium">{tr("الغرض", "Item")}</th><th className="px-3 pb-1 text-center font-medium">{tr("العدد", "Qty")}</th><th className="whitespace-nowrap pb-1 text-end font-medium">{tr("سعر القطعة", "Piece price")}</th>
        </tr></thead>
        <tbody>
          {i.items.map((l, n) => (
            <tr key={n} className="border-t border-[var(--p-line)] align-top">
              <td className="break-words py-1.5 pe-2 font-semibold">{l.name}
                {l.returned > 0n && <span className="block text-[12px] font-medium text-[var(--p-red)]">{tr("أرجعت منه", "Returned")} <span className="num" dir="ltr">{qtyText(l.returned)}</span></span>}
                {l.discountBp > 0 && <span className="block text-[12px] font-medium text-[var(--p-muted)]">{tr("خصم", "Discount")} <span className="num" dir="ltr">{l.discountBp / 100}%</span></span>}
                {l.taxBp > 0 && <span className="block text-[12px] font-medium text-[var(--p-muted)]">{tr("ضريبة", "Tax")} <span className="num" dir="ltr">{l.taxBp / 100}%</span></span>}
              </td>
              <td className="px-3 py-1.5 text-center"><span className="num" dir="ltr">{qtyText(l.qty)}</span></td>
              <td className="py-1.5 text-end">{money(l.price, i.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-1.5 flex flex-wrap justify-between gap-x-4 gap-y-1 border-t border-[var(--p-line)] pt-2 text-[13px]">
        <span>{tr("الفاتورة", "Invoice")} <b>{money(i.total, i.currency)}</b></span>
        <span className="text-[var(--p-green)]">{tr("دفعت عندها", "Paid then")} <b>{money(i.paid, i.currency)}</b></span>
        {i.returned > 0n && <span className="text-[var(--p-red)]">{tr("مرتجع", "Returned")} <b>{money(i.returned, i.currency)}</b></span>}
      </div>
    </li>
  );
}
