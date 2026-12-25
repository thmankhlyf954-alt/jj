"use client";
// «موعد التسديد»: the day a customer said he will pay, chosen with one tap. The phone reminds the
// shopkeeper on that day, also when the app is closed.
import { BellRing, X } from "lucide-react";
import { addDays, addMonth } from "@/lib/debt-plan";
import { todayISO } from "@/lib/shop";
import { dateText } from "./ShopBits";
import { useLang, useTr, type Tr } from "@/components/premium/i18n";

/** «اليوم», «متأخر 3 أيام», or the date. */
export function dueText(date: string, tr: Tr, lang: "ar" | "en"): string {
  const today = todayISO(), [y, m, d] = date.split("-").map(Number), shown = dateText(new Date(y, m - 1, d), lang);
  if (date === today) return tr("موعده اليوم", "Due today");
  if (date === addDays(today, 1)) return tr("موعده غداً", "Due tomorrow");
  return date < today ? tr(`تأخر عن موعده ${shown}`, `Late, was due ${shown}`) : tr(`موعده ${shown}`, `Due ${shown}`);
}

export function DuePicker({ value, onChange, busy = false }: { value: string; onChange: (date: string) => void; busy?: boolean }) {
  const tr = useTr(), lang = useLang(), today = todayISO();
  const quick: Array<[string, string]> = [[tr("غداً", "Tomorrow"), addDays(today, 1)], [tr("بعد أسبوع", "In a week"), addDays(today, 7)], [tr("بعد شهر", "In a month"), addMonth(today)]];
  return (
    <div className="tile space-y-2 p-3" role="group" aria-label={tr("موعد التسديد", "Payment day")}>
      <div className="flex min-h-8 items-center gap-2">
        <BellRing className="h-5 w-5 shrink-0 text-[var(--p-royal,#1D4ED8)]" aria-hidden />
        <span className="min-w-0 flex-1 text-[15px] font-semibold">{value ? dueText(value, tr, lang) : tr("متى يسدد؟ (اختياري)", "When will he pay? (optional)")}</span>
        {value && <button type="button" disabled={busy} onClick={() => onChange("")} className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-[var(--muted)]" aria-label={tr("إزالة الموعد", "Remove the day")}><X className="h-4 w-4" /></button>}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {quick.map(([label, d]) => <button key={d} type="button" disabled={busy} aria-pressed={value === d} onClick={() => onChange(d)}
          className={`btn btn-soft !min-h-11 !px-1 text-[14px] ${value === d ? "!border-[var(--p-royal,#1D4ED8)] !text-[var(--p-royal,#1D4ED8)]" : ""}`}>{label}</button>)}
      </div>
      <label className="flex items-center gap-2 text-[14px] text-[var(--muted)]"><span className="shrink-0">{tr("يوم آخر", "Another day")}</span>
        <input type="date" className="field num min-w-0 flex-1 !min-h-11" min={today} max={addDays(today, 1000)} value={value} disabled={busy} onChange={(e) => { if (!e.target.value || e.target.value >= today) onChange(e.target.value); }} /></label>
    </div>
  );
}
