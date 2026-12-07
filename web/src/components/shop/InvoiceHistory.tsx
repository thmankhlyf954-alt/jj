"use client";
// «سجل الفواتير»: outgoing (sales) and incoming (purchase) invoices only, newest first, as simple
// cards. Tapping one opens its receipt (share as a picture, WhatsApp, print, return).
import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatMinor } from "@/lib/money";
import type { ShopContext } from "@/lib/shop";
import { useLang, useTr } from "@/components/premium/i18n";
import { Icon3D } from "@/components/premium/Icon3D";

const PAGE = 30;

export type InvoiceKind = "sales" | "purchases";

type Row = { id: string; number: string; party_name: string | null; currency: string; created_at: string; total_minor: string; paid_minor: string };

function when(at: string, lang: "ar" | "en") {
  return new Date(at).toLocaleString(lang === "ar" ? "ar-SY-u-nu-latn" : "en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Lowercase, Western digits: so «فاتورة ٢٠٢٦» and "2026" both match. */
function norm(s: string) {
  return s.trim().toLowerCase().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function InvoiceHistory({ ctx, kind, onKind, openReceipt }: {
  ctx: ShopContext; kind: InvoiceKind; onKind: (k: InvoiceKind) => void; openReceipt: (id: string) => void;
}) {
  const tr = useTr();
  const lang = useLang();
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(true);
  const [more, setMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");

  const load = useCallback(async (before: string | null) => {
    setBusy(true); setFailed(false);
    let q = supabase.from("v_invoices_safe")
      .select("id, number, party_name, currency, created_at, total_minor, paid_minor")
      .eq("org_id", ctx.orgId).eq("kind", kind === "sales" ? "sales" : "purchase").eq("status", "posted")
      .order("created_at", { ascending: false }).limit(PAGE);
    if (before) q = q.lt("created_at", before);
    const { data, error } = await q;
    if (error) { setFailed(true); setBusy(false); return; }
    const page = (data ?? []) as Row[];
    setRows((cur) => (before ? [...cur, ...page] : page));
    setMore(page.length === PAGE);
    setBusy(false);
  }, [ctx.orgId, kind]);

  useEffect(() => { setRows([]); void load(null); }, [load]);

  const shown = useMemo(() => {
    const q = norm(query);
    if (!q) return rows;
    return rows.filter((r) => norm(r.number).includes(q) || norm(r.party_name ?? "").includes(q));
  }, [rows, query]);

  const decimals = (cur: string) => (cur === ctx.currency ? ctx.decimals : 2);
  const sales = kind === "sales";

  return (
    <div>
      <div className="seg mb-3" role="group" aria-label={tr("نوع الفواتير", "Invoice type")}>
        <button type="button" aria-pressed={sales} onClick={() => onKind("sales")}>{tr("الخارجة (المبيعات)", "Outgoing (sales)")}</button>
        <button type="button" aria-pressed={!sales} onClick={() => onKind("purchases")}>{tr("الداخلة (المشتريات)", "Incoming (purchases)")}</button>
      </div>
      <input className="field mb-3" value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder={tr("ابحث برقم الفاتورة أو الاسم", "Search by invoice number or name")} aria-label={tr("بحث في الفواتير", "Search invoices")} />

      {failed && (
        <div className="mb-3 rounded-2xl border border-[var(--p-red)] bg-[var(--p-red-soft)] p-3 text-center text-[14px]">
          <p>{tr("تعذر تحميل الفواتير. تحقق من الاتصال.", "Could not load the invoices. Check the connection.")}</p>
          <button type="button" className="btn btn-soft mt-2" onClick={() => void load(null)}>{tr("أعد المحاولة", "Try again")}</button>
        </div>
      )}

      <div className="space-y-2">
        {shown.map((r) => {
          const d = decimals(r.currency);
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
                <span className="num block text-[16px] font-extrabold" dir="ltr">{formatMinor(total, d)} <span className="text-[11px] font-bold text-[var(--p-muted)]">{r.currency}</span></span>
                {rest > 0n
                  ? <span className="block text-[12px] font-bold text-[#9a6b0b]">{tr("الباقي", "Due")} <span className="num mx-1.5" dir="ltr">{formatMinor(rest, d)}</span></span>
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
