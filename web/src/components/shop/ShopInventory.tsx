"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Camera, PackagePlus } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { formatMinor, parseMinor } from "@/lib/money";
import { formatRate } from "@/lib/fx";
import { curShort, qtyText, showMoney } from "@/lib/share";
import { isNativeApp, scanNative } from "@/lib/scanner";
import {
  categoriesOf, listInventory, recordOpeningStock, recordStockCount, saveProduct, toShop, unitName, UNITS,
  type ShopContext, type StockItem,
} from "@/lib/shop";
import { Sheet, type Notify } from "./ShopScreens";
import { CategoryChips, matchCategory } from "./ShopBits";

const errText = (e: unknown) => (e instanceof Error ? e.message : "حدث خطأ");
export function InventoryScreen({ ctx, notify, onDone }: { ctx: ShopContext; notify: Notify; onDone: () => void }) {
  const [items, setItems] = useState<StockItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [cat, setCat] = useState("");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<StockItem | "new" | null>(null);
  const [newBarcode, setNewBarcode] = useState("");

  const load = useCallback(async () => {
    try { setItems(await listInventory(supabase, ctx)); } catch (e) { notify("err", errText(e)); }
    setLoaded(true);
  }, [ctx, notify]);
  useEffect(() => { void load(); }, [load]);

  const cats = useMemo(() => categoriesOf(items), [items]);
  const q = query.trim().toLowerCase();
  const shown = items.filter((i) => matchCategory(i.category, cat) && (!q || i.name.toLowerCase().includes(q) || i.sku === query.trim()));
  const low = (i: StockItem) => i.track_stock && i.qtyMilli <= BigInt(i.min_qty_milli ?? "0") && (i.min_qty_milli !== null || i.qtyMilli <= 0n);
  const value = items.reduce((t, i) => (i.track_stock && i.qtyMilli > 0n ? t + (i.qtyMilli * BigInt(i.cost_minor)) / 1000n : t), 0n);
  const lowCount = items.filter(low).length;

  async function scan() {
    if (!isNativeApp()) return notify("err", "مسح الباركود من هنا متاح في تطبيق أندرويد. اكتب الرقم في البحث.");
    try {
      const code = await scanNative();
      if (!code) return;
      const found = items.find((i) => i.sku === code);
      if (found) setEditing(found); else { setNewBarcode(code); setEditing("new"); }
    } catch (e) { notify("err", errText(e)); }
  }

  return (
    <div className="space-y-3 pt-4">
      <div className="grid grid-cols-3 gap-2">
        <div className="tile px-3 py-2.5"><div className="text-xs text-[var(--muted)]">الأصناف</div><div className="num text-lg font-bold">{items.length}</div></div>
        <div className="tile px-3 py-2.5"><div className="text-xs text-[var(--muted)]">قيمة البضاعة</div><div className="num text-lg font-bold">{showMoney(value, ctx.decimals, ctx.currency)}</div></div>
        <button onClick={() => setCat("")} className="tile px-3 py-2.5 text-start"><div className="text-xs text-[var(--muted)]">تنقص</div><div className={`num text-lg font-bold ${lowCount ? "text-[var(--pome)]" : ""}`}>{lowCount}</div></button>
      </div>

      <div className="flex gap-2">
        <input className="field" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ابحث عن صنف أو باركود" />
        <button onClick={() => void scan()} className="btn btn-soft !px-3" aria-label="البحث بالباركود"><Camera className="h-5 w-5" /></button>
        <button onClick={() => { setNewBarcode(""); setEditing("new"); }} className="btn btn-primary !px-3" aria-label="صنف جديد"><PackagePlus className="h-5 w-5" /></button>
      </div>

      <CategoryChips cats={cats} value={cat} onChange={setCat} withNone={items.some((i) => !i.category)} />

      {shown.length ? (
        <ul className="tile divide-y divide-[var(--line)]">
          {shown.map((i) => (
            <li key={i.id}>
              <button onClick={() => setEditing(i)} className="flex w-full items-center gap-3 px-4 py-3 text-start">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{i.name}</span>
                  <span className="flex gap-3 text-xs text-[var(--muted)]">
                    <span>{i.category ?? "بلا قسم"}</span>
                    <span className="num">{priceLabel(ctx, i)}</span>
                  </span>
                </span>
                {i.track_stock ? (
                  <span className={`text-end ${low(i) ? "text-[var(--pome)]" : ""}`}>
                    <span className="num block text-lg font-bold leading-6">{qtyText(i.qtyMilli)}</span>
                    <span className="text-xs">{unitName(i.unit)}</span>
                  </span>
                ) : <span className="text-xs text-[var(--muted)]">بلا عدّ</span>}
              </button>
            </li>
          ))}
        </ul>
      ) : loaded ? (
        <div className="tile p-6 text-center">
          <p className="text-[15px] leading-7 text-[var(--muted)]">{items.length ? "لا أصناف بهذا البحث." : "المخزون فارغ. أضف أصنافك مع أقسامها وكمياتها، أو امسح الباركود."}</p>
          {!items.length && <button onClick={() => setEditing("new")} className="btn btn-primary mt-3">إضافة أول صنف</button>}
        </div>
      ) : <p className="py-6 text-center text-[var(--muted)]">جارِ التحميل…</p>}

      {editing && (
        <ProductSheet ctx={ctx} notify={notify} item={editing === "new" ? null : editing} barcode={newBarcode} cats={cats}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); onDone(); }} />
      )}
    </div>
  );
}

