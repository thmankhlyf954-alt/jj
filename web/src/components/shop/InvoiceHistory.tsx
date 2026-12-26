"use client";
// «سجل الفواتير»: outgoing (sales) and incoming (purchase) invoices only, newest first, as simple
// cards. Tapping one opens its receipt (share as a picture, WhatsApp, print, return).
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { readCopyKey, withCopy } from "@/lib/offline-read";
import { invoiceSearchFilter, mergeById, normSearch as norm } from "@/lib/invoice-search";
import type { ShopContext } from "@/lib/shop";
import { useLang, useTr } from "@/components/premium/i18n";
import { Icon3D } from "@/components/premium/Icon3D";
import { Money } from "@/components/premium/fx";

const PAGE = 30;

export type InvoiceKind = "sales" | "purchases";

type Row = { id: string; number: string; party_name: string | null; currency: string; created_at: string; total_minor: string; paid_minor: string };

function when(at: string, lang: "ar" | "en") {
  return new Date(at).toLocaleString(lang === "ar" ? "ar-SY-u-nu-latn" : "en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}


export function InvoiceHistory({ ctx, kind, onKind, openReceipt, reloadKey }: {
  /** Changes after a sale, a return or a cancellation: the newest page is read again. */
  reloadKey?: number;
  ctx: ShopContext; kind: InvoiceKind; onKind: (k: InvoiceKind) => void; openReceipt: (id: string) => void;
}) {
  const tr = useTr();
  const lang = useLang();
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(true);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [savedCopy, setSavedCopy] = useState(false);
  const [query, setQuery] = useState("");

  const load = useCallback(async (before: string | null) => {
    setBusy(true); setFailed(false);
    let q = supabase.from("v_invoices_safe")
      .select("id, number, party_name, currency, created_at, total_minor, paid_minor")
      .eq("org_id", ctx.orgId).eq("kind", kind === "sales" ? "sales" : "purchase").eq("status", "posted")
      .order("created_at", { ascending: false }).limit(PAGE);
    if (before) q = q.lt("created_at", before);
    // The newest page is kept on the device, so the log still opens without a connection.
    const { data, error, saved } = before ? { ...(await q), saved: false }
      : await withCopy(readCopyKey("invoices", ctx.orgId, kind), () => q);
    if (error) { setFailed(true); setBusy(false); return; }
    setSavedCopy(saved);
    const page = (data ?? []) as Row[];
    setRows((cur) => (before ? [...cur, ...page] : page));
    setMore(page.length === PAGE);
    setBusy(false);
  }, [ctx.orgId, kind]);

  useEffect(() => { setRows([]); }, [load]);
  useEffect(() => { void load(null); }, [load, reloadKey]);

  // Typing searches the server too (after a short pause), so old invoices are found without
  // loading every page. Offline, the loaded pages are still searched on the device.
  const [found, setFound] = useState<Row[]>([]);
  useEffect(() => {
    setFound([]);
    const filter = invoiceSearchFilter(query);
    if (!filter) return;
    let live = true;
    const t = window.setTimeout(async () => {
      const { data, error } = await supabase.from("v_invoices_safe")
        .select("id, number, party_name, currency, created_at, total_minor, paid_minor")
        .eq("org_id", ctx.orgId).eq("kind", kind === "sales" ? "sales" : "purchase").eq("status", "posted")
        .or(filter).order("created_at", { ascending: false }).limit(PAGE);
      if (live && !error) setFound((data ?? []) as Row[]);
    }, 350);
    return () => { live = false; window.clearTimeout(t); };
  }, [query, ctx.orgId, kind]);

  const shown = useMemo(() => {
    const q = norm(query);
    if (!q) return rows;
    return mergeById(rows.filter((r) => norm(r.number).includes(q) || norm(r.party_name ?? "").includes(q)), found);
  }, [rows, query, found]);

  const sales = kind === "sales";

  return (
    <div>
      <div className="seg mb-3" role="group" aria-label={tr("نوع الفواتير", "Invoice type")}>
        <button type="button" aria-pressed={sales} onClick={() => onKind("sales")}>{tr("الخارجة (المبيعات)", "Outgoing (sales)")}</button>
        <button type="button" aria-pressed={!sales} onClick={() => onKind("purchases")}>{tr("الداخلة (المشتريات)", "Incoming (purchases)")}</button>
      </div>
      <input className="field mb-3" value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder={tr("ابحث برقم الفاتورة أو الاسم", "Search by invoice number or name")} aria-label={tr("بحث في الفواتير", "Search invoices")} />

      {savedCopy && !failed && (
        <p className="mb-3 rounded-2xl bg-[var(--warn-soft,#FFF4E5)] p-3 text-[13px]">{tr("دون إنترنت: آخر نسخة محفوظة على الجهاز.", "Offline: the last copy saved on this device.")}</p>
      )}
      {failed && (
        <div className="mb-3 rounded-2xl border border-[var(--p-red)] bg-[var(--p-red-soft)] p-3 text-center text-[14px]">
          <p>{tr("تعذر تحميل الفواتير. تحقق من الاتصال.", "Could not load the invoices. Check the connection.")}</p>
          <button type="button" className="btn btn-soft mt-2" onClick={() => void load(null)}>{tr("أعد المحاولة", "Try again")}</button>
        </div>
      )}

      <div className="space-y-2">
        {shown.map((r) => {
          const total = BigInt(r.total_minor);
          const rest = total - BigInt(r.paid_minor);
          const party = r.party_name || (sales ? tr("زبون نقدي", "Walk-in customer") : tr("مورد", "Supplier"));
          return (
            <button key={r.id} type="button" onClick={() => openReceipt(r.id)} className="tile flex w-full min-w-0 items-center gap-3 p-3 text-start"
              aria-label={tr(`فتح الفاتورة ${r.number}`, `Open invoice ${r.number}`)}>
              <Icon3D name={sales ? "sales" : "purchases"} tile={sales ? "green" : "blue"} size={40} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-bold">{party}</span>
                <span className="block truncate text-[12.5px] text-[var(--p-muted)]">
                  <span className="num" dir="ltr">{r.number}</span>
                  <span className="mx-1.5">·</span>
                  <span className="num">{when(r.created_at, lang)}</span>
                </span>
              </span>
              <span className="shrink-0 text-end">
                <Money ctx={ctx} minor={total} currency={r.currency} className="block text-[16px] font-extrabold" subClassName="!text-[11px]" />
                {rest > 0n
                  ? <span className="block text-[12px] font-bold text-[#9a6b0b]">{tr("الباقي", "Due")} <Money ctx={ctx} minor={rest} currency={r.currency} code={false} inline className="mx-1.5" subClassName="!text-[10.5px]" /></span>
                  : <span className="block text-[12px] font-semibold text-[var(--p-green)]">{tr("مدفوعة", "Paid")}</span>}
              </span>
            </button>
          );
        })}
      </div>

      {busy && <p className="py-6 text-center text-[var(--p-muted)]">{tr("جارِ التحميل…", "Loading…")}</p>}
      {!busy && !failed && shown.length === 0 && (
        <p className="py-8 text-center text-[var(--p-muted)]">
          {query ? tr("لا توجد فاتورة مطابقة.", "No matching invoice.") : sales ? tr("لا توجد فواتير مبيعات بعد.", "No sales invoices yet.") : tr("لا توجد فواتير مشتريات بعد.", "No purchase invoices yet.")}
        </p>
      )}
      {!busy && more && rows.length > 0 && (
        <button type="button" className="btn btn-soft mt-3 w-full" onClick={() => void load(rows[rows.length - 1].created_at)}>{tr("عرض الأقدم", "Show older")}</button>
      )}
    </div>
  );
}
