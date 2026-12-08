"use client";
import { useBackLayer } from "@/lib/use-back-layer";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Camera, ChevronDown, ChevronUp, Home, Image as ImageIcon, Minus, MoreHorizontal, Package, Phone, Plus, Printer, RefreshCw, RotateCcw, ScanSearch, Share2, ShoppingCart,
  Trash2, Truck, Users, Wallet, Wrench, X, Zap,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { shareNodeAsImage } from "@/lib/share-image";
import { ReminderCard, type ReminderCardData } from "./ReminderCard";
import { formatMinor, parseMinor } from "@/lib/money";
import { isPack } from "@/lib/pack";
import { useBarcodeScan } from "./BarcodeCamera";
import { useImageMatch } from "./ImageMatch";
import { CategoryChips, dateText, matchCategory, opSig, useSoftConfirm } from "./ShopBits";
import { useLang, useTr, type Tr } from "@/components/premium/i18n";
import { amountDueToday, type LinkedDebt } from "@/lib/linked-debt";
import { cacheKey, isLocalId, loadCache, mayQueue, saveCache } from "@/lib/outbox";
import { isOffline } from "@/lib/offline-read";
import { isNetworkError } from "@/lib/op-key";
import { isNative, openExternal, shareText } from "@/lib/native-share";
import { DualPrice, dualText, Money as FxMoney, otherOf, EMPTY_PAY, FxBadge, FxCurToggle, FxHint, payDust, payReceived, TwoCurrencyPay, useDual, type FxCur, type PayText } from "@/components/premium/fx";
import { cashOutcome } from "@/lib/fx";
import {
  clock, debtReminderText, dialCodeFor, lineTotal, normalizePhone, qtyText, receiptText, whatsappLink,
  type Receipt,
} from "@/lib/share";
import {
  cartTotal, categoriesOf, listContacts, listLinkedDebts, receiveLinkedPayment, LOST_CONNECTION, listProducts, loadRecent, loadToday, recordExpense, recordTrade, settleBalance, syncOutbox,
  queueOfflineTrade, queueOfflineExpense, queueOfflinePayment, applyQueued, saveBalancesCopy, loadBalancesCopy,
  offlineProducts, offlineContacts, queueOfflineContact, addContactAnyway, canKeepOffline, resolvedTrade, queuedNow, listBalancesOnline,
  type Balance, type CartLine, type RecentItem, type ShopContact, type ShopContext, type ShopProduct, type TodayFigures,
} from "@/lib/shop";

export type Notify = (type: "ok" | "err", text: string) => void;
type Base = { ctx: ShopContext; notify: Notify };

const fmt = (ctx: ShopContext, v: bigint) => formatMinor(v, ctx.decimals);
const errText = (e: unknown, tr?: Tr) => (e instanceof Error ? e.message : tr ? tr("حدث خطأ", "Something went wrong") : "حدث خطأ");

/** An amount with its equivalent in the other currency under it (see Money in premium/fx). */
function Money({ ctx, value, className = "", sign }: { ctx: ShopContext; value: bigint; className?: string; sign?: "+" | "-" }) {
  return <FxMoney ctx={ctx} minor={value} className={className} sign={sign} subClassName="!text-[12px]" />;
}

const TONES = ["#1f3158", "#8a5a00", "#1f7a56", "#a33a3a", "#3d5a80", "#6b4e9b"];
function tone(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return TONES[h % TONES.length];
}
function Initial({ name, size = 40 }: { name: string; size?: number }) {
  const c = tone(name);
  return (
    <span aria-hidden className="grid shrink-0 place-items-center rounded-xl font-bold text-white" style={{ width: size, height: size, background: c, fontSize: size * 0.42 }}>
      {(name.trim()[0] ?? "؟").toUpperCase()}
    </span>
  );
}

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const tr = useTr();
  useBackLayer(true, onClose); // the phone's Back button closes the sheet
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end" role="dialog" aria-modal="true" aria-label={title}>
      <button className="sheet-backdrop absolute inset-0" aria-label={tr("إغلاق", "Close")} onClick={onClose} />
      <div className="sheet relative mx-auto w-full max-w-xl px-4 pb-[max(env(safe-area-inset-bottom),16px)] pt-2">
        <div className="mb-2 flex justify-center"><span className="grip" /></div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold">{title}</h2>
          <button onClick={onClose} className="btn btn-soft !min-h-9 !px-2" aria-label={tr("إغلاق", "Close")}><X className="h-5 w-5" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/* ================= اليوم ================= */
