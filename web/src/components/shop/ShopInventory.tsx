"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Camera, Plus, Truck } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { formatMinor, parseMinor } from "@/lib/money";
import { qtyText } from "@/lib/share";
import { useBarcodeScan } from "./BarcodeCamera";
import { ItemPhotos } from "./ImageMatch";
import {
  averageCost, categoriesOf, listInventory, listSalesActivity, recordOpeningStock, recordStockCount, saveProduct, UNITS,
  type ShopContext, type StockItem,
} from "@/lib/shop";
import { Sheet, type Notify } from "./ShopScreens";
import { CategoryChips, matchCategory, packText, unitText } from "./ShopBits";
import { ReceiveSheet, canReceive } from "./ReceiveSheet";
import { parsePackSize } from "@/lib/pack";
import { alertsOf, countAlerts, daysSince, groupByCategory, INV_ALERTS, INV_SORTS, shelfValue, sortItems, unitProfit, type InvAlert, type InvSort, type SalesActivity } from "@/lib/inventory-view";
import { useLang, useTr, type Tr } from "@/components/premium/i18n";
import { DualPrice, FxBadge, FxCurToggle, FxHint, useDual, type FxCur } from "@/components/premium/fx";

const errText = (e: unknown, tr?: Tr) => (e instanceof Error ? e.message : tr ? tr("حدث خطأ", "Something went wrong") : "حدث خطأ");
export function InventoryScreen({ ctx, notify, onDone, openReceipt, onInvoice }: {
  ctx: ShopContext; notify: Notify; onDone: () => void; openReceipt?: (invoiceId: string) => void;
  /** Opens the supplier invoice (several items, new names, credit) inside this section. */
  onInvoice?: () => void;
}) {
  const tr = useTr();
  const lang = useLang();
  const [items, setItems] = useState<StockItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [cat, setCat] = useState("");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<StockItem | "new" | null>(null);
  const [newBarcode, setNewBarcode] = useState("");
  const [show, setShow] = useState<"all" | "short" | InvAlert>("all");
  // When each item last sold (0085), for «راكد»; null = unknown, then nothing is called stagnant.
  const [acts, setActs] = useState<Map<string, SalesActivity> | null>(null);
  // The moment the list was loaded: alerts are judged against it (not re-read on every render).
  const [now, setNow] = useState(() => Date.now());
  const [receiving, setReceiving] = useState<StockItem | null>(null);
  // How the list is arranged; remembered on this device.
  const [sort, setSortState] = useState<InvSort>(() => {
    try { const v = localStorage.getItem("sama-inv-sort"); return (INV_SORTS as readonly string[]).includes(v ?? "") ? v as InvSort : "name"; } catch { return "name"; }
  });
  const [grouped, setGroupedState] = useState(() => { try { return localStorage.getItem("sama-inv-group") !== "0"; } catch { return true; } });
  const setSort = (v: InvSort) => { setSortState(v); try { localStorage.setItem("sama-inv-sort", v); } catch { /* storage blocked */ } };
  const setGrouped = (v: boolean) => { setGroupedState(v); try { localStorage.setItem("sama-inv-group", v ? "1" : "0"); } catch { /* storage blocked */ } };

  const load = useCallback(async () => {
    try {
      const [list, activity] = await Promise.all([listInventory(supabase, ctx), listSalesActivity(supabase, ctx)]);
      setItems(list); setActs(activity); setNow(Date.now());
    } catch (e) { notify("err", errText(e, tr)); }
    setLoaded(true);
  }, [ctx, notify, tr]);
  useEffect(() => { void load(); }, [load]);

  // One inventory, one list: every item of the shop. Selling takes from it; receiving adds to it
  // (the truck on each row), and «صنف جديد» adds an item with the quantity already there.
  const low = (i: StockItem) => i.track_stock && i.qtyMilli <= BigInt(i.min_qty_milli ?? "0") && (i.min_qty_milli !== null || i.qtyMilli <= 0n);
  const cats = useMemo(() => categoriesOf(items), [items]);
  const q = query.trim().toLowerCase();
  const alertOf = (i: StockItem) => alertsOf(i, acts ? acts.get(i.id) ?? { lastSoldAt: null, lastInAt: null } : undefined, now);
  const alertCounts = countAlerts(items, acts, now);
  const alertLabel: Record<InvAlert, string> = {
    out: tr("نفد", "Out"), low: tr("ينقص", "Low"), loss: tr("يُباع بخسارة", "Sold at a loss"), noPrice: tr("بلا سعر", "No price"),
    stale: tr(`راكد ${30}+ يوماً`, `No sale 30+ days`),
  };
  const alertColor: Record<InvAlert, string> = {
    out: "#B91C1C", low: "#C2410C", loss: "#B91C1C", noPrice: "#9a6b0b", stale: "#6D28D9",
  };
  const shown = sortItems(items.filter((i) => matchCategory(i.category, cat)
    && (show === "all" || (show === "short" ? low(i) : alertOf(i).includes(show)))
    && (!q || i.name.toLowerCase().includes(q) || i.sku === query.trim())), sort);
  // Groups only when the list spans more than one category (a picked chip already is one).
  const groups = grouped && !cat ? groupByCategory(shown) : null;
  const sortLabel: Record<InvSort, string> = {
    name: tr("الاسم", "Name"), qty: tr("الكمية", "Quantity"), value: tr("القيمة", "Value"), profit: tr("الربح", "Profit"),
  };
  const inStock = items.filter((i) => i.track_stock && i.qtyMilli > 0n);
  // The value of what is on the shelf from the purchases actually recorded (same as the dashboard);
  // only on a database without that figure, the quantity × the card's purchase price.
  const value = items.reduce((t, i) => t + shelfValue(i), 0n);
  const lowCount = items.filter(low).length;

  const listScan = useBarcodeScan((m) => notify("err", m));
  async function scan() {
    try {
      const code = await listScan.scan();
      if (!code) return;
      const found = items.find((i) => i.sku === code);
      // An unknown barcode starts a new item with that barcode filled in.
      if (found) setEditing(found); else { setNewBarcode(code); setEditing("new"); }
    } catch (e) { notify("err", errText(e, tr)); }
  }

  const row = (i: StockItem) => (
      <li key={i.id} className="flex items-center">
        <button onClick={() => setEditing(i)} className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-start">
          <span className="min-w-0 flex-1">
            <span className="block truncate font-semibold">{i.name}</span>
            {alertOf(i).length > 0 && (
              <span className="mb-0.5 mt-0.5 flex flex-wrap gap-1" data-alerts={alertOf(i).join(" ")}>
                {alertOf(i).map((a) => {
                  const act = acts?.get(i.id);
                  const text = a === "stale"
                    ? (act?.lastSoldAt != null ? tr(`لم يُبع منذ ${daysSince(act.lastSoldAt, now)} يوماً`, `No sale for ${daysSince(act.lastSoldAt, now)} days`) : tr("لم يُبع بعد", "Never sold"))
                    : alertLabel[a];
                  // Inline colours: readable on light and dark themes alike (white text on a solid colour).
                  return <span key={a} className="rounded-md px-1.5 py-px text-[10.5px] font-bold" style={{ background: alertColor[a], color: "#FFFFFF" }}>{text}</span>;
                })}
              </span>
            )}
            <span className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-xs text-[var(--muted)]">
              <span>{i.category ?? tr("بلا قسم", "Uncategorised")}</span>
              <span>{tr("بيع", "Sale")} <DualPrice ctx={ctx} minor={BigInt(i.price_minor)} code={false} inline className="font-semibold text-[var(--ink)]" subClassName="!text-[11px]" /></span>
              {i.list_currency === "USD" && i.list_price_minor != null && (
                <span className="chip bg-[var(--p-green-soft,#E3F7EF)] px-1.5 text-[11px] font-bold text-[var(--p-green,#18B879)]" title={tr("مثبّت بالدولار", "Pinned to the dollar")}>
                  $<span className="num" dir="ltr">{formatMinor(BigInt(i.list_price_minor), 2)}</span>
                </span>
              )}
              {averageCost(i) !== null && averageCost(i)! > 0n ? (
                <span title={tr("متوسط تكلفة القطعة من فواتير الشراء المسجّلة", "Average cost per unit from the recorded purchases")}>
                  {tr("متوسط الشراء", "Avg cost")} <DualPrice ctx={ctx} minor={averageCost(i)!} code={false} inline subClassName="!text-[11px]" />
                </span>
              ) : BigInt(i.cost_minor) > 0n && (
                <span>{tr("شراء", "Cost")} <DualPrice ctx={ctx} minor={BigInt(i.cost_minor)} code={false} inline subClassName="!text-[11px]" /></span>
              )}
              {sort === "profit" && unitProfit(i) !== null && (
                <span className={`font-semibold ${unitProfit(i)! < 0n ? "text-[var(--pome)]" : "text-[var(--p-green,#18B879)]"}`}>
                  {tr("ربح القطعة", "Profit/unit")} <DualPrice ctx={ctx} minor={unitProfit(i)!} code={false} inline subClassName="!text-[11px]" />
                </span>
              )}
            </span>
          </span>
          {i.track_stock ? (
            <span className={`text-end ${low(i) ? "text-[var(--pome)]" : ""}`}>
              <span className="num block text-lg font-bold leading-6">{qtyText(i.qtyMilli)}</span>
              <span className="text-xs">{unitText(i.unit, lang)}</span>
              {packText(i.qtyMilli, i.pack_size, lang, i.unit) && <span dir={lang === "en" ? "ltr" : "rtl"} className="block text-[11px] text-[var(--muted)]">{packText(i.qtyMilli, i.pack_size, lang, i.unit)}</span>}
            </span>
          ) : <span className="text-xs text-[var(--muted)]">{tr("بلا عدّ", "Not counted")}</span>}
        </button>
        {i.track_stock && (
          <button type="button" onClick={() => setReceiving(i)} className="btn btn-soft me-3 !min-h-11 !px-3"
            aria-label={tr(`استلام بضاعة: ${i.name}`, `Receive stock: ${i.name}`)} title={tr("استلام بضاعة", "Receive stock")}>
            <Truck className="h-5 w-5" />
          </button>
        )}
      </li>
  );

  return (
    <div className="space-y-3 pt-4">
      {listScan.camera}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap gap-2">
          <button type="button" onClick={() => { setNewBarcode(""); setEditing("new"); }} className="btn btn-primary !min-h-11">
            <Plus className="h-5 w-5" />{tr("صنف جديد", "New item")}
          </button>
          {onInvoice && (
            <button type="button" onClick={onInvoice} className="btn btn-soft !min-h-11">
              <Truck className="h-5 w-5" />{tr("فاتورة مورد", "Supplier invoice")}
            </button>
          )}
        </div>
        <FxBadge ctx={ctx} cta />
      </div>
      <div className="grid grid-cols-3 gap-2">
        <div className="tile min-w-0 px-3 py-2.5"><div className="text-xs text-[var(--muted)]">{tr("أصناف متوفرة", "In stock")}</div><div className="num text-lg font-bold">{inStock.length}</div></div>
        <div className="tile min-w-0 px-3 py-2.5"><div className="text-xs text-[var(--muted)]">{tr("قيمة البضاعة", "Stock value")}</div><DualPrice ctx={ctx} minor={value} code={false} className="block text-lg font-bold" subClassName="truncate !text-[11px]" /></div>
        <button type="button" aria-pressed={show === "short"} onClick={() => setShow(show === "short" ? "all" : "short")}
          className={`tile min-w-0 px-3 py-2.5 text-start ${show === "short" ? "!border-[var(--pome)]" : ""}`}>
          <div className="text-xs text-[var(--muted)]">{show === "short" ? tr("تنقص · عرض الكل", "Low · show all") : tr("تنقص", "Low stock")}</div>
          <div className={`num text-lg font-bold ${lowCount ? "text-[var(--pome)]" : ""}`}>{lowCount}</div>
        </button>
      </div>

      <div className="flex gap-2">
        <input className="field" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("ابحث عن صنف أو باركود", "Search items or barcode")} />
        <button onClick={() => void scan()} className="btn btn-soft !px-3" aria-label={tr("البحث بالباركود", "Find by barcode")}><Camera className="h-5 w-5" /></button>
      </div>

      {INV_ALERTS.some((a) => alertCounts[a] > 0) && (
        <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={tr("تنبيهات المخزون", "Stock alerts")}>
          <span className="text-xs font-semibold text-[var(--muted)]">{tr("تنبيهات:", "Alerts:")}</span>
          {INV_ALERTS.filter((a) => alertCounts[a] > 0).map((a) => (
            <button key={a} type="button" aria-pressed={show === a} onClick={() => setShow(show === a ? "all" : a)}
              // Solid colour with white text in both themes; the picked one gets a ring and a tick.
              className={`chip shrink-0 px-3 py-1.5 text-[13px] font-semibold ${show === a ? "ring-2 ring-[var(--ink)] ring-offset-2 ring-offset-[var(--bg,#fff)]" : ""}`}
              style={{ background: alertColor[a], color: "#FFFFFF" }}>
              {show === a && "✓ "}{alertLabel[a]} <span className="num mx-1" dir="ltr">{alertCounts[a]}</span>
            </button>
          ))}
        </div>
      )}

      <CategoryChips cats={cats} value={cat} onChange={setCat} withNone={items.some((i) => !i.category)} />

      <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={tr("ترتيب المخزون", "Arrange stock")}>
        <span className="text-xs font-semibold text-[var(--muted)]">{tr("ترتيب:", "Sort:")}</span>
        {INV_SORTS.map((k) => (
          <button key={k} type="button" aria-pressed={sort === k} onClick={() => setSort(k)}
            className={`chip shrink-0 border px-3 py-1.5 text-[13px] font-semibold ${sort === k ? "border-[var(--night)] bg-[var(--night)] text-white" : "border-[var(--line)] bg-white text-[var(--ink)]"}`}>
            {sortLabel[k]}
          </button>
        ))}
        {cats.length > 0 && (
          <button type="button" aria-pressed={grouped} onClick={() => setGrouped(!grouped)}
            className={`chip shrink-0 border px-3 py-1.5 text-[13px] font-semibold ms-auto ${grouped ? "border-[var(--night)] bg-[var(--night)] text-white" : "border-[var(--line)] bg-white text-[var(--ink)]"}`}>
            {tr("حسب القسم", "By category")}
          </button>
        )}
      </div>

      {shown.length && groups ? (
        <div className="space-y-3">
          {groups.map((g) => (
            <section key={g.category ?? ""} aria-label={g.category ?? tr("بلا قسم", "Uncategorised")}>
              <div className="mb-1.5 flex min-w-0 items-baseline justify-between gap-2 px-1">
                <h3 className="min-w-0 truncate text-[15px] font-bold">{g.category ?? tr("بلا قسم", "Uncategorised")}
                  <span className="mx-1.5 text-xs font-semibold text-[var(--muted)]">· <span className="num" dir="ltr">{g.items.length}</span> {tr("صنف", "items")}</span>
                </h3>
                {g.valueMinor > 0n && <DualPrice ctx={ctx} minor={g.valueMinor} code={false} className="shrink-0 text-[13px] font-semibold text-[var(--muted)]" subClassName="!text-[11px]" />}
              </div>
              <ul className="tile divide-y divide-[var(--line)]">{g.items.map(row)}</ul>
            </section>
          ))}
        </div>
      ) : shown.length ? (
        <ul className="tile divide-y divide-[var(--line)]">
          {shown.map(row)}
        </ul>
      ) : loaded ? (
        <div className="tile p-6 text-center">
          <p className="text-[15px] leading-7 text-[var(--muted)]">{items.length
            ? (show === "short" ? tr("لا أصناف ناقصة.", "Nothing is low.") : show !== "all" ? tr("لا أصناف بهذا التنبيه.", "No items with this alert.") : tr("لا أصناف بهذا البحث.", "No items match this search."))
            : tr("لا أصناف بعد. اضغط «صنف جديد» وأدخل الكمية الموجودة.", "No items yet. Tap “New item” and enter the quantity you have.")}</p>
        </div>
      ) : <p className="py-6 text-center text-[var(--muted)]">{tr("جارِ التحميل…", "Loading…")}</p>}

      {editing && (
        <ProductSheet ctx={ctx} notify={notify} item={editing === "new" ? null : editing} barcode={newBarcode} cats={cats} nameOf={(id) => items.find((i) => i.id === id)?.name}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); onDone(); }}
          onReceive={(it) => { setEditing(null); setReceiving(it); }} />
      )}
      {receiving && (
        <ReceiveSheet ctx={ctx} notify={notify} item={receiving} openReceipt={openReceipt} onClose={() => setReceiving(null)}
          onDone={() => { setReceiving(null); void load(); onDone(); }} />
      )}
    </div>
  );
}

