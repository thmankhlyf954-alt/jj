"use client";

// One ledger account between two dates: opening balance, each line with the balance after it
// (newest first, a page at a time) and the closing balance. Opened from the financial reports.

import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { loadAccountStatement, type ShopContext } from "@/lib/shop";
import { memoText, usdAt, type AccountStatement } from "@/lib/financial-reports";
import { formatMinor } from "@/lib/money";
import { Money } from "@/components/premium/fx";
import { useLang, useTr } from "@/components/premium/i18n";
import { dateText, LoadFailed } from "./ShopBits";
import { Sheet } from "./ShopScreens";

export function AccountStatementSheet({ ctx, account, from, to, rates, onClose }: {
  ctx: ShopContext; account: { id: string; name: string }; from: string | null; to: string; onClose: () => void;
  /** The rate on `to`, and on the day before `from`. */
  rates?: { end: string | null; start: string | null };
}) {
  const tr = useTr();
  const lang = useLang();
  const [st, setSt] = useState<AccountStatement | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const seen = st?.lines.length ?? 0;

  const load = useCallback(async (offset: number, total0 = 0) => {
    setBusy(true); setFailed(false);
    try {
      const next = await loadAccountStatement(supabase, ctx, account.id, from, to, offset);
      // Something recorded meanwhile shifts the pages: start again rather than miss or repeat a line.
      const moved = offset > 0 && next.total !== total0;
      const first = moved ? await loadAccountStatement(supabase, ctx, account.id, from, to, 0) : next;
      setSt((cur) => (offset && !moved && cur ? { ...next, lines: [...cur.lines, ...next.lines] } : first));
    } catch { setFailed(true); }
    setBusy(false);
  }, [ctx, account.id, from, to]);
  useEffect(() => { void load(0); }, [load]);

  const day = (iso: string) => dateText(new Date(`${iso}T00:00:00`), lang);
  // Shop currency only: past lines at today's dollar rate would mislead.
  const plain = (v: bigint) => <span className="num whitespace-nowrap" dir="ltr">{v < 0n ? "−" : ""}{formatMinor(v < 0n ? -v : v, ctx.decimals)}</span>;
  const total = (label: string, v: bigint, rate: string | null = null) => {
    const usd = usdAt(v, ctx.currency, ctx.decimals, rate);
    return (
    <div className="flex min-w-0 items-start justify-between gap-3 py-2 font-bold">
      <span className="min-w-0 truncate">{label}</span><Money ctx={ctx} minor={v} className="shrink-0 text-end" equiv={usd === null ? null : { minor: usd, currency: "USD", decimals: 2 }} />
    </div>
    );
  };

  return (
    <Sheet title={account.name} onClose={onClose}>
      <div className="max-h-[70vh] min-w-0 overflow-y-auto" data-testid="account-statement">
        <p className="text-xs text-[var(--p-muted)]">
          {from ? tr(`من ${day(from)} إلى ${day(to)}`, `${day(from)} to ${day(to)}`) : tr(`كل الحركات حتى ${day(to)}`, `All entries through ${day(to)}`)}
        </p>
        {!st && busy && <p className="py-6 text-center text-sm text-[var(--p-muted)]">{tr("جارٍ التحميل…", "Loading…")}</p>}
        {failed && <LoadFailed onRetry={() => void load(seen, st?.total)} busy={busy} />}
        {st && (
          <>
            {total(tr("رصيد النهاية", "Closing balance"), st.closing, rates?.end)}
            {st.lines.length === 0 && <p className="py-4 text-center text-sm text-[var(--p-muted)]">{tr("لا حركات في هذه الفترة", "No entries in this period")}</p>}
            {st.lines.map((l) => (
              <div key={l.id} className="flex min-w-0 items-start justify-between gap-3 border-t border-[var(--p-line,#E5E7EB)] py-2 text-sm">
                <span className="min-w-0">
                  <span className="block break-words font-semibold">{memoText(l.memo, lang) || tr("قيد", "Entry")}</span>
                  <span className="block text-xs text-[var(--p-muted)]">{day(l.date)}</span>
                </span>
                <span className="shrink-0 text-end">
                  <span className="block font-bold">{l.debit > 0n ? tr("مدين ", "Dr ") : tr("دائن ", "Cr ")}{plain(l.debit > 0n ? l.debit : l.credit)}</span>
                  <span className="block text-xs text-[var(--p-muted)]">{tr("الرصيد ", "Balance ")}{plain(l.balance)}</span>
                </span>
              </div>
            ))}
            {seen < st.total && !failed && (
              <button type="button" className="btn btn-soft my-2 w-full" disabled={busy} onClick={() => void load(seen, st?.total)}>
                {busy ? "…" : tr(`عرض المزيد (${st.total - seen})`, `Show more (${st.total - seen})`)}
              </button>
            )}
            {from && <div className="border-t border-[var(--p-line,#E5E7EB)]">{total(tr("رصيد البداية", "Opening balance"), st.opening, rates?.start)}</div>}
          </>
        )}
      </div>
    </Sheet>
  );
}
