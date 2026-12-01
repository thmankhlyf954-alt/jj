"use client";
// Small shared pieces with no dependency on the screens, to keep imports one-directional.
import { formatMinor, parseMinor } from "@/lib/money";
import { formatRate } from "@/lib/fx";
import { showMoney } from "@/lib/share";
import { curShort, toBase, toShop, type ShopContext } from "@/lib/shop";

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


/* ---------- Money in the shop currency, with an optional dollar entry ---------- */

export function Money({ ctx, value, className = "", usd }: { ctx: ShopContext; value: bigint; className?: string; usd?: boolean }) {
  const base = usd ? toBase(ctx, value) : null;
  return (
    <span className={`whitespace-nowrap ${className}`}>
      <span className="num">{showMoney(value, ctx.decimals, ctx.currency)}</span>
      <span className="ms-1 text-[0.55em] font-medium opacity-70">{curShort(ctx.currency)}</span>
      {base !== null && <span className="num ms-2 text-[0.5em] font-medium opacity-70">≈ {formatMinor(base, ctx.fx!.baseDecimals)}$</span>}
    </span>
  );
}

/** An amount typed in the shop currency, or in dollars when the shop has a rate. */
export type Amount = { text: string; usd: boolean };
export const emptyAmount: Amount = { text: "", usd: false };

/** Shop-currency minor units of an amount; a dollar amount is converted exactly at the shop rate. */
export function amountMinor(ctx: ShopContext, a: Amount): { shop: bigint; usd: bigint | null } {
  if (!a.usd) return { shop: parseMinor(a.text || "0", ctx.decimals), usd: null };
  if (!ctx.fx?.rate) throw new Error("حدّد سعر الدولار أولاً من القائمة.");
  const usd = parseMinor(a.text || "0", ctx.fx.baseDecimals);
  return { shop: toShop(ctx, usd) as bigint, usd };
}

export function AmountInput({ ctx, value, onChange, id, big, label }: {
  ctx: ShopContext; value: Amount; onChange: (a: Amount) => void; id?: string; big?: boolean; label?: string;
}) {
  let preview = "";
  if (value.usd && value.text.trim()) {
    try {
      const r = amountMinor(ctx, value);
      preview = `= ${showMoney(r.shop, ctx.decimals, ctx.currency)} ${curShort(ctx.currency)}، بسعر ${formatRate(ctx.fx!.rate!)}`;
    } catch (e) { preview = e instanceof Error ? e.message : ""; }
  }
  return (
    <div>
      <div className="flex gap-2">
        <input id={id} aria-label={label} className={`field num min-w-0 flex-1 ${big ? "!min-h-14 !text-2xl font-bold" : ""}`} inputMode="decimal"
          value={value.text} onChange={(e) => onChange({ ...value, text: e.target.value })} placeholder="0" />
        {ctx.fx && (
          <div className="seg seg-mini shrink-0" role="group" aria-label="العملة">
            <button type="button" aria-pressed={!value.usd} onClick={() => onChange({ text: "", usd: false })}>{curShort(ctx.currency)}</button>
            <button type="button" aria-pressed={value.usd} onClick={() => onChange({ text: "", usd: true })}>$</button>
          </div>
        )}
      </div>
      {preview && <div className="mt-1 text-xs text-[var(--muted)]">{preview}</div>}
    </div>
  );
}
