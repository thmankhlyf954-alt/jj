"use client";
// «سجل العمليات» inside the notifications sheet: every past operation, newest first, with paging.
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { ACTIVITY_LABEL, fetchActivity, type Activity, type ActivityKind } from "@/lib/activity";
import { formatMinor } from "@/lib/money";
import type { ShopContext } from "@/lib/shop";
import { useLang, useTr } from "@/components/premium/i18n";
import { Icon3D, type Icon3DName, type Icon3DTone } from "@/components/premium/Icon3D";

const ICON: Record<ActivityKind, { icon: Icon3DName; tile: Icon3DTone }> = {
  sale: { icon: "sales", tile: "green" }, purchase: { icon: "purchases", tile: "blue" }, return: { icon: "invoice", tile: "orange" },
  received: { icon: "wallet", tile: "green" }, paid: { icon: "wallet", tile: "red" }, expense: { icon: "expenses", tile: "red" }, stock: { icon: "inventory", tile: "purple" },
};

function when(at: string, lang: "ar" | "en") {
  const d = new Date(at);
  return d.toLocaleString(lang === "ar" ? "ar-SY-u-nu-latn" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function ActivityFeed({ ctx }: { ctx: ShopContext }) {
  const tr = useTr();
  const lang = useLang();
  const [items, setItems] = useState<Activity[]>([]);
  const [busy, setBusy] = useState(true);
  const [more, setMore] = useState(true);
  const [error, setError] = useState("");
  const load = useCallback(async (before: string | null) => {
    setBusy(true); setError("");
    try {
      const page = await fetchActivity(supabase, ctx.orgId, before);
      setItems((cur) => (before ? [...cur, ...page] : page));
      setMore(page.length === 40);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  }, [ctx.orgId]);
  useEffect(() => { void load(null); }, [load]);

  const decimals = (cur: string) => (cur === ctx.currency ? ctx.decimals : 2);
  return (
    <div>
      {error && <p className="mb-2 rounded-xl bg-[var(--warn-soft,#FFF4E5)] p-3 text-[13px]">{tr("تعذر تحميل السجل. تحقق من الإنترنت.", "Could not load the history. Check the internet.")}</p>}
      {!busy && !items.length && !error && <p className="py-8 text-center text-sm text-[var(--p-muted)]">{tr("لا عمليات بعد.", "No operations yet.")}</p>}
      <ul className="space-y-1">
        {items.map((a, i) => (
          <li key={`${a.at}-${a.kind}-${i}`} className="flex items-center gap-3 rounded-2xl px-2 py-2 hover:bg-[var(--p-surface-2,#F2F4F8)]">
            <Icon3D name={ICON[a.kind].icon} tile={ICON[a.kind].tile} size={36} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-bold">{tr(...ACTIVITY_LABEL[a.kind])}{a.ref ? <span className="num mx-1.5 text-[12px] font-semibold text-[var(--p-muted)]" dir="ltr">{a.ref}</span> : null}</span>
              <span className="block truncate text-[12px] text-[var(--p-muted)]">{a.party ? `${a.party} · ` : ""}{when(a.at, lang)}</span>
            </span>
            <span className="shrink-0 text-end">
              <span className="num block text-[14px] font-extrabold" dir="ltr">{formatMinor(a.amountMinor, decimals(a.currency))} <span className="text-[10px] font-bold text-[var(--p-muted)]">{a.currency}</span></span>
              {a.paidMinor !== null && a.paidMinor < a.amountMinor && (a.kind === "sale" || a.kind === "purchase") && (
                <span className="block text-[10.5px] font-bold text-[#9a6b0b]">{tr("دَين", "On credit")} <span className="num" dir="ltr">{formatMinor(a.amountMinor - a.paidMinor, decimals(a.currency))}</span></span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {more && items.length > 0 && (
        <button type="button" disabled={busy} className="btn btn-soft mt-3 w-full" onClick={() => void load(items[items.length - 1].at)}>{busy ? "…" : tr("عرض الأقدم", "Show older")}</button>
      )}
      {busy && !items.length && <p className="py-6 text-center text-sm text-[var(--p-muted)]">{tr("جارِ التحميل…", "Loading…")}</p>}
    </div>
  );
}
