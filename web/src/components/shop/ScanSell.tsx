"use client";
// البيع بالكاميرا: بعد مسح الباركود تظهر نافذة بنصف الشاشة فوراً، فيها اسم القطعة وسعرها
// بالعملتين وكميتها في المخزون، وزر بيع كبير. لا انتقال إلى قسم المبيعات ولا إشعارات منبثقة.
// البيع يمر بنفس الدالة المختبرة (recordTrade)، ودون إنترنت يُحفظ على الجهاز كما في شاشة البيع.
import { saveWait } from "@/lib/save-wait";
import { useBackLayer } from "@/lib/use-back-layer";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Minus, PackageX, Plus, Receipt, ScanLine, X } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { parseQty, stepQty } from "@/lib/money";
import { findByCode } from "@/lib/barcode";
import { qtyText } from "@/lib/share";
import { cacheKey, loadCache } from "@/lib/outbox";
import { localizeErrorText } from "@/lib/rpc-errors";
import {
  cartTotal, listProducts, LOST_CONNECTION, queueOfflineSale, recordTrade,
  type ShopContext, type ShopProduct,
} from "@/lib/shop";
import { useBarcodeScan } from "./BarcodeCamera";
import { useMistakeGuard } from "./MistakeGuard";
import { checkTrade } from "@/lib/mistake-guard";
import { opSig, packText, unitText, useSoftConfirm } from "./ShopBits";
import { useLang, useTr } from "@/components/premium/i18n";
import { DualPrice, Money } from "@/components/premium/fx";

type State =
  /** fresh: the price was confirmed from the server (or could not be, offline); selling waits for it. */
  | { kind: "item"; product: ShopProduct; stock: bigint | null | undefined; fresh: boolean }
  | { kind: "unknown"; code: string }
  | { kind: "sold"; product: ShopProduct; qtyMilli: bigint; total: bigint; invoiceId: string | null; number: string | null };

/** Quantity on hand of one product in the shop's branch; null when it cannot be read now. */
async function stockOf(ctx: ShopContext, productId: string): Promise<bigint | null> {
  const { data, error } = await supabase.from("v_stock_on_hand").select("qty_milli, branch_id")
    .eq("org_id", ctx.orgId).eq("product_id", productId);
  if (error) return null;
  let q = 0n;
  for (const r of data ?? []) {
    if (ctx.branchId && r.branch_id && r.branch_id !== ctx.branchId) continue;
    q += BigInt(String(r.qty_milli ?? "0"));
  }
  return q;
}