/** «1.30$ · 15,600» for dollar items at today's rate, the plain price otherwise. */
function priceLabel(ctx: ShopContext, i: StockItem): string {
  if (ctx.fx && i.ref_currency === ctx.fx.base && i.ref_price_minor !== null) {
    const usd = BigInt(i.ref_price_minor);
    const shop = toShop(ctx, usd);
    return `${formatMinor(usd, ctx.fx.baseDecimals)}$${shop !== null ? ` · ${showMoney(shop, ctx.decimals, ctx.currency)}` : ""}`;
  }
  return showMoney(BigInt(i.price_minor), ctx.decimals, ctx.currency);
}

function ProductSheet({ ctx, notify, item, barcode, cats, onClose, onSaved }: {
  ctx: ShopContext; notify: Notify; item: StockItem | null; barcode: string; cats: string[]; onClose: () => void; onSaved: () => void;
}) {
  const m = (v: string | null | undefined) => (v && BigInt(v) > 0n ? formatMinor(BigInt(v), ctx.decimals).replace(/,/g, "") : "");
  const baseDec = ctx.fx?.baseDecimals ?? 2;
  const mu = (v: string | null | undefined) => (v && BigInt(v) > 0n ? formatMinor(BigInt(v), baseDec).replace(/,/g, "") : "");
  const [usd, setUsd] = useState(!!ctx.fx && !!item?.ref_currency);
  const [name, setName] = useState(item?.name ?? "");
  const [sku, setSku] = useState(item ? (item.sku.startsWith("QK-") ? "" : item.sku) : barcode);
  const [category, setCategory] = useState(item?.category ?? "");
  const [unit, setUnit] = useState(item?.unit ?? "unit");
  const [price, setPrice] = useState(usd ? mu(item?.ref_price_minor) : m(item?.price_minor));
  const [cost, setCost] = useState(usd ? mu(item?.ref_cost_minor) : m(item?.cost_minor));

  function pricing(toUsd: boolean) {
    if (toUsd === usd) return;
    if (toUsd) { setPrice(""); setCost(""); }
    else {
      // Back to the shop currency at the exact converted price.
      const conv = (t: string) => { try { const v = toShop(ctx, parseMinor(t || "0", baseDec)); return v && v > 0n ? formatMinor(v, ctx.decimals).replace(/,/g, "") : ""; } catch { return ""; } };
      setPrice(conv(price)); setCost(conv(cost));
    }
    setUsd(toUsd);
  }
  const preview = (t: string) => {
    if (!usd || !t.trim() || !ctx.fx?.rate) return null;
    try { const v = toShop(ctx, parseMinor(t, baseDec)); return v === null ? null : `= ${showMoney(v, ctx.decimals, ctx.currency)} ${curShort(ctx.currency)}`; } catch { return null; }
  };
  const [track, setTrack] = useState(item ? item.track_stock : true);
  const [qty, setQty] = useState(item?.track_stock ? qtyText(item.qtyMilli) : "");
  const [minQty, setMinQty] = useState(item?.min_qty_milli ? qtyText(BigInt(item.min_qty_milli)) : "");
  const [busy, setBusy] = useState(false);

  async function scanSku() {
    if (!isNativeApp()) return notify("err", "مسح الباركود متاح في تطبيق أندرويد. اكتب الرقم بيدك.");
    try { const c = await scanNative(); if (c) setSku(c); } catch (e) { notify("err", errText(e)); }
  }

  async function save() {
    setBusy(true);
    try {
      let priceMinor: bigint, costMinor: bigint;
      let ref: { currency: string; priceMinor: bigint; costMinor: bigint } | null = null;
      if (usd && ctx.fx) {
        const up = parseMinor(price || "0", baseDec), uc = parseMinor(cost || "0", baseDec);
        ref = { currency: ctx.fx.base, priceMinor: up, costMinor: uc };
        // The shop-currency price is a snapshot at today's rate; sales always reprice from the dollar price.
        priceMinor = toShop(ctx, up) ?? 0n;
        costMinor = toShop(ctx, uc) ?? 0n;
      } else {
        priceMinor = parseMinor(price || "0", ctx.decimals);
        costMinor = parseMinor(cost || "0", ctx.decimals);
      }
      const qtyMilli = track && qty.trim() ? parseMinor(qty, 3) : null;
      if (usd && qtyMilli !== null && qtyMilli > 0n && !ctx.fx?.rate) throw new Error("حدّد سعر الدولار أولاً حتى تُحسب قيمة البضاعة بالليرة.");
      if (qtyMilli !== null && qtyMilli > 0n && costMinor <= 0n && (!item || qtyMilli > item.qtyMilli)) {
        throw new Error("اكتب سعر الشراء حتى تُحسب قيمة البضاعة وربحك بدقة.");
      }
      const id = await saveProduct(supabase, ctx, {
        id: item?.id ?? null, name, sku, category, unit, priceMinor, costMinor, trackStock: track,
        minQtyMilli: track && minQty.trim() ? parseMinor(minQty, 3) : null, ref,
      });
      if (track && qtyMilli !== null) {
        const wasTracked = item?.track_stock ?? false;
        if (!item || !wasTracked) {
          // First quantity of a new or newly tracked item: stock already owned, not profit.
          await recordOpeningStock(supabase, ctx, id, qtyMilli, costMinor);
        } else {
          await recordStockCount(supabase, ctx, item, qtyMilli, costMinor);
        }
      }
      notify("ok", item ? `حُفظ ${name.trim()}` : `أُضيف ${name.trim()}`);
      onSaved();
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }

  return (
    <Sheet title={item ? "تعديل صنف" : "صنف جديد"} onClose={onClose}>
      <div className="space-y-3">
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="اسم الصنف" aria-label="اسم الصنف" />
        <div className="flex gap-2">
          <input className="field num" dir="ltr" inputMode="numeric" value={sku} onChange={(e) => setSku(e.target.value)} placeholder="الباركود (اختياري)" aria-label="الباركود" />
          <button onClick={() => void scanSku()} className="btn btn-soft !px-3" aria-label="مسح الباركود"><Camera className="h-5 w-5" /></button>
        </div>
        <div>
          <input className="field" list="sama-cats" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="القسم: مواد غذائية، منظفات، أدوات صحية…" aria-label="القسم" />
          <datalist id="sama-cats">{cats.map((c) => <option key={c} value={c} />)}</datalist>
          {cats.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {cats.map((c) => <button key={c} onClick={() => setCategory(c)} className={`chip border px-3 py-1 text-xs ${category === c ? "border-[var(--night)] bg-[var(--night)] text-white" : "border-[var(--line)] bg-white"}`}>{c}</button>)}
            </div>
          )}
        </div>
        <div>
          <div className="mb-1 text-sm text-[var(--muted)]">الوحدة</div>
          <div className="seg">{UNITS.map((u) => <button key={u.id} aria-pressed={unit === u.id} onClick={() => setUnit(u.id)}>{u.name}</button>)}</div>
        </div>
        {ctx.fx && (
          <div>
            <div className="mb-1 text-sm text-[var(--muted)]">التسعير</div>
            <div className="seg">
              <button aria-pressed={!usd} onClick={() => pricing(false)}>{curShort(ctx.currency)}</button>
              <button aria-pressed={usd} onClick={() => pricing(true)}>بالدولار، يتبع سعر الصرف</button>
            </div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <label className="block"><span className="mb-1 block text-sm text-[var(--muted)]">سعر البيع{usd ? " $" : ""}</span>
            <input className="field num" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0" />
            {preview(price) && <span className="num mt-1 block text-xs text-[var(--muted)]">{preview(price)}</span>}</label>
          <label className="block"><span className="mb-1 block text-sm text-[var(--muted)]">سعر الشراء{usd ? " $" : ""}</span>
            <input className="field num" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0" />
            {preview(cost) && <span className="num mt-1 block text-xs text-[var(--muted)]">{preview(cost)}</span>}</label>
        </div>
        {usd && ctx.fx?.rate && <p className="text-xs leading-5 text-[var(--muted)]">بسعر اليوم {formatRate(ctx.fx.rate)}. إذا تغيّر سعر الدولار يتغيّر سعر الصنف بالليرة وحده.</p>}
        <div className="tile p-3">
          <label className="flex items-center justify-between gap-3">
            <span><span className="block font-semibold">عدّ الكمية في المخزون</span><span className="text-xs text-[var(--muted)]">أوقفه للخدمات أو ما لا يُعدّ.</span></span>
            <input type="checkbox" className="h-6 w-6 accent-[var(--primary)]" checked={track} disabled={!!item?.track_stock} onChange={(e) => setTrack(e.target.checked)} />
          </label>
          {track && (
            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="block"><span className="mb-1 block text-sm text-[var(--muted)]">{item?.track_stock ? "الكمية الموجودة الآن (جرد)" : "الكمية الموجودة الآن"}</span>
                <input className="field num" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="0" /></label>
              <label className="block"><span className="mb-1 block text-sm text-[var(--muted)]">نبّهني إن قلّت عن</span>
                <input className="field num" inputMode="decimal" value={minQty} onChange={(e) => setMinQty(e.target.value)} placeholder="مثلاً 5" /></label>
            </div>
          )}
        </div>
        <button onClick={() => void save()} disabled={busy || !name.trim()} className="btn btn-primary w-full !min-h-12 text-base">{busy ? "جارِ الحفظ…" : "حفظ"}</button>
      </div>
    </Sheet>
  );
}