function ProductSheet({ ctx, notify, item, barcode, cats, nameOf, onClose, onSaved, onReceive }: {
  ctx: ShopContext; notify: Notify; item: StockItem | null; barcode: string; cats: string[]; nameOf: (id: string) => string | undefined; onClose: () => void; onSaved: () => void;
  onReceive: (item: StockItem) => void;
}) {
  const tr = useTr();
  const lang = useLang();
  const m = (v: string | null | undefined) => (v && BigInt(v) > 0n ? formatMinor(BigInt(v), ctx.decimals).replace(/,/g, "") : "");
  const [name, setName] = useState(item?.name ?? "");
  const [sku, setSku] = useState(item ? (item.sku.startsWith("QK-") ? "" : item.sku) : barcode);
  const [category, setCategory] = useState(item?.category ?? "");
  const [unit, setUnit] = useState(item?.unit ?? "unit");
  const [price, setPrice] = useState(m(item?.price_minor));
  const [cost, setCost] = useState(m(item?.cost_minor));
  const [track, setTrack] = useState(item ? item.track_stock : true);
  const [qty, setQty] = useState(item?.track_stock ? qtyText(item.qtyMilli) : "");
  const [minQty, setMinQty] = useState(item?.min_qty_milli ? qtyText(BigInt(item.min_qty_milli)) : "");
  const [packSize, setPackSize] = useState(item?.pack_size ? String(item.pack_size) : "");
  const [busy, setBusy] = useState(false);
  const dual = useDual(ctx);
  const [priceCur, setPriceCur] = useState<FxCur>("shop");
  const [costCur, setCostCur] = useState<FxCur>("shop");
  // Dollar-pinned price: only for a shop that sells in another currency with a USD rate set.
  const canPinUsd = ctx.currency !== "USD" && dual.other === "USD";
  const wasPinned = item?.list_currency === "USD" && item.list_price_minor != null;
  const [pinUsd, setPinUsd] = useState(wasPinned);
  const [usdPrice, setUsdPrice] = useState(wasPinned ? formatMinor(BigInt(item!.list_price_minor!), 2).replace(/,/g, "") : "");

  const skuScan = useBarcodeScan((m) => notify("err", m));
  async function scanSku() {
    try { const c = await skuScan.scan(); if (c) setSku(c); } catch (e) { notify("err", errText(e, tr)); }
  }

  async function save() {
    setBusy(true);
    try {
      // A price typed in the other currency is converted exactly into shop-currency minor units.
      const listUsdMinor = pinUsd && canPinUsd ? parseMinor(usdPrice || "0", dual.otherDecimals) : wasPinned ? null : undefined;
      if (listUsdMinor !== undefined && listUsdMinor !== null && listUsdMinor <= 0n) throw new Error(tr("اكتب سعر البيع بالدولار.", "Enter the price in dollars."));
      const priceMinor = listUsdMinor ? dual.toShopMinor(usdPrice, "other") : dual.toShopMinor(price || "0", priceCur);
      const costMinor = dual.toShopMinor(cost || "0", costCur);
      const qtyMilli = track && qty.trim() ? parseMinor(qty, 3) : null;
      if (qtyMilli !== null && qtyMilli > 0n && costMinor <= 0n && (!item || qtyMilli > item.qtyMilli) && !(item && averageCost(item))) {
        throw new Error(tr("اكتب سعر الشراء حتى تُحسب قيمة البضاعة وربحك بدقة.", "Enter the cost price so your stock value and profit are calculated accurately."));
      }
      // An item counted in cartons has no pieces-per-carton: its stock is already cartons.
      const pack = unit === "carton" ? null : parsePackSize(packSize);
      const id = await saveProduct(supabase, ctx, {
        id: item?.id ?? null, name, sku, category, unit, priceMinor, costMinor, trackStock: track,
        minQtyMilli: track && minQty.trim() ? parseMinor(minQty, 3) : null, listUsdMinor,
        packSize: pack === (item?.pack_size ?? null) ? undefined : pack,
      });
      if (track && qtyMilli !== null) {
        const wasTracked = item?.track_stock ?? false;
        if (!item || !wasTracked) {
          // First quantity of a new or newly tracked item: stock already owned, not profit.
          await recordOpeningStock(supabase, ctx, id, qtyMilli, costMinor);
        } else {
          // A surplus found in a count is valued at the actual average cost when it is known.
          await recordStockCount(supabase, ctx, item, qtyMilli, averageCost(item) || costMinor);
        }
      }
      notify("ok", item ? tr(`حُفظ ${name.trim()}`, `Saved ${name.trim()}`) : tr(`أُضيف ${name.trim()}`, `Added ${name.trim()}`));
      onSaved();
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }

  return (
    <Sheet title={item ? tr("تعديل صنف", "Edit item") : tr("صنف جديد", "New item")} onClose={onClose}>
      {skuScan.camera}
      <div className="space-y-3">
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("اسم الصنف", "Item name")} aria-label={tr("اسم الصنف", "Item name")} />
        <div className="flex gap-2">
          <input className="field num" dir="ltr" inputMode="numeric" value={sku} onChange={(e) => setSku(e.target.value)} placeholder={tr("الباركود (اختياري)", "Barcode (optional)")} aria-label={tr("الباركود", "Barcode")} />
          <button onClick={() => void scanSku()} className="btn btn-soft !px-3" aria-label={tr("مسح الباركود", "Scan barcode")}><Camera className="h-5 w-5" /></button>
        </div>
        <div>
          <input className="field" list="sama-cats" value={category} onChange={(e) => setCategory(e.target.value)} placeholder={tr("القسم: مواد غذائية، منظفات، أدوات صحية…", "Category: groceries, cleaning, toiletries…")} aria-label={tr("القسم", "Category")} />
          <datalist id="sama-cats">{cats.map((c) => <option key={c} value={c} />)}</datalist>
          {cats.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {cats.map((c) => <button key={c} onClick={() => setCategory(c)} className={`chip border px-3 py-1 text-xs ${category === c ? "border-[var(--night)] bg-[var(--night)] text-white" : "border-[var(--line)] bg-white"}`}>{c}</button>)}
            </div>
          )}
        </div>
        <div>
          <div className="mb-1 text-sm text-[var(--muted)]">{tr("الوحدة", "Unit")}</div>
          <div className="seg">{UNITS.map((u) => <button key={u.id} aria-pressed={unit === u.id} onClick={() => setUnit(u.id)}>{lang === "en" ? unitText(u.id, lang) : u.name /* Arabic keeps the lib label */}</button>)}</div>
        </div>
        {unit !== "carton" && <label className="block">
          <span className="mb-1 block text-sm text-[var(--muted)]">{tr(`كم ${unitText(unit, lang)} في الكرتونة؟ (اختياري)`, `${unitText(unit, lang)} per carton (optional)`)}</span>
          <input className="field num" inputMode="numeric" value={packSize} onChange={(e) => setPackSize(e.target.value)} placeholder={tr("مثلاً 24", "e.g. 24")} />
          {packSize.trim() && <span className="mt-1 block text-xs text-[var(--muted)]">{tr("تشتري بالكرتونة ويُعدّ المخزون ويُباع بالقطعة. الأسعار هنا للقطعة الواحدة.", "Buy by the carton; stock is counted and sold by the piece. Prices here are per piece.")}</span>}
        </label>}
        <div className="grid grid-cols-2 gap-2">
          {pinUsd && canPinUsd ? (
            <div>
              <div className="mb-1 flex min-h-6 items-center justify-between gap-1 text-sm text-[var(--muted)]">
                <span>{tr("سعر البيع بالدولار", "Selling price in USD")}</span>
                <span className="chip bg-[var(--p-green-soft,#E3F7EF)] px-2 py-0.5 text-[11px] font-bold text-[var(--p-green,#18B879)]">USD</span>
              </div>
              <input className="field num" inputMode="decimal" dir="ltr" value={usdPrice} onChange={(e) => setUsdPrice(e.target.value)} placeholder="0.00"
                aria-label={tr("سعر البيع بالدولار", "Selling price in USD")} />
              <FxHint ctx={ctx} dual={dual} text={usdPrice} cur="other" />
            </div>
          ) : (
            <div>
              <div className="mb-1 flex min-h-6 items-center justify-between gap-1 text-sm text-[var(--muted)]">
                <span>{tr("سعر البيع", "Selling price")}</span>
                <FxCurToggle ctx={ctx} dual={dual} cur={priceCur} onCur={(c) => { setPrice(dual.convertText(price, priceCur, c)); setPriceCur(c); }} />
              </div>
              <input className="field num" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0"
                aria-label={`${tr("سعر البيع", "Selling price")} (${priceCur === "other" && dual.other ? dual.other : ctx.currency})`} />
              <FxHint ctx={ctx} dual={dual} text={price} cur={priceCur} />
            </div>
          )}
          <div>
            <div className="mb-1 flex min-h-6 items-center justify-between gap-1 text-sm text-[var(--muted)]">
              <span>{tr("سعر الشراء", "Cost price")}</span>
              <FxCurToggle ctx={ctx} dual={dual} cur={costCur} onCur={(c) => { setCost(dual.convertText(cost, costCur, c)); setCostCur(c); }} />
            </div>
            <input className="field num" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0"
              aria-label={`${tr("سعر الشراء", "Cost price")} (${costCur === "other" && dual.other ? dual.other : ctx.currency})`} />
            <FxHint ctx={ctx} dual={dual} text={cost} cur={costCur} />
          </div>
        </div>
        {item && averageCost(item) !== null && averageCost(item)! > 0n && (
          <p className="-mt-1 text-xs leading-5 text-[var(--muted)]">
            {tr("متوسط الشراء الفعلي من الفواتير: ", "Actual average cost from purchases: ")}
            <DualPrice ctx={ctx} minor={averageCost(item)!} code={false} inline className="font-semibold text-[var(--ink)]" subClassName="!text-[11px]" />
            {tr(". سعر الشراء أعلاه يُقترح عند الشراء القادم ولا يغيّر قيمة المخزون.", ". The cost price above is suggested for the next purchase and does not change the stock value.")}
          </p>
        )}
        {(canPinUsd || wasPinned) && (
          <label className="tile flex items-center justify-between gap-3 p-3">
            <span>
              <span className="block font-semibold">{tr("ثبّت سعر البيع بالدولار", "Pin the selling price to the dollar")}</span>
              <span className="text-xs text-[var(--muted)]">{tr(`يتغيّر سعره بالـ${ctx.currency} وحده عند تغيير سعر الصرف.`, `Its ${ctx.currency} price follows the exchange rate automatically.`)}</span>
            </span>
            <input type="checkbox" className="h-6 w-6 accent-[var(--primary)]" checked={pinUsd} disabled={!canPinUsd && !pinUsd}
              onChange={(e) => {
                const on = e.target.checked;
                if (on && !usdPrice) setUsdPrice(dual.convertText(price, priceCur, "other"));
                if (!on && usdPrice) { setPrice(dual.convertText(usdPrice, "other", "shop")); setPriceCur("shop"); }
                setPinUsd(on);
              }} />
          </label>
        )}
        <div className="tile p-3">
          <label className="flex items-center justify-between gap-3">
            <span><span className="block font-semibold">{tr("عدّ الكمية في المخزون", "Track stock quantity")}</span><span className="text-xs text-[var(--muted)]">{tr("أوقفه للخدمات أو ما لا يُعدّ.", "Turn off for services or things you don't count.")}</span></span>
            <input type="checkbox" className="h-6 w-6 accent-[var(--primary)]" checked={track} disabled={!!item?.track_stock} onChange={(e) => setTrack(e.target.checked)} />
          </label>
          {track && (
            <div className="mt-3 grid grid-cols-2 gap-2">
              <label className="block"><span className="mb-1 block text-sm text-[var(--muted)]">{item?.track_stock ? tr("الكمية الموجودة الآن (جرد)", "Quantity on hand (stock count)") : tr("الكمية الموجودة الآن", "Quantity on hand")}</span>
                <input className="field num" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="0" /></label>
              <label className="block"><span className="mb-1 block text-sm text-[var(--muted)]">{tr("نبّهني إن قلّت عن", "Alert me below")}</span>
                <input className="field num" inputMode="decimal" value={minQty} onChange={(e) => setMinQty(e.target.value)} placeholder={tr("مثلاً 5", "e.g. 5")} /></label>
            </div>
          )}
        </div>
        {item && canReceive(ctx, item) && (
          <button onClick={() => onReceive(item)} className="btn btn-soft w-full">
            <Truck className="h-5 w-5" /> {tr("استلام بضاعة لهذا الصنف", "Receive stock for this item")}
          </button>
        )}
        {item ? <ItemPhotos ctx={ctx} notify={notify} productId={item.id} nameOf={nameOf} />
          : <p className="text-xs text-[var(--muted)]">{tr("للتعرّف على القطعة بالصورة: احفظ الصنف، ثم افتحه واضغط «صوّر القطعة».", "To recognise this item by photo: save it, then open it and tap “Photograph”.")}</p>}
        <button onClick={() => void save()} disabled={busy || !name.trim()} className="btn btn-primary w-full !min-h-12 text-base">{busy ? tr("جارِ الحفظ…", "Saving…") : tr("حفظ", "Save")}</button>
      </div>
    </Sheet>
  );
}