export function ScanSell({ ctx, request, notify, onDone, openReceipt, onUnknown }: {
  ctx: ShopContext;
  /** Only for a camera that cannot open; the scan itself shows no pop-up messages. */
  notify: (type: "ok" | "err", text: string) => void;
  /** Increases each time the seller asks to scan; 0 = never asked. */
  request: number;
  onDone: () => void;
  openReceipt: (id: string) => void;
  /** A code that is not a saved item: continue in the sale screen to name and price it. */
  onUnknown: (code: string) => void;
}) {
  const tr = useTr();
  const lang = useLang();
  const [state, setState] = useState<State | null>(null);
  const [qty, setQty] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const products = useRef<ShopProduct[]>([]);
  const key = cacheKey("products", ctx.orgId, ctx.currency);
  const { scan, camera } = useBarcodeScan((m) => notify("err", m));

  // The saved copy answers at once; a fresh list is fetched behind it for the next scan.
  const refresh = useCallback(async () => {
    try {
      const fresh = await listProducts(supabase, ctx);
      // listProducts keeps the server's list itself; offline it adds queued new items, never saved here.
      products.current = fresh;
    } catch { /* offline: keep the saved copy */ }
  }, [ctx]);
  useEffect(() => {
    products.current = loadCache<ShopProduct>(key);
    void refresh();
  }, [key, refresh]);

  // Each scan has its number: an answer that comes after the sheet was closed, or after another scan, is dropped.
  const turn = useRef(0);
  const show = useCallback(async (code: string) => {
    const mine = ++turn.current;
    setError(""); setQty("1");
    const cached = findByCode(products.current, code);
    // The saved copy shows at once; the current price is confirmed before selling.
    if (cached) setState({ kind: "item", product: cached, stock: cached.track_stock ? undefined : null, fresh: false });
    else notify("ok", tr("جارٍ البحث عن هذا الباركود…", "Looking for this barcode…"));
    // The current list (price, still sold, same barcode); null when it cannot be read now (offline).
    const fetchNow = async (): Promise<ShopProduct | null | undefined> => {
      const list = await listProducts(supabase, ctx).catch(() => null);
      if (!list) return null;
      products.current = list;
      return findByCode(list, code);
    };
    const [now, stock] = await Promise.all([
      fetchNow(),
      cached?.track_stock ? stockOf(ctx, cached.id).catch(() => null) : Promise.resolve(null),
    ]);
    if (turn.current !== mine) return;
    if (now === undefined) { setState({ kind: "unknown", code }); return; } // removed, or never saved
    const product = now ?? cached;
    if (!product) { setState({ kind: "unknown", code }); return; }
    const s = product.id === cached?.id ? stock : product.track_stock ? await stockOf(ctx, product.id).catch(() => null) : null;
    if (turn.current !== mine) return;
    setState((cur) => (cur?.kind === "sold" ? cur : { kind: "item", product, stock: product.track_stock ? s : null, fresh: true }));
  }, [ctx, notify, tr]);

  const startScan = useCallback(async () => {
    turn.current++;
    setState(null);
    const code = await scan();
    if (code) await show(code);
  }, [scan, show]);

  // Starts at the current request, so remounting (another shop or branch) never opens the camera by itself.
  const seen = useRef(request);
  const busyRef = useRef(false);
  const soft = useSoftConfirm();
  useEffect(() => {
    // A sale in progress keeps its sheet: a new scan waits until the answer is shown.
    if (request > seen.current && !busyRef.current) { seen.current = request; void startScan(); }
  }, [request, startScan]);

  // Nothing closes the sheet while a sale is being sent, so its result is always seen.
  const close = () => { if (busyRef.current) return; turn.current++; setState(null); setError(""); };
  // Back closes the sheet, except while a sale is being sent (its result must be seen).
  useBackLayer(state !== null, () => { if (!busyRef.current) { turn.current++; setState(null); setError(""); } });

  let qtyMilli = 0n;
  try { qtyMilli = parseQty(qty || "0"); } catch { qtyMilli = 0n; }
  const item = state?.kind === "item" ? state : null;
  const price = item ? BigInt(item.product.price_minor) : 0n;
  const total = item && qtyMilli > 0n ? cartTotal([{ productId: item.product.id, name: item.product.name, qtyMilli, unitMinor: price }]) : 0n;
  const step = (d: bigint) => setQty(qtyText(stepQty(qtyMilli, d)));
  const guard = useMistakeGuard(ctx.orgId, ctx.decimals, ctx.role === "cashier");

  // The same questions as on the invoice: a loss, or a quantity that looks like a slip.
  function askThenSell() {
    if (!item || !item.fresh || total <= 0n || busyRef.current) return;
    guard.ask(checkTrade("sales", [{ productId: item.product.id, name: item.product.name, qtyMilli, unitMinor: price }], [item.product]), () => void sell());
  }
  async function sell() {
    if (!item || !item.fresh || total <= 0n || busyRef.current) return;
    busyRef.current = true;
    setBusy(true); setError("");
    const line = { productId: item.product.id, name: item.product.name, qtyMilli, unitMinor: price };
    const sig = opSig("scan", item.product.id, qtyMilli, price);
    const queued = () => {
      queueOfflineSale(ctx, [line], total, null, { force: soft.force(sig) });
      soft.clear();
      setState({ kind: "sold", product: item.product, qtyMilli, total, invoiceId: null, number: null });
      onDone();
    };
    try {
      if (typeof navigator !== "undefined" && navigator.onLine === false) { queued(); return; }
      const done = await recordTrade(supabase, ctx, "sales", [line], total, null, "box", saveWait());
      setState({ kind: "sold", product: item.product, qtyMilli, total, invoiceId: done.invoiceId, number: done.number });
      onDone();
    } catch (e) {
      // Kept on the device after a lost reply; a check that refuses it then is shown, never swallowed.
      let err: unknown = e;
      if (e instanceof Error && e.message.includes(LOST_CONNECTION)) { try { queued(); err = null; } catch (q) { err = q; } }
      if (err) { soft.note(err, sig); setError(err instanceof Error ? localizeErrorText(err.message) : tr("حدث خطأ", "Something went wrong")); }
    } finally { busyRef.current = false; setBusy(false); }
  }

  const unit = item ? unitText(item.product.unit, lang) : "";
  const low = item && item.stock != null && item.product.min_qty_milli != null && item.stock <= BigInt(item.product.min_qty_milli);

  return (
    <>
      {camera}
      {guard.view}
      {state && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end" role="dialog" aria-modal="true"
          aria-label={state.kind === "unknown" ? tr("قطعة غير مسجّلة", "Unknown item") : state.product.name}>
          <button className="sheet-backdrop absolute inset-0" aria-label={tr("إغلاق", "Close")} onClick={close} disabled={busy} />
          <div className="sheet relative mx-auto flex max-h-[62vh] min-h-[50vh] w-full max-w-xl flex-col overflow-y-auto px-4 pb-[max(env(safe-area-inset-bottom),16px)] pt-2">
            <div className="mb-2 flex justify-center"><span className="grip" /></div>
            <button onClick={close} disabled={busy} className="btn btn-soft absolute end-3 top-3 !min-h-9 !px-2" aria-label={tr("إغلاق", "Close")}><X className="h-5 w-5" /></button>

            {state.kind === "item" && (
              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <div className="min-w-0 pe-12">
                  <h2 className="line-clamp-2 text-2xl font-extrabold leading-8">{state.product.name}</h2>
                  <p className="mt-0.5 truncate text-sm text-[var(--muted)]">
                    {state.product.category ?? tr("بلا قسم", "Uncategorised")} · <span className="num" dir="ltr">{state.product.sku}</span>
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="tile min-w-0 px-3 py-2.5">
                    <div className="text-xs text-[var(--muted)]">{tr("السعر", "Price")}</div>
                    {price > 0n
                      ? <DualPrice ctx={ctx} minor={price} className="block text-2xl font-extrabold" subClassName="!text-base" />
                      : <div className="text-base font-bold text-[var(--pome)]">{tr("بلا سعر", "No price")}</div>}
                  </div>
                  <div className={`tile min-w-0 px-3 py-2.5 ${low ? "!border-[var(--pome)]" : ""}`}>
                    <div className="text-xs text-[var(--muted)]">{tr("في المخزون", "In stock")}</div>
                    {state.stock === null
                      ? <div className="text-base font-semibold text-[var(--muted)]">{state.product.track_stock ? "—" : tr("بلا عدّ", "Not counted")}</div>
                      : state.stock === undefined
                        ? <div className="text-2xl font-extrabold text-[var(--muted)]">…</div>
                        : <>
                            <div className={`text-2xl font-extrabold ${low || state.stock <= 0n ? "text-[var(--pome)]" : ""}`}>
                              <span className="num" dir="ltr">{qtyText(state.stock)}</span> <span className="text-base font-bold">{unit}</span>
                            </div>
                            {packText(state.stock, state.product.pack_size, lang, state.product.unit) && (
                              <div dir={lang === "en" ? "ltr" : "rtl"} className="text-xs text-[var(--muted)]">{packText(state.stock, state.product.pack_size, lang, state.product.unit)}</div>
                            )}
                          </>}
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-sm font-semibold text-[var(--muted)]">{tr("العدد", "Quantity")}</span>
                  <div className="flex items-center rounded-xl border border-[var(--line)] bg-white">
                    <button onClick={() => step(-1000n)} className="grid h-12 w-12 place-items-center" aria-label={tr("إنقاص", "Decrease")}><Minus className="h-5 w-5" /></button>
                    <input className="num h-12 w-16 bg-transparent text-center text-xl font-bold outline-none" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} aria-label={tr("العدد", "Quantity")} />
                    <button onClick={() => step(1000n)} className="grid h-12 w-12 place-items-center" aria-label={tr("زيادة", "Increase")}><Plus className="h-5 w-5" /></button>
                  </div>
                </div>

                {error && <p className="rounded-xl bg-[var(--pome)]/10 px-3 py-2 text-sm font-semibold text-[var(--pome)]">{error}</p>}
                {price <= 0n && <p className="text-sm text-[var(--muted)]">{tr("حدّد سعر البيع لهذه القطعة من المخزون أولاً.", "Set this item's selling price in Inventory first.")}</p>}

                <div className="mt-auto space-y-2 pt-1">
                  <button onClick={askThenSell} disabled={busy || !state.fresh || total <= 0n}
                    className="btn btn-primary flex w-full items-center justify-center gap-3 !min-h-16 !rounded-2xl text-xl font-extrabold">
                    {busy ? tr("جارِ البيع…", "Selling…") : !state.fresh ? tr("جارِ التأكد من السعر…", "Checking the price…") : <>
                      <span>{tr("بيع", "Sell")}</span>
                      <Money ctx={ctx} minor={total} className="text-end" subClassName="!text-[12px] !text-white/80" />
                    </>}
                  </button>
                  <button onClick={() => void startScan()} disabled={busy} className="btn btn-soft flex w-full items-center justify-center gap-2 !min-h-12">
                    <ScanLine className="h-5 w-5" /> {tr("امسح قطعة أخرى", "Scan another item")}
                  </button>
                </div>
              </div>
            )}

            {state.kind === "sold" && (
              <div className="flex flex-1 flex-col items-center gap-3 pt-2 text-center">
                <CheckCircle2 className="h-14 w-14 text-[var(--p-green,#18B879)]" />
                <h2 className="text-2xl font-extrabold">{tr("تم البيع", "Sold")}</h2>
                <p className="text-base">
                  <span className="num" dir="ltr">{qtyText(state.qtyMilli)}</span> × {state.product.name}
                </p>
                <DualPrice ctx={ctx} minor={state.total} className="text-3xl font-extrabold" subClassName="!text-base" />
                {!state.invoiceId && <p className="text-sm text-[var(--muted)]">{tr("لا يوجد اتصال: حُفظ البيع على الجهاز ويُرسل عند عودة الإنترنت.", "Offline: the sale is saved on this device and sent when the internet is back.")}</p>}
                <div className="mt-auto w-full space-y-2">
                  <button onClick={() => void startScan()} className="btn btn-primary flex w-full items-center justify-center gap-2 !min-h-16 !rounded-2xl text-xl font-extrabold">
                    <ScanLine className="h-6 w-6" /> {tr("امسح القطعة التالية", "Scan the next item")}
                  </button>
                  {state.invoiceId && (
                    <button onClick={() => { const id = state.invoiceId!; close(); openReceipt(id); }} className="btn btn-soft flex w-full items-center justify-center gap-2 !min-h-12">
                      <Receipt className="h-5 w-5" /> {tr(`الإيصال ${state.number ?? ""}`, `Receipt ${state.number ?? ""}`)}
                    </button>
                  )}
                </div>
              </div>
            )}

            {state.kind === "unknown" && (
              <div className="flex flex-1 flex-col items-center gap-3 pt-2 text-center">
                <PackageX className="h-12 w-12 text-[var(--muted)]" />
                <h2 className="text-xl font-extrabold">{tr("هذه القطعة غير مسجّلة", "This item isn't saved yet")}</h2>
                <p className="num text-lg" dir="ltr">{state.code}</p>
                <div className="mt-auto w-full space-y-2">
                  <button onClick={() => { const c = state.code; close(); onUnknown(c); }} className="btn btn-primary w-full !min-h-14 text-lg font-bold">
                    {tr("أضف اسمها وسعرها وبِعها", "Add its name and price, then sell")}
                  </button>
                  <button onClick={() => void startScan()} className="btn btn-soft flex w-full items-center justify-center gap-2 !min-h-12">
                    <ScanLine className="h-5 w-5" /> {tr("امسح مرة أخرى", "Scan again")}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
