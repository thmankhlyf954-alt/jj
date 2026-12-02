"use client";
// Small shared pieces with no dependency on the screens, to keep imports one-directional.
import { arabicDate, qtyText } from "@/lib/share";
import { packBreakdown } from "@/lib/pack";
import { PLAN_NAMES, ROLE_NAMES, unitName } from "@/lib/shop";
import { useTr, type Lang } from "@/components/premium/i18n";

const NO_CAT = "__none__";

/** A date as shown in the shop screens: Arabic keeps arabicDate; English uses a short en-GB form. */
export function dateText(d: Date, lang: Lang): string {
  if (lang === "en") return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  return arabicDate(d);
}

// Display-only English names for the Arabic label maps in lib/shop.ts (the ids stay the stored values).
const PLAN_EN: Record<string, string> = { free: "Free trial", shop: "Shop plan", mall: "Business plan" };
const ROLE_EN: Record<string, string> = { owner: "Owner", admin: "Manager", accountant: "Accountant", cashier: "Cashier", viewer: "Viewer" };
const UNIT_EN: Record<string, string> = { unit: "pc", kg: "kg", l: "L", m: "m", box: "box", carton: "carton" };

/** Plan name in the interface language; Arabic comes from lib/shop.ts PLAN_NAMES. */
export function planName(code: string, lang: Lang): string {
  if (lang === "en") return PLAN_EN[code] ?? code;
  return PLAN_NAMES[code] ?? code;
}

/** Staff role name in the interface language; Arabic comes from lib/shop.ts ROLE_NAMES. */
export function roleName(role: string, lang: Lang): string {
  if (lang === "en") return ROLE_EN[role] ?? role;
  return ROLE_NAMES[role] ?? role;
}

/** Unit name in the interface language; Arabic comes from lib/shop.ts unitName. */
export function unitText(id: string | null | undefined, lang: Lang): string {
  if (lang !== "en") return unitName(id);
  return (id ? UNIT_EN[id] : undefined) ?? (id && id !== "unit" ? id : UNIT_EN.unit);
}

/** "3 cartons" with Arabic number agreement. */
export function cartonsText(n: bigint, lang: Lang): string {
  if (lang === "en") return `${n} ${n === 1n ? "carton" : "cartons"}`;
  if (n === 1n) return "كرتونة واحدة";
  if (n === 2n) return "كرتونتان";
  if (n >= 3n && n <= 10n) return `${n} كراتين`;
  return `${n} كرتونة`;
}

/** Stock in pieces as cartons and loose pieces, e.g. "3 كراتين + 5"; "" when it has no carton size. */
export function packText(qtyMilli: bigint, pack: number | null | undefined, lang: Lang, unit?: string): string {
  if (unit === "carton") return "";
  const b = packBreakdown(qtyMilli, pack);
  if (!b || b.cartons === 0n) return "";
  const loose = b.looseMilli > 0n ? ` + ${qtyText(b.looseMilli)}` : "";
  return `${cartonsText(b.cartons, lang)}${loose}`;
}

export function CategoryChips({ cats, value, onChange, withNone }: { cats: string[]; value: string; onChange: (c: string) => void; withNone?: boolean }) {
  const tr = useTr();
  if (!cats.length) return null;
  const all = [{ id: "", name: tr("الكل", "All") }, ...cats.map((c) => ({ id: c, name: c })), ...(withNone ? [{ id: NO_CAT, name: tr("بلا قسم", "Uncategorised") }] : [])];
  return (
    <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none]">
      {all.map((c) => (
        <button key={c.id || "all"} onClick={() => onChange(c.id)} aria-pressed={value === c.id}
          className={`chip shrink-0 border px-4 py-2 text-sm font-semibold ${value === c.id ? "border-[var(--night)] bg-[var(--night)] text-white" : "border-[var(--line)] bg-white text-[var(--ink)]"}`}>
          {c.name}
        </button>
      ))}
    </div>
  );
}

export function matchCategory(cat: string | null, selected: string) {
  if (!selected) return true;
  if (selected === NO_CAT) return !cat;
  return cat === selected;
}
