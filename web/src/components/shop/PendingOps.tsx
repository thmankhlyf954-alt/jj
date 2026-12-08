"use client";
// Operations kept on this device, shown inside the cash box and the history with a «بانتظار الإرسال»
// mark, so an offline sale is visible where the user looks for it, not only in the top bar.
import { describeItem, cashEffect, type OutboxItem } from "@/lib/outbox";
import { formatMinor } from "@/lib/money";
import type { ShopContext } from "@/lib/shop";
import { useTr } from "@/components/premium/i18n";

const MUTED = "var(--p-muted, var(--muted))";

/** cashOnly: only what moves money in or out of the box (the cash screen). */
export function PendingOps({ ctx, items, cashOnly = false }: { ctx: ShopContext; items: OutboxItem[]; cashOnly?: boolean }) {
  const tr = useTr();
  const list = [...items]
    .filter((s) => s.currency === ctx.currency || s.op === "contact")
    .filter((s) => !cashOnly || (s.status !== "failed" && cashEffect(s) !== 0n))
    .sort((a, b) => b.createdAt - a.createdAt);
  if (!list.length) return null;
  return (
    <section className="tile px-4 py-2" aria-label={tr("بانتظار الإرسال", "Waiting to be sent")}>
      <p className="py-1 text-[13px] font-bold" style={{ color: MUTED }}>
        {cashOnly
          ? tr("محفوظة على الجهاز ومحسوبة في الأرقام أعلاه، تُرسل وحدها عند عودة الإنترنت:", "Kept on this device and counted above; sent by itself when online:")
          : tr("محفوظة على الجهاز، تُرسل وحدها عند عودة الإنترنت:", "Kept on this device; sent by itself when online:")}
      </p>
      <ul className="divide-y" style={{ borderColor: "var(--p-line, var(--line))" }}>
        {list.map((s) => {
          const d = describeItem(s, tr);
          const c = cashEffect(s);
          const failed = s.status === "failed";
          return (
            <li key={s.key} className="flex items-center gap-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-bold">{d.title}</span>
                <span className={`mt-0.5 inline-block rounded-full px-2 py-0.5 text-[11px] font-bold ${failed ? "bg-[var(--p-red-soft,#FDE8EA)] text-[var(--p-red,#E84B59)]" : "bg-[var(--p-gold-soft,#FFF4E5)] text-[#9a6b0b]"}`}>
                  {failed ? tr("رُفضت: افتح الشريط أعلى الشاشة", "Refused: open the bar at the top") : tr("بانتظار الإرسال", "Waiting to be sent")}
                </span>
              </span>
              {d.amount && (
                <span className="num shrink-0 text-[14px] font-extrabold" dir="ltr" style={{ color: cashOnly ? (c < 0n ? "var(--p-red, #E84B59)" : "var(--p-green, #18B879)") : undefined }}>
                  {cashOnly ? (c < 0n ? "−" : "+") : ""}{formatMinor(cashOnly ? (c < 0n ? -c : c) : BigInt(d.amount), ctx.decimals)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
