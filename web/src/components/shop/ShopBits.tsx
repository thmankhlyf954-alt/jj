"use client";
// Small shared pieces with no dependency on the screens, to keep imports one-directional.

const NO_CAT = "__none__";

export function CategoryChips({ cats, value, onChange, withNone }: { cats: string[]; value: string; onChange: (c: string) => void; withNone?: boolean }) {
  if (!cats.length) return null;
  const all = [{ id: "", name: "الكل" }, ...cats.map((c) => ({ id: c, name: c })), ...(withNone ? [{ id: NO_CAT, name: "بلا قسم" }] : [])];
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