export function TodayScreen({ ctx, notify, openReceipt, go, quick }: Base & { openReceipt: (id: string) => void; go: (tab: "debts") => void; quick?: (tab: "expense" | "debts") => void }) {
  const tr = useTr();
  const [data, setData] = useState<TodayFigures | null>(null);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [t, r] = await Promise.all([loadToday(supabase, ctx), loadRecent(supabase, ctx)]);
      setData(t); setRecent(r);
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }, [ctx, notify, tr]);
  useEffect(() => { void load(); }, [load]);

  const now = new Date();
  const salesCountText = (n: number) => tr(`${n} فاتورة`, `${n} ${n === 1 ? "sale" : "sales"}`);
  const row = (label: string, value: bigint, sign: "+" | "-", hint?: string) => (
    <div className="flex items-baseline justify-between py-1.5">
      <span className="text-[15px]">{label}{hint && <span className="ms-2 text-xs text-[var(--muted)]">{hint}</span>}</span>
      <Money ctx={ctx} value={value} sign={sign === "-" ? "-" : undefined} className={`text-end text-[17px] font-semibold ${sign === "-" ? "text-[var(--pome)]" : ""}`} />
    </div>
  );

  return (
    <div>
      <section className="band -mx-4 -mt-px rounded-b-[28px] px-4 pb-9 pt-1">
        <div className="paper px-5 pb-5 pt-4">
          <div className="mb-2 flex items-center justify-between text-sm text-[var(--muted)]">
            <span>{tr("حساب اليوم حتى الساعة", "Today so far, as of")} <span className="num">{clock(now)}</span></span>
            <button onClick={() => void load()} disabled={busy} aria-label={tr("تحديث", "Refresh")} className="rounded-lg p-1 text-[var(--night)]">
              <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
            </button>
          </div>
          {!data ? <p className="py-8 text-center text-[var(--muted)]">{tr("جارِ الحساب…", "Calculating…")}</p> : data.profit ? (
            <>
              {row(tr("المبيعات", "Sales"), data.profit.revenue, "+", salesCountText(data.salesCount))}
              {row(tr("تكلفة البضاعة المباعة", "Cost of goods sold"), data.profit.cogs, "-")}
              {row(tr("المصاريف", "Expenses"), data.profit.expenses, "-")}
              <div className="rule my-2" />
              <div className="flex items-end justify-between pt-1">
                <span className="text-base font-bold">{tr("ربح اليوم", "Today's profit")}</span>
                <Money ctx={ctx} value={data.profit.net} className={`text-[34px] font-bold leading-none ${data.profit.net < 0n ? "text-[var(--pome)]" : "text-[var(--mint)]"}`} />
              </div>
              {data.profit.estimated && (
                <p className="mt-3 rounded-lg bg-[var(--warn-soft)] px-3 py-2 text-[13px] leading-6 text-[#6b4a00]">
                  {tr(
                    "بعت أصنافاً لم تسجّل سعر شرائها، فالربح تقديري. سجّلها مرة في «شراء» ليصبح دقيقاً.",
                    "You sold items with no purchase price recorded, so this profit is an estimate. Record them once under “Buy” to make it exact.",
                  )}
                </p>
              )}
            </>
          ) : (
            <div className="flex items-end justify-between pt-1">
              <span className="text-base font-bold">{tr("بعت اليوم", "Sold today")}<span className="ms-2 text-xs font-normal text-[var(--muted)]">{salesCountText(data.salesCount)}</span></span>
              <Money ctx={ctx} value={data.salesToday} className="text-[34px] font-bold leading-none text-[var(--mint)]" />
            </div>
          )}
        </div>
      </section>

      {data && (
        <div className="mt-6 space-y-3">
          {quick && (
            <div className="grid grid-cols-2 gap-3">
              <button onClick={() => quick("expense")} className="btn btn-soft !min-h-12">{tr("سجّل مصروفاً", "Add expense")}</button>
              <button onClick={() => quick("debts")} className="btn btn-soft !min-h-12">{tr("قبض دَين", "Collect debt")}</button>
            </div>
          )}
          <div className="tile flex items-center gap-3 px-4 py-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-[var(--night)] text-white"><Wallet className="h-5 w-5" /></span>
            <span className="flex-1 text-[15px]">{tr("في الصندوق الآن", "Cash in drawer")}</span>
            <Money ctx={ctx} value={data.cash} className="text-xl font-bold" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <button onClick={() => go("debts")} className="tile px-4 py-3 text-start">
              <div className="text-[13px] text-[var(--muted)]">{tr("الديون", "Debts")}</div>
              <Money ctx={ctx} value={data.owedToMe} className="mt-1 block text-lg font-bold text-[#8a5a00]" />
            </button>
            <button onClick={() => go("debts")} className="tile px-4 py-3 text-start">
              <div className="text-[13px] text-[var(--muted)]">{tr("دين خاص بي", "My debts")}</div>
              <Money ctx={ctx} value={data.iOwe} className="mt-1 block text-lg font-bold text-[var(--pome)]" />
            </button>
          </div>

          <section className="tile px-4 py-3">
            <h3 className="mb-1 text-[15px] font-bold">{tr("آخر العمليات", "Recent activity")}</h3>
            {recent.length ? (
              <ul className="divide-y divide-[var(--line)]">
                {recent.map((r) => (
                  <li key={r.id}>
                    <button onClick={() => openReceipt(r.id)} className="flex w-full items-center gap-3 py-2.5 text-start">
                      <span className={`grid h-9 w-9 place-items-center rounded-lg ${r.kind === "sales" ? "bg-[var(--mint-soft)] text-[var(--mint)]" : "bg-[#e6ebf5] text-[var(--night)]"}`}>
                        {r.kind === "sales" ? <ShoppingCart className="h-4 w-4" /> : <Package className="h-4 w-4" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-semibold">{r.party ?? (r.kind === "sales" ? tr("بيع نقدي", "Cash sale") : tr("شراء", "Purchase"))}</span>
                        <span className="text-xs text-[var(--muted)]"><span className="num">{clock(new Date(r.createdAt))}</span> {r.number}</span>
                      </span>
                      <span className="text-end">
                        <Money ctx={ctx} value={r.total} className="block font-semibold" />
                        {r.paid < r.total && <span className="text-xs font-semibold text-[#8a5a00]">{tr("دَين", "On credit")}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="py-3 text-sm text-[var(--muted)]">{tr("لا عمليات بعد. اضغط زر البيع الذهبي لتسجيل أول بيعة.", "Nothing yet. Tap the gold Sell button to record your first sale.")}</p>}
          </section>

          {data.lowStock.length > 0 && (
            <section className="tile px-4 py-3">
              <h3 className="mb-2 text-[15px] font-bold">{tr("ينفد قريباً", "Running low")}</h3>
              <div className="flex flex-wrap gap-2">
                {data.lowStock.map((p) => (
                  <span key={p.name} className="chip bg-[var(--pome-soft)] px-3 py-1.5 text-sm text-[#8f2a2a]">{p.name} <span className="num font-bold">{qtyText(p.qtyMilli)}</span></span>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

/* ================= بيع / شراء ================= */
type DraftLine = {
  key: number; productId: string | null; name: string; qty: string; price: string; barcode?: string; cur?: FxCur;
  /** Pieces per carton of the item (purchases), and whether this line is bought by the carton. */
  pack?: number | null; byPack?: boolean;
  /** Quantity and price last typed in the other mode, restored exactly when switching back. */
  alt?: { qty: string; price: string; cur?: FxCur };
};

export function TradeScreen({ ctx, notify, kind, onDone, openReceipt, autoScan, onAutoScanned, initialCode, onInitialCode }: Base & {
  kind: "sales" | "purchase"; onDone: () => void; openReceipt: (id: string, fresh?: boolean) => void;
  /** Open the camera scanner once, as soon as the screen mounts. */
  autoScan?: boolean;
  /** Called when the requested automatic scan has started (the request is consumed). */
  onAutoScanned?: () => void;
  /** A barcode already read elsewhere (scan & sell) that is not a saved item yet. */
  initialCode?: string | null;
  onInitialCode?: () => void;
}) {
  const tr = useTr();
  const dual = useDual(ctx);
  const sales = kind === "sales";
  const [products, setProducts] = useState<ShopProduct[]>([]);
  const [people, setPeople] = useState<ShopContact[]>([]);
  const [query, setQuery] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [credit, setCredit] = useState(false);
  // Purchase only: paid with the owner's own money; the cash box is not touched (0083).
  const [ownMoney, setOwnMoney] = useState(false);
  const [personId, setPersonId] = useState("");
  const [newPerson, setNewPerson] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [pay, setPay] = useState<PayText>(EMPTY_PAY);
  const [busy, setBusy] = useState(false);
  // The invoice sheet opens with the first item; one press of «بيع» records it once (inFlight).
  const [sheetOpen, setSheetOpen] = useState(true);
  const inFlight = useRef(false);
  const [manualCode, setManualCode] = useState<string | null>(null);
  const seq = useRef(1);
  const [loaded, setLoaded] = useState(false);
  const autoScanned = useRef(false);
  const soft = useSoftConfirm();

  const load = useCallback(async () => {
    // The saved copy shows at once (weak connection); the fresh list replaces it when it arrives.
    const who = sales ? "customer" : "supplier";
    const saved = offlineProducts(ctx);
    if (saved.length) {
      setProducts((cur) => (cur.length ? cur : saved));
      setPeople((cur) => (cur.length ? cur : offlineContacts(ctx, who)));
      setLoaded(true);
    }
    try {
      // Without a connection both lists come from the last saved copy plus what is queued here.
      const [p, c] = await Promise.all([listProducts(supabase, ctx), listContacts(supabase, ctx, who)]);
      setProducts(p); setPeople(c);
      // Lines added from the saved copy follow the current price, unless the seller typed one.
      if (saved.length) setLines((ls) => ls.map((l) => {
        const was = l.productId ? saved.find((x) => x.id === l.productId) : undefined;
        const now = l.productId ? p.find((x) => x.id === l.productId) : undefined;
        if (!was || !now || (l.cur ?? "shop") !== "shop" || l.byPack || l.price !== priceTextRef.current(was)) return l;
        return { ...l, price: priceTextRef.current(now) };
      }));
      if (isOffline()) notify("ok", tr("لا يوجد اتصال: تعمل الآن من آخر نسخة محفوظة، والعمليات تُرسل عند عودة الإنترنت.", "Offline: working from the last saved copy; operations are sent when the internet is back."));
    } catch (e) {
      // Never opened online on this device: a new sale or purchase still works with new names.
      if (isOffline()) notify("ok", tr("لا يوجد اتصال: اكتب الأصناف بأسمائها، وتُحفظ وتُرسل عند عودة الإنترنت.", "Offline: type the items by name; they are saved and sent when the internet is back."));
      else notify("err", errText(e, tr));
    }
    setLoaded(true);
  }, [ctx, notify, sales, tr]);
  useEffect(() => { void load(); }, [load]);

  const q = query.trim().toLowerCase();
  const [cat, setCat] = useState("");
  const cats = useMemo(() => categoriesOf(products), [products]);
  const shown = useMemo(
    () => products.filter((p) => matchCategory(p.category, cat) && (!q || p.name.toLowerCase().includes(q) || p.sku === query.trim())).slice(0, 90),
    [products, q, query, cat],
  );
  const exact = products.some((p) => p.name.trim().toLowerCase() === q);
  const priceOf = (p: ShopProduct) => BigInt(sales ? p.price_minor : p.cost_minor);
  // A purchase of an item with a carton size starts by the carton, at the carton price.
  const buysByPack = (p: ShopProduct) => !sales && p.unit !== "carton" && isPack(p.pack_size);
  const priceText = (p: ShopProduct) => {
    const v = buysByPack(p) ? priceOf(p) * BigInt(p.pack_size!) : priceOf(p);
    return v > 0n ? fmt(ctx, v).replace(/,/g, "") : "";
  };
  const priceTextRef = useRef(priceText);
  useEffect(() => { priceTextRef.current = priceText; });
  const inCart = (id: string) => lines.find((l) => l.productId === id);

  const add = (p: ShopProduct | null) => {
    const name = p ? p.name : query.trim();
    if (!name) return;
    const existing = p ? inCart(p.id) : undefined;
    if (existing) setLines((ls) => ls.map((l) => (l.key === existing.key ? { ...l, qty: qtyText(parseMinor(l.qty || "0", 3) + 1000n) } : l)));
    else setLines((ls) => [...ls, {
      key: seq.current++, productId: p?.id ?? null, name, qty: "1", price: p ? priceText(p) : "",
      pack: p && buysByPack(p) ? p.pack_size : null, byPack: !!p && buysByPack(p),
    }]);
    setQuery("");
  };
  // Manual entry without camera: the typed name becomes a new item, or an empty line is added
  // to fill in (name, quantity, price).
  const exactMatch = (typed: string) => {
    const t = typed.trim().toLowerCase();
    return t ? products.find((p) => p.name.trim().toLowerCase() === t || p.sku === typed.trim()) : undefined;
  };
  // A typed run of digits is a barcode: it goes through the barcode path, so it is saved as the
  // item's code (and the next scan finds it), never as the item's name.
  const isCode = (typed: string) => /^\d{6,}$/.test(typed.trim());
  const addManual = () => {
    const typed = query.trim();
    if (typed) {
      const match = exactMatch(typed);
      if (match) add(match);
      else if (isCode(typed)) { setQuery(""); onCode(typed); }
      else add(null);
      return;
    }
    setLines((ls) => [...ls, { key: seq.current++, productId: null, name: "", qty: "1", price: "" }]);
  };
  // Enter (or «Done» on a phone keyboard) adds only an exact item. In sales a partial search must
  // not become a new item; in purchases a typed new name is the point.
  const addOnEnter = () => {
    const typed = query.trim();
    if (!typed) return;
    const match = exactMatch(typed);
    if (match) add(match);
    else if (isCode(typed)) { setQuery(""); onCode(typed); }
    else if (!sales) add(null);
  };
  const quietNext = useRef(false);
  const onCode = (code: string) => {
    // A code handed over from scan & sell was already explained in its sheet: no pop-up again.
    const quiet = quietNext.current; quietNext.current = false;
    const found = products.find((p) => p.sku === code);
    if (found) { add(found); notify("ok", tr(`أُضيف ${found.name}`, `Added ${found.name}`)); return; }
    if (lines.some((l) => l.barcode === code)) return;
    setLines((ls) => [...ls, { key: seq.current++, productId: null, name: "", qty: "1", price: "", barcode: code }]);
    if (!quiet) notify("ok", tr("صنف جديد. اكتب اسمه وسعره مرة واحدة، وفي المرة القادمة يُعرف وحده.", "New item. Enter its name and price once; next time it will be recognised automatically."));
  };
  // The native scanner resolves later: use the latest onCode so the item list loaded meanwhile is seen.
  const onCodeRef = useRef(onCode);
  useEffect(() => { onCodeRef.current = onCode; });
  // A code read before the items finish loading waits for them, so it is never taken for a new item.
  const loadedRef = useRef(false);
  const pendingCode = useRef<string | null>(null);
  useEffect(() => {
    loadedRef.current = loaded;
    if (loaded && pendingCode.current) { const c = pendingCode.current; pendingCode.current = null; onCodeRef.current(c); }
  }, [loaded]);
  const { scan, camera } = useBarcodeScan((m) => { notify("err", m); setManualCode(""); });
  // Recognising an item by photo (sales only): suggests items, the seller taps one to add it.
  const [photoHint, setPhotoHint] = useState(false);
  const imageMatch = useImageMatch({
    ctx, notify, products, priceOf,
    onPick: (p) => { add(p); setPhotoHint(false); notify("ok", tr(`أُضيف ${p.name}`, `Added ${p.name}`)); },
  });
  async function startScan() {
    const code = await scan();
    // Closed without a code: the item may have no barcode, so offer the photo instead.
    if (!code) { if (sales) setPhotoHint(true); return; }
    setPhotoHint(false);
    if (loadedRef.current) onCodeRef.current(code); else pendingCode.current = code;
  }
  useEffect(() => {
    if (!initialCode) return;
    onInitialCode?.();
    quietNext.current = true;
    if (loadedRef.current) onCodeRef.current(initialCode); else pendingCode.current = initialCode;
  }, [initialCode, onInitialCode]);
  const startScanRef = useRef(startScan);
  useEffect(() => { startScanRef.current = startScan; });
  useEffect(() => {
    // Open the camera at once; the items load behind it.
    if (!autoScan) { autoScanned.current = false; return; } // the next request may scan again
    if (autoScanned.current) return;
    autoScanned.current = true;
    onAutoScanned?.();
    void startScanRef.current();
  }, [autoScan, onAutoScanned]);
  const edit = (key: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  // Switching carton/piece: what was typed in the other mode comes back exactly. The first switch
  // converts the count; the price is converted only to a carton (× size, exact), never divided.
  const togglePack = (l: DraftLine, toPack: boolean) => {
    if (!l.pack || !!l.byPack === toPack) return;
    const saved = { qty: l.qty, price: l.price, cur: l.cur };
    if (l.alt) { edit(l.key, { byPack: toPack, qty: l.alt.qty, price: l.alt.price, cur: l.alt.cur, alt: saved }); return; }
    const p = toPack ? convertToCarton(l.qty, l.price, l.cur, l.pack) : convertToPieces(l.qty, l.pack);
    edit(l.key, { byPack: toPack, qty: p.qty, price: p.price, alt: saved });
  };
  const convertToPieces = (qty: string, pack: number) => {
    try { const q = parseMinor(qty || "0", 3); return { qty: q > 0n ? qtyText(q * BigInt(pack)) : "1", price: "" }; }
    catch { return { qty: "1", price: "" }; }
  };
  const convertToCarton = (qty: string, price: string, cur: FxCur | undefined, pack: number) => {
    const per = BigInt(pack) * 1000n;
    let q = "1", pr = "";
    try { const v = parseMinor(qty || "0", 3); if (v > 0n && v % per === 0n) q = qtyText(v / BigInt(pack)); } catch { /* default 1 */ }
    try {
      const d = cur === "other" ? dual.otherDecimals : ctx.decimals;
      const v = parseMinor(price || "0", d);
      if (v > 0n) pr = formatMinor(v * BigInt(pack), d).replace(/,/g, "");
    } catch { /* leave empty */ }
    return { qty: q, price: pr };
  };
  const packPiecesText = (l: DraftLine) => {
    try {
      const q = parseMinor(l.qty || "0", 3);
      return q > 0n && l.pack ? tr(`${qtyText(q * BigInt(l.pack))} قطعة`, `${qtyText(q * BigInt(l.pack))} pcs`) : "";
    } catch { return ""; }
  };
  const step = (key: number, d: bigint) => setLines((ls) => ls.map((l) => {
    if (l.key !== key) return l;
    let v = 0n;
    try { v = parseMinor(l.qty || "0", 3); } catch { v = 0n; }
    const n = v + d;
    return { ...l, qty: qtyText(n < 1000n ? 1000n : n) };
  }));

  let total = 0n;
  let cart: CartLine[] = [];
  let parseError = "";
  try {
    // Prices typed in the other currency are converted exactly into shop-currency minor units.
    cart = lines.map((l) => ({
      productId: l.productId, name: l.name, barcode: l.barcode ?? null, qtyMilli: parseMinor(l.qty || "0", 3),
      unitMinor: dual.toShopMinor(l.price || "0", l.cur ?? "shop"), pack: l.byPack && l.pack ? l.pack : null,
    }));
    // A name typed by hand that is already a saved item is that item: its stock moves and its
    // selling price is never touched by a purchase.
    // A scanned (barcode) line keeps its own path, so its code is saved and the next scan finds it.
    cart = cart.map((l) => {
      if (l.productId || l.barcode || !l.name.trim()) return l;
      const t = l.name.trim().toLowerCase();
      const saved = products.find((p) => p.name.trim().toLowerCase() === t);
      return saved ? { ...l, productId: saved.id, name: saved.name } : l;
    });
    total = cartTotal(cart);
  } catch (e) { parseError = errText(e, tr); }
  const count = lines.length;

  async function finish() {
    if (parseError) return notify("err", parseError);
    // A second tap before the first one is answered does nothing: one press, one sale.
    if (inFlight.current) return;
    inFlight.current = true;
    try { await finishOnce(); } finally { inFlight.current = false; }
  }
  async function finishOnce() {
    const own = !sales && ownMoney && !credit;
    const sig = opSig(kind, cart, pay, credit, own, personId, newPerson);
    setBusy(true);
    try {
      // Cash may come in either currency or both; the books get its exact shop-currency value.
      const received = payReceived(dual, pay);
      let paid = total;
      if (credit) {
        if (received > total) throw new Error(tr("المدفوع أكبر من مجموع الفاتورة", "The amount paid is more than the total"));
        paid = received;
      } else if (!own && received > 0n && !cashOutcome(total, received, payDust(dual)).covered) {
        throw new Error(tr("المقبوض أقل من المجموع: أكمل المبلغ أو اختر «دَين».", "Less than the total: complete it or choose «On credit»."));
      }
      const offlineOk = mayQueue(ctx.role, kind);
      let contactId: string | null = credit ? personId || null : null;
      const keepNewPerson = (id: string) => {
        const added: ShopContact = { id, name: newPerson.trim(), kind: sales ? "customer" : "supplier", phone: newPhone.trim() || null, currency: ctx.currency };
        setPersonId(id); setNewPerson(""); setNewPhone("");
        setPeople((ps) => (ps.some((p) => p.id === added.id) ? ps : [...ps, added]));
      };
      const queue = (ls: CartLine[], who: string | null) => {
        // A name typed for this sale is kept on the device too (once), then the sale uses it.
        if (credit && !who && newPerson.trim()) { who = queueOfflineContact(ctx, newPerson, sales ? "customer" : "supplier", newPhone); keepNewPerson(who); }
        queueOfflineTrade(ctx, kind, ls, paid, credit ? who : null, { force: soft.force(sig) });
        soft.clear();
        notify("ok", sales
          ? tr("حُفظ البيع على الجهاز وسيُرسل تلقائياً عند عودة الإنترنت.", "Sale saved on this device; it will be sent when the internet is back.")
          : tr("حُفظ الشراء على الجهاز وسيُرسل تلقائياً عند عودة الإنترنت.", "Purchase saved on this device; it will be sent when the internet is back."));
        setLines([]); setCredit(false); setPersonId(""); setNewPerson(""); setNewPhone(""); setPay(EMPTY_PAY);
        onDone();
      };
      if (own) {
        // One server operation (owner's money in, purchase paid); online only, never twice.
        if (isOffline()) throw new Error(tr("«من مالي» يحتاج الإنترنت. اتصل ثم اضغط مرة أخرى، أو اختر «من الصندوق».", "“My own money” needs the internet. Connect and tap again, or choose “From the box”."));
        const done = await recordTrade(supabase, ctx, kind, cart, total, null, "owner");
        notify("ok", done.replayed
          ? tr(`هذه العملية سُجّلت من المحاولة السابقة برقم ${done.number} ولم تتكرر.`, `Already recorded by the previous attempt as ${done.number}; not duplicated.`)
          : tr("تم الشراء من مالك الخاص، والصندوق كما هو", "Bought with your own money; the cash box is unchanged"));
        setLines([]); setOwnMoney(false); setPay(EMPTY_PAY);
        void load(); onDone(); openReceipt(done.invoiceId, true);
        setBusy(false);
        return;
      }
      if (offlineOk && isOffline()) { queue(cart, contactId); setBusy(false); return; }
      if (credit && !contactId && newPerson.trim()) {
        // Keep the new name, so a retry after a lost reply reuses it (same trade key, no duplicate).
        const got = await addContactAnyway(supabase, ctx, newPerson, sales ? "customer" : "supplier", newPhone);
        contactId = got.id;
        keepNewPerson(got.id);
        if (got.offline && offlineOk) { queue(cart, contactId); setBusy(false); return; }
      }
      let done: Awaited<ReturnType<typeof recordTrade>>;
      try { done = await recordTrade(supabase, ctx, kind, cart, paid, credit ? contactId : null); }
      catch (e) {
        // No connection: kept on the device. A lost reply hands over what it had already resolved,
        // so the queued copy takes over the same key and can never be recorded twice.
        if (offlineOk && canKeepOffline(e)) { const r = resolvedTrade(e, cart, contactId); queue(r.lines, r.contactId); setBusy(false); return; }
        throw e;
      }
      notify("ok", done.replayed
        ? tr(`هذه العملية سُجّلت من المحاولة السابقة برقم ${done.number} ولم تتكرر.`, `Already recorded by the previous attempt as ${done.number}; not duplicated.`)
        : sales ? tr("تم البيع", "Sale recorded") : tr("تم الشراء", "Purchase recorded"));
      setLines([]); setCredit(false); setPersonId(""); setNewPerson(""); setNewPhone(""); setPay(EMPTY_PAY);
      void load();
      onDone();
      openReceipt(done.invoiceId, true);
    } catch (e) { soft.note(e, sig); notify("err", errText(e, tr)); }
    setBusy(false);
  }

  return (
    <div className="pt-4">
      <div className="mb-2 flex justify-end empty:hidden"><FxBadge ctx={ctx} /></div>
      <div className="flex gap-2">
        <input className="field" value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addOnEnter(); } }} enterKeyHint={sales ? "search" : "done"}
          placeholder={sales ? tr("ابحث عن صنف أو اكتب اسماً جديداً", "Search items or type a new name") : tr("اسم الصنف الذي اشتريته", "Name of the item you bought")} />
        <button onClick={addManual} className="btn btn-primary shrink-0 !px-3" aria-label={tr("إضافة يدوية بدون كاميرا", "Add manually, without camera")}>
          <Plus className="h-5 w-5" /><span className="text-[14px] font-bold">{tr("يدوي", "Manual")}</span>
        </button>
        <button onClick={() => void startScan()} className="btn btn-night !px-3" aria-label={tr("مسح الباركود بالكاميرا", "Scan barcode with camera")}><Camera className="h-5 w-5" /></button>
        {sales && <button onClick={() => void imageMatch.start()} className="btn btn-soft !px-3" aria-label={tr("التعرّف على القطعة بالصورة", "Recognise item by photo")}><ScanSearch className="h-5 w-5" /></button>}
      </div>
      {sales && photoHint && (
        <button onClick={() => { setPhotoHint(false); void imageMatch.start(); }} className="tile mt-2 flex w-full min-w-0 items-center gap-2 p-3 text-start text-sm">
          <ScanSearch className="h-5 w-5 shrink-0 text-[var(--p-royal,#1D4ED8)]" />
          <span className="min-w-0 flex-1">{tr("لا يوجد باركود؟ تعرّف على القطعة بالصورة", "No barcode? Recognise the item by photo")}</span>
        </button>
      )}
      {imageMatch.view}
      {manualCode !== null && (
        <div className="mt-2 flex gap-2">
          <input className="field num" inputMode="numeric" autoFocus value={manualCode} onChange={(e) => setManualCode(e.target.value)} placeholder={tr("الكاميرا غير متاحة هنا: اكتب رقم الباركود", "Camera unavailable here: type the barcode number")} />
          <button onClick={() => { if (manualCode.trim()) onCode(manualCode.trim()); setManualCode(null); }} className="btn btn-primary">{tr("إضافة", "Add")}</button>
        </div>
      )}
      {camera}
      <div className="mt-3"><CategoryChips cats={cats} value={cat} onChange={setCat} withNone={products.some((p) => !p.category)} /></div>
      <div className="mt-3 grid grid-cols-3 gap-2.5">
        {q && !exact && (
          <button onClick={() => add(null)} className="tile flex min-h-[104px] flex-col items-center justify-center gap-1 border-dashed !border-[var(--primary)] p-2 text-center">
            <Plus className="h-6 w-6 text-[#8a5a00]" />
            <span className="line-clamp-2 text-[13px] font-semibold">{query.trim()}</span>
            <span className="text-[11px] text-[var(--muted)]">{tr("صنف جديد", "New item")}</span>
          </button>
        )}
        {shown.map((p) => {
          const c = inCart(p.id);
          return (
            <button key={p.id} onClick={() => add(p)} className={`tile relative flex min-h-[104px] flex-col items-center gap-1.5 p-2 pt-3 text-center ${c ? "!border-[var(--night)] ring-1 ring-[var(--night)]" : ""}`}>
              {c && <span className="num absolute -top-2 -end-2 grid h-6 min-w-6 place-items-center rounded-full bg-[var(--primary)] px-1.5 text-xs font-bold text-[var(--on-primary)]">{c.qty}</span>}
              <Initial name={p.name} size={36} />
              <span className="line-clamp-2 text-[13px] font-semibold leading-5">{p.name}</span>
              {priceOf(p) > 0n
                ? <DualPrice ctx={ctx} minor={priceOf(p)} code={false} className="mt-auto text-xs text-[var(--muted)]" subClassName="!text-[10px] leading-4" />
                : <span className="mt-auto text-xs text-[var(--muted)]">{tr("بلا سعر", "No price")}</span>}
            </button>
          );
        })}
      </div>
      {!products.length && !q && (
        <p className="mt-6 text-center text-[15px] leading-7 text-[var(--muted)]">
          {sales
            ? tr("لا أصناف بعد. اكتب اسم أول صنف تبيعه، أو امسح الباركود.", "No items yet. Type the name of the first item you sell, or scan its barcode.")
            : tr("اكتب اسم الصنف الذي اشتريته، أو امسح الباركود.", "Type the name of the item you bought, or scan its barcode.")}
        </p>
      )}

      {/* The invoice rises from the bottom of the screen as soon as the first item is added. Its
          own «بيع» button records it once; the header folds it away to see the items again. */}
      {count > 0 && (
        <div className="fixed inset-x-0 bottom-[84px] z-30 px-2">
          <section className="mx-auto flex max-h-[64dvh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-[var(--line)] bg-[var(--p-surface,#fff)] shadow-2xl"
            aria-label={sales ? tr("فاتورة البيع", "Sale invoice") : tr("فاتورة الشراء", "Purchase invoice")}>
            <div className="flex items-center gap-2 px-3 pt-2">
              <button type="button" onClick={() => setSheetOpen((v) => !v)} aria-expanded={sheetOpen}
                className="flex min-w-0 flex-1 items-center gap-2 py-1 text-start" aria-label={sheetOpen ? tr("طيّ الفاتورة", "Fold the invoice") : tr("فتح الفاتورة", "Open the invoice")}>
                <span className="num grid h-7 min-w-7 shrink-0 place-items-center rounded-lg bg-[var(--p-surface-2,#F2F4F8)] px-1.5 text-sm font-bold">{count}</span>
                <span className="min-w-0 flex-1 truncate text-[16px] font-bold">{sales ? tr("فاتورة البيع", "Sale invoice") : tr("فاتورة الشراء", "Purchase invoice")}</span>
                {sheetOpen ? <ChevronDown className="h-5 w-5 shrink-0 text-[var(--muted)]" /> : <ChevronUp className="h-5 w-5 shrink-0 text-[var(--muted)]" />}
              </button>
              <button type="button" className="shrink-0 px-1 text-[13px] font-semibold text-[var(--muted)]" onClick={() => { setLines([]); setCredit(false); setPay(EMPTY_PAY); }}>{tr("تفريغ", "Clear")}</button>
            </div>
            {sheetOpen && (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-2 pt-1">
          <div className="space-y-2">
            {lines.map((l) => (
              <div key={l.key} className="tile p-3">
                <div className="flex items-center gap-2">
                  {l.productId ? <span className="flex-1 truncate font-semibold">{l.name}</span>
                    : <input className={`field flex-1 ${l.name ? "" : "!border-[var(--primary)]"}`} value={l.name} placeholder={l.barcode ? tr(`اسم الصنف (${l.barcode})`, `Item name (${l.barcode})`) : tr("اسم الصنف", "Item name")} onChange={(e) => edit(l.key, { name: e.target.value })} />}
                  <button onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="p-2 text-[var(--muted)]" aria-label={tr(`حذف ${l.name || "الصنف"}`, `Remove ${l.name || "item"}`)}><Trash2 className="h-4 w-4" /></button>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <div className="flex items-center rounded-xl border border-[var(--line)] bg-white">
                    <button onClick={() => step(l.key, -1000n)} className="grid h-11 w-10 place-items-center" aria-label={tr("إنقاص", "Decrease")}><Minus className="h-4 w-4" /></button>
                    <input className="num h-11 w-14 bg-transparent text-center text-base outline-none" inputMode="decimal" value={l.qty} onChange={(e) => edit(l.key, { qty: e.target.value })} aria-label={tr("العدد", "Quantity")} />
                    <button onClick={() => step(l.key, 1000n)} className="grid h-11 w-10 place-items-center" aria-label={tr("زيادة", "Increase")}><Plus className="h-4 w-4" /></button>
                  </div>
                  <span className="text-[var(--muted)]">×</span>
                  <input className={`field num min-w-0 flex-1 !min-h-12 !text-lg font-bold ${l.price ? "" : "!border-[var(--primary)]"}`} inputMode="decimal" value={l.price} placeholder={sales ? tr("سعر البيع", "Selling price") : tr("سعر الشراء", "Cost price")} onChange={(e) => edit(l.key, { price: e.target.value })}
                    aria-label={`${tr("السعر", "Price")} (${l.cur === "other" && dual.other ? dual.other : ctx.currency})`} />
                </div>
                {/* Its own row: the larger currency switch would squeeze the price on a 360px phone. */}
                {dual.other && (
                  <div className="mt-2 flex items-center gap-2">
                    <FxCurToggle large ctx={ctx} dual={dual} cur={l.cur ?? "shop"} onCur={(c) => edit(l.key, { cur: c, price: dual.convertText(l.price, l.cur ?? "shop", c) })} />
                    <FxHint ctx={ctx} dual={dual} text={l.price} cur={l.cur ?? "shop"} className="!mt-0 min-w-0 flex-1 text-end" />
                  </div>
                )}
                {!sales && l.pack && (
                  <div className="mt-2 flex items-center gap-2">
                    <div className="seg flex-1" role="group" aria-label={tr("الشراء بـ", "Buy by")}>
                      <button aria-pressed={!!l.byPack} onClick={() => togglePack(l, true)}>{tr(`كرتونة (${l.pack})`, `Carton (${l.pack})`)}</button>
                      <button aria-pressed={!l.byPack} onClick={() => togglePack(l, false)}>{tr("قطعة", "Piece")}</button>
                    </div>
                    {l.byPack && <span className="num shrink-0 text-xs text-[var(--muted)]">{packPiecesText(l)}</span>}
                  </div>
                )}
              </div>
            ))}
          </div>

          <div className="my-4 flex items-baseline justify-between px-1">
            <span className="font-semibold">{tr("المجموع", "Total")}</span>
            <DualPrice ctx={ctx} minor={total} className="text-end text-3xl font-bold" subClassName="!text-sm" />
          </div>

          <div className="seg">
            <button aria-pressed={!credit && !(ownMoney && !sales)} onClick={() => { if (credit) setPay(EMPTY_PAY); setCredit(false); setOwnMoney(false); }}>{sales ? tr("قبضت المبلغ كاملاً", "Paid in full") : tr("من الصندوق", "From the box")}</button>
            {!sales && <button aria-pressed={ownMoney && !credit} onClick={() => { setPay(EMPTY_PAY); setCredit(false); setOwnMoney(true); }}>{tr("من مالي", "My own money")}</button>}
            <button aria-pressed={credit} onClick={() => { if (!credit) setPay(EMPTY_PAY); setCredit(true); setOwnMoney(false); }}>{sales ? tr("دَين", "On credit") : tr("دَين للمورد", "Supplier credit")}</button>
          </div>
          {credit && (
            <div className="mt-3 space-y-2">
              <select className="field" value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label={sales ? tr("الزبون", "Customer") : tr("المورد", "Supplier")}>
                <option value="">{sales ? tr("اختر الزبون، أو أضف اسماً جديداً تحت", "Choose a customer, or add a new name below") : tr("اختر المورد، أو أضف اسماً جديداً تحت", "Choose a supplier, or add a new name below")}</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              {!personId && (
                <div className="grid grid-cols-2 gap-2">
                  <input className="field" value={newPerson} onChange={(e) => setNewPerson(e.target.value)} placeholder={sales ? tr("اسم زبون جديد", "New customer name") : tr("اسم مورد جديد", "New supplier name")} />
                  <input className="field num" inputMode="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder={tr("الهاتف (للتذكير)", "Phone (for reminders)")} />
                </div>
              )}
              <TwoCurrencyPay ctx={ctx} dual={dual} total={total} value={pay} onChange={setPay} mode="credit" sales={sales} />
            </div>
          )}
          {!sales && ownMoney && !credit && (
            <p className="tile mt-3 px-3 py-2 text-xs leading-5 text-[var(--muted)]">
              {tr("تدخل البضاعة المحل بقيمتها، ويُسجَّل المبلغ من مالك الخاص؛ لا يُخصم من الصندوق.", "The goods enter the shop at their value and the amount is recorded as your own money; nothing comes out of the cash box.")}
            </p>
          )}
          {!credit && !(ownMoney && !sales) && <div className="mt-3 empty:hidden"><TwoCurrencyPay ctx={ctx} dual={dual} total={total} value={pay} onChange={setPay} mode="full" sales={sales} /></div>}
              </div>
            )}
            <div className="border-t border-[var(--line)] p-2.5">
              <button type="button" onClick={() => void finish()} disabled={busy || total <= 0n} aria-label={sales ? tr("بيع", "Sell") : tr("شراء", "Buy")}
                className="flex w-full items-center gap-3 rounded-2xl bg-[var(--p-green,#18B879)] px-4 py-3 text-white shadow-md disabled:opacity-60">
                <span className="text-[19px] font-extrabold">{busy ? tr("جارِ الحفظ…", "Saving…") : sales ? tr("بيع", "Sell") : tr("شراء", "Buy")}</span>
                <FxMoney ctx={ctx} minor={total} className="ms-auto text-end text-lg font-bold" subClassName="!text-[12px] !text-white/85" />
              </button>
            </div>
          </section>
        </div>
      )}
      {count > 0 && <div className={sheetOpen ? "h-[62dvh]" : "h-36"} aria-hidden />}
    </div>
  );
}

/* ================= مصروف ================= */
// `label` is the Arabic category saved as the expense memo (stored data, keep as is); `en` is display only.
const EXPENSES: Array<{ label: string; en: string; icon: typeof Home }> = [
  { label: "إيجار", en: "Rent", icon: Home }, { label: "كهرباء وماء", en: "Utilities", icon: Zap }, { label: "رواتب", en: "Salaries", icon: Users },
  { label: "نقل", en: "Transport", icon: Truck }, { label: "صيانة", en: "Maintenance", icon: Wrench }, { label: "أخرى", en: "Other", icon: MoreHorizontal },
];

export function ExpenseScreen({ ctx, notify, onDone }: Base & { onDone: () => void }) {
  const tr = useTr();
  const soft = useSoftConfirm();
  const dual = useDual(ctx);
  const [what, setWhat] = useState(EXPENSES[0].label);
  const [amount, setAmount] = useState("");
  const [cur, setCur] = useState<FxCur>("shop");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  async function finish() {
    const sig = opSig("exp", amount, cur, what, note);
    setBusy(true);
    try {
      const v = dual.toShopMinor(amount || "0", cur);
      const whatEn = EXPENSES.find((x) => x.label === what)?.en ?? what;
      const offlineOk = mayQueue(ctx.role, "expense");
      const queue = () => {
        queueOfflineExpense(ctx, v, what, note, { force: soft.force(sig) });
        soft.clear();
        notify("ok", tr(`حُفظ المصروف على الجهاز (${what} ${dualText(ctx, dual, v)}) وسيُرسل عند عودة الإنترنت.`, `Expense saved on this device (${whatEn} ${dualText(ctx, dual, v)}); it will be sent when the internet is back.`));
        setAmount(""); setNote("");
        onDone();
      };
      if (offlineOk && v > 0n && typeof navigator !== "undefined" && navigator.onLine === false) { queue(); setBusy(false); return; }
      let exp: Awaited<ReturnType<typeof recordExpense>>;
      try { exp = await recordExpense(supabase, ctx, v, what, note); }
      catch (e) {
        if (offlineOk && e instanceof Error && e.message.includes(LOST_CONNECTION)) { queue(); setBusy(false); return; }
        throw e;
      }
      if (exp.replayed) notify("ok", tr("هذا المصروف سُجّل من المحاولة السابقة ولم يتكرر.", "This expense was recorded by the previous attempt; not duplicated."));
      else notify("ok", tr(`تم تسجيل المصروف: ${what} ${dualText(ctx, dual, v)}`, `Expense recorded: ${whatEn} ${dualText(ctx, dual, v)}`));
      setAmount(""); setNote("");
      onDone();
    } catch (e) { soft.note(e, sig); notify("err", errText(e, tr)); }
    setBusy(false);
  }
  return (
    <div className="space-y-4 pt-4">
      <div className="grid grid-cols-3 gap-2.5">
        {EXPENSES.map(({ label, en, icon: Icon }) => (
          <button key={label} onClick={() => setWhat(label)} aria-pressed={what === label}
            className={`tile flex flex-col items-center gap-1.5 py-3 text-[13px] font-semibold ${what === label ? "is-on" : ""}`}>
            <Icon className="h-5 w-5" />{tr(label, en)}
          </button>
        ))}
      </div>
      <div className="tile p-4">
        <div className="mb-1 flex items-center justify-between gap-2">
          <label className="block text-sm text-[var(--muted)]" htmlFor="exp-amount">{tr("المبلغ", "Amount")} ({cur === "other" && dual.other ? dual.other : ctx.currency})</label>
          <FxCurToggle ctx={ctx} dual={dual} cur={cur} onCur={(c) => { setAmount(dual.convertText(amount, cur, c)); setCur(c); }} />
        </div>
        <input id="exp-amount" className="field num !min-h-14 !text-2xl font-bold" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
        <FxHint ctx={ctx} dual={dual} text={amount} cur={cur} />
        <input className="field mt-2" value={note} onChange={(e) => setNote(e.target.value)} placeholder={tr("ملاحظة (اختياري)", "Note (optional)")} />
        <button onClick={() => void finish()} disabled={busy || !amount.trim()} className="btn btn-primary mt-3 w-full !min-h-12 text-base">{busy ? tr("جارِ الحفظ…", "Saving…") : tr("تسجيل المصروف", "Record expense")}</button>
      </div>
    </div>
  );
}

/* ================= الديون ================= */
export function DebtsScreen({ ctx, notify, onDone, onStatement }: Base & {
  onDone: () => void;
  /** When given, the expanded row offers the contact's statement and invoices. */
  onStatement?: (b: Balance) => void;
}) {
  const tr = useTr();
  const dual = useDual(ctx);
  const soft = useSoftConfirm();
  const [side, setSide] = useState<"receivable" | "payable">("receivable");
  const [rows, setRows] = useState<Balance[]>([]);
  const [linked, setLinked] = useState<Map<string, LinkedDebt>>(new Map());
  const [open, setOpen] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [amountCur, setAmountCur] = useState<FxCur>("shop");
  const [busy, setBusy] = useState(false);
  // Debts open at once from the last saved copy (corrected by what is still queued on this
  // device), then the fresh list replaces it; without a connection the copy stays in use.
  // Dollar-linked customers known from the last copy: offline, they are never paid by the book value.
  const linkedIdsKey = cacheKey("linked", ctx.orgId, ctx.currency);
  const [savedLinked, setSavedLinked] = useState<Set<string>>(new Set());
  // Offline payments are allowed only once the dollar-linked list is known (fetched or saved).
  const [linkedKnown, setLinkedKnown] = useState(false);
  const load = useCallback(async () => {
    const copy = loadBalancesCopy(ctx);
    setSavedLinked(new Set(loadCache<string>(linkedIdsKey)));
    let saved = false;
    try { saved = typeof localStorage !== "undefined" && localStorage.getItem(linkedIdsKey) !== null; } catch { /* no storage */ }
    setLinkedKnown(saved);
    if (copy?.length) setRows((cur) => (cur.length ? cur : applyQueued(copy, queuedNow(ctx))));
    const offlineCopy = () => {
      // A saved empty list is a real answer (no debts); only "never saved" needs a connection.
      if (copy) { setRows(applyQueued(copy, queuedNow(ctx))); return; }
      notify("ok", tr("لا يوجد اتصال، ولم تُحفظ الديون على هذا الجهاز بعد. افتح هذه الشاشة مرة مع الإنترنت.", "Offline, and debts were never saved on this device. Open this screen once while online."));
    };
    // Known to be offline: the saved copy at once, without waiting for requests that cannot succeed.
    if (typeof navigator !== "undefined" && navigator.onLine === false) { offlineCopy(); return; }
    try {
      // Send what is queued first, so an operation the server already has is not counted twice.
      await syncOutbox(supabase, ctx).catch(() => undefined);
      const [b, got] = await Promise.all([listBalancesOnline(supabase, ctx), listLinkedDebts(supabase, ctx).catch(() => null)]);
      const l = got ?? new Map<string, LinkedDebt>();
      // The offline copy is kept only when the dollar-linked list is known too.
      if (got) {
        saveBalancesCopy(ctx, b);
        saveCache(linkedIdsKey, [...got.keys()]);
        setSavedLinked(new Set(got.keys()));
        setLinkedKnown(true);
      }
      setRows(applyQueued(b, queuedNow(ctx))); setLinked(l);
    } catch (e) {
      if (isNetworkError(e instanceof Error ? e.message : String(e))) offlineCopy();
      else notify("err", errText(e, tr));
    }
  }, [ctx, notify, tr, linkedIdsKey]);
  useEffect(() => { void load(); }, [load]);

  // A dollar-linked customer owes today's value of the dollar balance, not the last booked lira amount.
  const dueOf = (b: Balance) => (b.side === "receivable" ? amountDueToday(b.amount, linked.get(b.contactId)) : b.amount);
  const shown = rows.filter((r) => r.side === side);
  const sum = shown.reduce((t, r) => t + dueOf(r), 0n);
  const dial = dialCodeFor(ctx.currency);

  async function settle(b: Balance) {
    const sig = opSig("pay", b.contactId, b.side, amount, amountCur);
    setBusy(true);
    try {
      const v = dual.toShopMinor(amount || "0", amountCur);
      const ld = b.side === "receivable" ? linked.get(b.contactId) : undefined;
      // A dollar-linked debt is revalued at the server's rate, so it is never queued offline.
      // A name added offline is never dollar-linked, so it can be paid offline at once.
      const offlineOk = mayQueue(ctx.role, "payment") && (isLocalId(b.contactId) || (linkedKnown && !ld && !savedLinked.has(b.contactId)));
      const queue = () => {
        queueOfflinePayment(ctx, b, v, { force: soft.force(sig) });
        soft.clear();
        notify("ok", tr("حُفظت الدفعة على الجهاز وستُرسل عند عودة الإنترنت.", "Payment saved on this device; it will be sent when the internet is back."));
        setOpen(null); setAmount("");
        void load();
        onDone();
      };
      if (offlineOk && typeof navigator !== "undefined" && navigator.onLine === false) { queue(); setBusy(false); return; }
      let paid: { replayed: boolean };
      try {
        paid = ld && ld.due !== null
          ? await receiveLinkedPayment(supabase, ctx, b.contactId, v, ld.due)
          : await settleBalance(supabase, ctx, b, v);
      } catch (e) {
        if (offlineOk && canKeepOffline(e)) { queue(); setBusy(false); return; }
        throw e;
      }
      if (paid.replayed) notify("ok", tr("هذه الدفعة سُجّلت من المحاولة السابقة ولم تتكرر.", "This payment was recorded by the previous attempt; not duplicated."));
      else notify("ok", b.side === "receivable" ? tr(`تم القبض من ${b.name}`, `Received from ${b.name}`) : tr(`تم الدفع إلى ${b.name}`, `Paid to ${b.name}`));
      setOpen(null); setAmount("");
      await load();
      onDone();
    } catch (e) { soft.note(e, sig); notify("err", errText(e, tr)); }
    setBusy(false);
  }
  function remind(b: Balance) {
    const text = debtReminderText({ name: b.name, shop: ctx.orgName, amount: dueOf(b), currency: ctx.currency, decimals: ctx.decimals });
    openExternal(whatsappLink(normalizePhone(b.phone, dial), text));
  }
  // The reminder as a picture: drawn off screen, turned into a PNG and shared (WhatsApp shows a photo).
  const [card, setCard] = useState<ReminderCardData | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  function remindImage(b: Balance) {
    const ld = linked.get(b.contactId);
    const d = new Date();
    setCard({
      shop: ctx.orgName, name: b.name, amount: dueOf(b), currency: ctx.currency, decimals: ctx.decimals,
      usdCents: ld ? ld.linked : null,
      equiv: (() => { const o = otherOf(ctx, dual, dueOf(b)); return o ? `${formatMinor(o.minor, o.decimals)} ${o.currency}` : null; })(),
      date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
    });
  }
  useEffect(() => {
    if (!card || !cardRef.current) return;
    let live = true;
    shareNodeAsImage(cardRef.current, `${tr("تذكير", "reminder")}-${card.name}.png`, tr(`تذكير ${card.name}`, `Reminder ${card.name}`))
      .catch((e) => notify("err", tr("تعذر تجهيز الصورة: ", "Could not prepare the picture: ") + (e instanceof Error ? e.message : String(e))))
      .finally(() => { if (live) setCard(null); });
    return () => { live = false; };
  }, [card, notify, tr]);

  return (
    <div className="space-y-3 pt-4">
      {card && <div aria-hidden style={{ position: "fixed", top: 0, left: -10000, pointerEvents: "none" }}><ReminderCard ref={cardRef} d={card} /></div>}
      <div className="seg">
        <button aria-pressed={side === "receivable"} onClick={() => { setSide("receivable"); setOpen(null); }}>{tr("الديون", "Debts")}</button>
        <button aria-pressed={side === "payable"} onClick={() => { setSide("payable"); setOpen(null); }}>{tr("دين خاص بي", "My debts")}</button>
      </div>
      <div className="flex items-baseline justify-between px-1">
        <span className="text-sm text-[var(--muted)]">{side === "receivable"
          ? tr(`${shown.length} زبون`, `${shown.length} ${shown.length === 1 ? "customer" : "customers"}`)
          : tr(`${shown.length} مورد`, `${shown.length} ${shown.length === 1 ? "supplier" : "suppliers"}`)}</span>
        <DualPrice ctx={ctx} minor={sum} className={`text-end text-2xl font-bold ${side === "receivable" ? "text-[#8a5a00]" : "text-[var(--pome)]"}`} subClassName="!text-sm" />
      </div>
      {shown.length ? shown.map((b) => {
        const isOpen = open === b.contactId;
        return (
          <div key={`${b.side}-${b.contactId}`} className="tile">
            <button className="flex w-full items-center gap-3 p-3 text-start" aria-expanded={isOpen}
              onClick={() => { setOpen(isOpen ? null : b.contactId); setAmountCur("shop"); setAmount(fmt(ctx, dueOf(b)).replace(/,/g, "")); }}>
              <Initial name={b.name} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{b.name}</span>
                {b.phone && <span className="num text-xs text-[var(--muted)]">{b.phone}</span>}
              </span>
              <span className="text-end">
                <DualPrice ctx={ctx} minor={dueOf(b)} className="text-end font-bold" />
                {b.side === "receivable" && linked.get(b.contactId) && (
                  <span className="mt-0.5 block text-[11px] font-semibold text-[var(--p-green,#18B879)]">
                    {tr("مربوط بالدولار", "Dollar-linked")} · $<span className="num" dir="ltr">{formatMinor(linked.get(b.contactId)!.linked, 2)}</span>
                  </span>
                )}
              </span>
            </button>
            {isOpen && (
              <div className="space-y-2 border-t border-[var(--line)] p-3">
                <div className="flex gap-2">
                  <input className="field num min-w-0 flex-1" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label={`${tr("المبلغ", "Amount")} (${amountCur === "other" && dual.other ? dual.other : ctx.currency})`} />
                  <FxCurToggle ctx={ctx} dual={dual} cur={amountCur} onCur={(c) => { setAmount(dual.convertText(amount, amountCur, c)); setAmountCur(c); }} className="self-center" />
                  <button onClick={() => void settle(b)} disabled={busy} className={`btn ${b.side === "receivable" ? "btn-mint" : "btn-pome"}`}>
                    {busy ? "…" : b.side === "receivable" ? tr("قبضت", "Received") : tr("دفعت", "Paid")}
                  </button>
                </div>
                <FxHint ctx={ctx} dual={dual} text={amount} cur={amountCur} className="!mt-0 px-1" />
                {b.side === "receivable" && linked.get(b.contactId) && (() => {
                  const ld = linked.get(b.contactId)!;
                  const delta = ld.due !== null ? ld.due - ld.book : 0n;
                  return (
                    <p className="rounded-lg bg-[var(--p-green-soft,#E3F7EF)] px-3 py-2 text-xs leading-5">
                      {tr(`الدين $${formatMinor(ld.linked, 2)} بسعر ${ld.rate ?? "—"}.`, `Debt $${formatMinor(ld.linked, 2)} at ${ld.rate ?? "—"}.`)}{" "}
                      {delta > 0n ? tr(`ارتفع بـ ${dualText(ctx, dual, delta)} منذ آخر تحديث بسبب الصرف.`, `Up ${dualText(ctx, dual, delta)} since the last update because of the rate.`)
                        : delta < 0n ? tr(`انخفض بـ ${dualText(ctx, dual, -delta)} منذ آخر تحديث بسبب الصرف.`, `Down ${dualText(ctx, dual, -delta)} since the last update because of the rate.`) : ""}
                    </p>
                  );
                })()}
                <div className="flex gap-2">
                  {b.side === "receivable" && (
                    <button onClick={() => remindImage(b)} disabled={!!card} className="btn btn-soft flex-1">
                      <svg viewBox="0 0 24 24" className="h-4 w-4 fill-[#1f9d6b]" aria-hidden><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .1-3.3-.8-2.8-1.1-4.5-4-4.6-4.2-.1-.2-1.1-1.5-1.1-2.8 0-1.3.7-2 1-2.3.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.4.6-.4.4c-.1.2-.3.3-.1.6.2.3.8 1.4 1.8 2.2 1.2 1 2.2 1.4 2.5 1.5.3.2.5.1.7-.1l.9-1.1c.2-.3.4-.2.7-.1l2 .9c.3.1.5.2.5.3.1.2.1.7-.1 1.2Z"/></svg>
                      {card ? "…" : tr("تذكير كصورة", "Reminder as picture")}
                    </button>
                  )}
                  {b.side === "receivable" && (
                    <button onClick={() => remind(b)} className="btn btn-soft" aria-label={tr(`تذكير نصي بواتساب لـ ${b.name}`, `WhatsApp text reminder to ${b.name}`)}>{tr("نص", "Text")}</button>
                  )}
                  {b.phone && <button onClick={() => openExternal(`tel:${b.phone}`)} className="btn btn-soft" aria-label={tr(`اتصال بـ ${b.name}`, `Call ${b.name}`)}><Phone className="h-4 w-4" /></button>}
                </div>
                {onStatement && (
                  <button onClick={() => onStatement(b)} className="btn btn-soft w-full">{tr("كشف الحساب والفواتير", "Statement and invoices")}</button>
                )}
              </div>
            )}
          </div>
        );
      }) : <p className="py-8 text-center text-[var(--muted)]">{side === "receivable" ? tr("لا أحد مدين لك الآن.", "No one owes you right now.") : tr("لست مديناً لأحد الآن.", "You don't owe anyone right now.")}</p>}
    </div>
  );
}

/* ================= الإيصال ================= */
export function ReceiptView({ ctx, receipt, fresh, onClose, notify, onReturn }: Base & { receipt: Receipt; fresh: boolean; onClose: () => void; onReturn?: () => void }) {
  const tr = useTr();
  const lang = useLang();
  const d = new Date(receipt.createdAt);
  const phone = normalizePhone(receipt.partyPhone, dialCodeFor(ctx.currency));
  const text = receiptText(receipt, ctx.orgName, ctx.decimals);
  const debt = receipt.total - receipt.paid;
  // The receipt «paper» sent as a picture: WhatsApp shows it as a photo, not plain text.
  const paperRef = useRef<HTMLDivElement>(null);
  const [imgBusy, setImgBusy] = useState(false);
  async function sendImage() {
    if (!paperRef.current) return;
    setImgBusy(true);
    try {
      await shareNodeAsImage(paperRef.current, `${tr("فاتورة", "invoice")}-${receipt.number}.png`, tr(`فاتورة ${receipt.number}`, `Invoice ${receipt.number}`));
    } catch (e) { notify("err", tr("تعذر تجهيز الصورة: ", "Could not prepare the picture: ") + (e instanceof Error ? e.message : String(e))); }
    setImgBusy(false);
  }
  return (
    <Sheet title={receipt.kind === "sales" ? tr("إيصال البيع", "Sale receipt") : tr("إيصال الشراء", "Purchase receipt")} onClose={onClose}>
      <div ref={paperRef} className={`paper print-area mx-1 mb-6 px-5 pb-6 pt-5 ${fresh ? "printing" : ""}`}>
        <div className="text-center">
          <div className="text-xl font-bold">{ctx.orgName}</div>
          <div className="mt-1 text-sm text-[var(--muted)]">{receipt.kind === "sales" ? tr("فاتورة بيع", "Sale") : tr("فاتورة شراء", "Purchase")} <span className="num">{receipt.number}</span></div>
          <div className="mt-1 text-sm">{dateText(d, lang)} <span className="num ms-1">{clock(d)}</span></div>
          {receipt.partyName && <div className="mt-1 text-sm">{receipt.kind === "sales" ? tr("الزبون", "Customer") : tr("المورد", "Supplier")}: <b>{receipt.partyName}</b></div>}
        </div>
        <div className="rule my-3" />
        <table className="w-full text-[14px]">
          <thead><tr className="text-xs text-[var(--muted)]"><th className="pb-1 text-start font-medium">{tr("الصنف", "Item")}</th><th className="pb-1 font-medium">{tr("العدد", "Qty")}</th><th className="pb-1 font-medium">{tr("السعر", "Price")}</th><th className="pb-1 text-end font-medium">{tr("المبلغ", "Amount")}</th></tr></thead>
          <tbody>
            {receipt.lines.map((l, i) => (
              <tr key={i} className="align-top">
                <td className="py-1 pe-2 font-semibold">{l.name}</td>
                <td className="num py-1 text-center">{qtyText(l.qtyMilli)}</td>
                <td className="py-1 text-center"><FxMoney ctx={ctx} minor={l.unitMinor} code={false} subClassName="!text-[10px]" /></td>
                <td className="py-1 text-end font-semibold"><FxMoney ctx={ctx} minor={lineTotal(l)} code={false} subClassName="!text-[10px]" /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="rule my-3" />
        <div className="flex items-baseline justify-between"><span className="font-bold">{tr("المجموع", "Total")}</span><Money ctx={ctx} value={receipt.total} className="text-2xl font-bold" /></div>
        {debt > 0n && (
          <>
            <div className="mt-1 flex justify-between text-sm"><span>{tr("المدفوع", "Paid")}</span><Money ctx={ctx} value={receipt.paid} /></div>
            <div className="mt-1 flex justify-between text-sm font-semibold text-[#8a5a00]"><span>{tr("الباقي دَين", "Balance on credit")}</span><Money ctx={ctx} value={debt} /></div>
          </>
        )}
        <p className="mt-4 text-center text-sm text-[var(--muted)]">{receipt.kind === "sales" ? tr("شكراً لزيارتكم", "Thank you for your visit") : tr("شكراً لتعاملكم", "Thank you for your business")}</p>
        <p className="mt-1 text-center text-[11px] text-[var(--muted)]">{tr("تم إنشاء الفاتورة ببرنامج سما المحاسبي", "Invoice made with Sama accounting app")}</p>
      </div>
      <button type="button" disabled={imgBusy} className="btn mb-2 w-full !min-h-14 !bg-[#25D366] text-base font-bold !text-white" onClick={() => void sendImage()}>
        <ImageIcon className="h-5 w-5" />{imgBusy ? tr("جارِ تجهيز الصورة…", "Preparing the picture…") : tr("إرسال الفاتورة كصورة (واتساب)", "Send as a picture (WhatsApp)")}
      </button>
      <div className="grid grid-cols-2 gap-2">
        <button className="btn btn-night" onClick={() => void shareText(tr("إيصال", "Receipt"), text).catch((e) => notify("err", errText(e, tr)))}><Share2 className="h-4 w-4" />{tr("مشاركة", "Share")}</button>
        {phone ? (
          <button className="btn btn-mint" onClick={() => openExternal(whatsappLink(phone, text))}>{receipt.kind === "sales" ? tr("واتساب للزبون", "WhatsApp customer") : tr("واتساب للمورد", "WhatsApp supplier")}</button>
        ) : !isNative() ? (
          <button className="btn btn-soft" onClick={() => window.print()}><Printer className="h-4 w-4" />{tr("طباعة", "Print")}</button>
        ) : (
          <button className="btn btn-soft" onClick={onClose}>{tr("تم", "Done")}</button>
        )}
      </div>
      {onReturn && (
        <button className="btn btn-soft mt-2 w-full" onClick={onReturn}><RotateCcw className="h-4 w-4" />{receipt.kind === "sales" ? tr("مرتجع من هذه الفاتورة", "Return items from this sale") : tr("إرجاع بضاعة للمورد", "Return goods to the supplier")}</button>
      )}
      {isNative() && <p className="mt-3 text-center text-xs leading-5 text-[var(--muted)]">{tr("للطباعة على طابعة حرارية: «مشاركة» ثم اختر تطبيق الطابعة.", "To print on a thermal printer: tap “Share”, then choose the printer app.")}</p>}
    </Sheet>
  );
}


