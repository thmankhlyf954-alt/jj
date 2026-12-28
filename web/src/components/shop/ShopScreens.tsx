"use client";
import { useBackLayer } from "@/lib/use-back-layer";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Camera, ChevronDown, ChevronUp, Home, Image as ImageIcon, Mic, Minus, MoreHorizontal, Phone, Plus, Printer, RotateCcw, ScanSearch, Share2, 
  Trash2, Truck, Users, Wrench, X, Zap,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { shareNodeAsImage } from "@/lib/share-image";
import { ReminderCard, type ReminderCardData } from "./ReminderCard";
import { formatMinor, parseMinor, parseQty, stepQty } from "@/lib/money";
import { codeKey, findByCode } from "@/lib/barcode";
import { localizeErrorText } from "@/lib/rpc-errors";
import { isPack } from "@/lib/pack";
import { useBarcodeScan } from "./BarcodeCamera";
import { useImageMatch } from "./ImageMatch";
import { useMistakeGuard } from "./MistakeGuard";
import { NotebookSheet } from "./NotebookSheet";
import { VoiceSale, type SpokenInvoice } from "./VoiceSale";
import { checkNewName, checkTrade } from "@/lib/mistake-guard";
import { CategoryChips, LoadFailed, dateText, matchCategory, opSig, useSoftConfirm } from "./ShopBits";
import { useLang, useTr, type Tr } from "@/components/premium/i18n";
import type { LinkedDebt } from "@/lib/linked-debt";
import { cacheKey, idMapKey, isLocalId, loadCache, mayQueue, newItemOf, outboxKey, readIdMap, readOutbox, saveCache } from "@/lib/outbox";
import { isOffline } from "@/lib/offline-read";
import { saveWait } from "@/lib/save-wait";
import { loadDues, savedDues, setDue, type Due } from "@/lib/debt-plan";
import { mayRemind, refreshReminders } from "@/lib/debt-due";
import { DuePicker, dueText } from "./DueDay";
import { isNetworkError } from "@/lib/op-key";
import { FRESH_MS, keepSent, readDraft, resolveSent, saveDraft, sendDraft, whenSettled, type TradeDraft } from "@/lib/trade-draft";
import { isNative, openExternal, shareText } from "@/lib/native-share";
import { DualPrice, dualText, Money as FxMoney, otherOf, FxBadge, FxHint, PayField, RATE_SAVED, useDual } from "@/components/premium/fx";
import { cashOutcome } from "@/lib/fx";
import {
  clock, debtReminderText, dialCodeFor, lineTotal, normalizePhone, qtyText, receiptText, whatsappLink,
  type Receipt,
} from "@/lib/share";
import { todayISO,
  cartTotal, categoriesOf, listContacts, getLinkedDebt, receiveLinkedPayment, LOST_CONNECTION, listProducts, recordedNumber, recordExpense, recordTrade, settleBalance, syncOutbox,
  queueOfflineTrade, queueOfflineExpense, queueOfflinePayment, offlineBalances, saveBalancesCopy, loadBalancesCopy,
  offlineProducts, offlineContacts, queueOfflineContact, addContactAnyway, canKeepOffline, resolvedTrade, loadDebtsOnline,
  type Balance, type CartLine, type ShopContact, type ShopContext, type ShopProduct, 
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

/** What the seller earns on a line whose cost he typed; without it, why it is worth typing. */
/** «16 × 50.00 = 800.00»: where the line's amount comes from, whenever it is not one piece. */
function LineSum({ ctx, qty, price }: { ctx: ShopContext; qty: string; price: string }) {
  const tr = useTr();
  let q = 0n, p = 0n;
  try { q = parseQty(qty || "0"); p = parseMinor(price || "0", ctx.decimals); } catch { return null; }
  if (q <= 0n || p <= 0n || q === 1000n) return null;
  return (
    <p className="mt-2 rounded-xl bg-[var(--p-royal,#1D4ED8)]/10 px-3 py-2 text-center text-[15px] font-bold" data-line-sum aria-label={tr("حساب السطر", "Line sum")}>
      <span className="num" dir="ltr">{qtyText(q)} × {fmt(ctx, p)} = {fmt(ctx, cartTotal([{ productId: null, name: "", qtyMilli: q, unitMinor: p }]))}</span>
    </p>
  );
}

function LineProfit({ ctx, qty, price, cost }: { ctx: ShopContext; qty: string; price: string; cost: string }) {
  const tr = useTr();
  let earned: bigint | null = null;
  try {
    const q = parseQty(qty || "0"), p = parseMinor(price || "0", ctx.decimals), c = parseMinor(cost || "0", ctx.decimals);
    if (q > 0n && p > 0n && c > 0n) earned = cartTotal([{ productId: null, name: "", qtyMilli: q, unitMinor: p }]) - cartTotal([{ productId: null, name: "", qtyMilli: q, unitMinor: c }]);
  } catch { earned = null; }
  return (
    <p className="col-span-2 text-[13px] leading-5 text-[var(--muted)]" aria-live="polite">
      {earned === null ? tr("اكتب بكم اشتريت القطعة ليُحسب ربحك بدقة.", "Type what the piece cost you, so your profit is exact.")
        : <>{earned < 0n ? tr("خسارتك", "Your loss") : tr("ربحك", "Your profit")}<span className={`num mx-1.5 text-[15px] font-bold ${earned < 0n ? "text-[var(--p-red)]" : "text-[var(--p-green)]"}`} dir="ltr">{fmt(ctx, earned < 0n ? -earned : earned)}</span></>}
    </p>
  );
}

/** One way of adding an item to the invoice: a coloured sign with its name, like the signs of the home screen. */
function AddWay({ icon: Icon, tone: color, on, disabled, onClick, label, children }: { icon: typeof Mic; tone: string; on?: boolean; disabled: boolean; onClick: () => void; label: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={label} className={`tile flex min-w-0 flex-col items-center gap-1.5 px-1 py-2.5 ${on ? "!border-[var(--p-royal,#1D4ED8)]" : disabled ? "opacity-45" : ""}`}>
      <span className="grid h-9 w-9 place-items-center rounded-xl text-white" style={{ background: color }}><Icon className="h-5 w-5" /></span>
      <span className="max-w-full truncate text-[13.5px] font-bold">{children}</span>
    </button>
  );
}

export function Sheet({ title, onClose, children }: { title: string; /** May answer false: the sheet stays open. */ onClose: () => unknown; children: ReactNode }) {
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

/* ================= بيع / شراء ================= */
type DraftLine = {
  key: number; productId: string | null; name: string; qty: string; price: string; barcode?: string;
  /** The saved price this line took. While the line still shows it, a new saved price moves it; a typed one stays. */
  base?: string;
  /** Pieces per carton of the item (purchases), and whether this line is bought by the carton. */
  pack?: number | null; byPack?: boolean;
  /** Quantity and price last typed in the other mode, restored exactly when switching back. */
  alt?: { qty: string; price: string };
  /** Sales: what the piece cost, for goods not in the stock yet; `askCost` after a refusal for want of stock. */
  cost?: string; askCost?: boolean;
};

/** Empties the invoice. An X is easily taken for «close», so an invoice of several items asks once more. */
function ClearInvoice({ count, onClear }: { count: number; onClear: () => void }) {
  const tr = useTr();
  const [sure, setSure] = useState(false);
  useEffect(() => { if (!sure) return; const t = setTimeout(() => setSure(false), 4000); return () => clearTimeout(t); }, [sure]);
  return (
    <button type="button" onClick={() => (count > 1 && !sure ? setSure(true) : onClear())}
      aria-label={sure ? tr("تأكيد حذف كل الأصناف", "Confirm removing every item") : tr("تفريغ الفاتورة", "Clear the invoice")}
      className={`flex h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-xl px-2 text-[14px] font-bold ${sure ? "bg-[#C62839] text-white" : "bg-[var(--p-red-soft,#FDE8EA)] text-[var(--p-red,#D03546)]"}`}>
      <X className="h-6 w-6" strokeWidth={3} aria-hidden />{sure && tr("حذف الكل؟", "Remove all?")}
    </button>
  );
}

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
  const [pay, setPay] = useState("");
  // The day the customer said he will pay the rest of this sale; it only reminds.
  const [dueDay, setDueDay] = useState("");
  const [busy, setBusy] = useState(false);
  // The invoice sheet opens with the first item; one press of «بيع» records it once (inFlight).
  const [sheetOpen, setSheetOpen] = useState(true);
  const searchBox = useRef<HTMLInputElement | null>(null);
  /** The invoice folds down to its count, total and «بيع», and the items stand ready: one after another can be picked. */
  const addAnother = () => { setSheetOpen(false); requestAnimationFrame(() => { searchBox.current?.scrollIntoView({ block: "center" }); }); };
  const inFlight = useRef(false);
  const [manualCode, setManualCode] = useState<string | null>(null);
  const seq = useRef(1);
  const linesRef = useRef(lines);
  useEffect(() => { linesRef.current = lines; });
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const autoScanned = useRef(false);
  const soft = useSoftConfirm();
  const guard = useMistakeGuard(ctx.orgId, ctx.decimals, ctx.role === "cashier");
  // A cost is the owner's (or accountant's) to say, as in the stock screen.
  const maySayCost = sales && ["owner", "admin", "accountant"].includes(ctx.role);
  const needsCost = (l: DraftLine) => maySayCost && (!!l.askCost || // A scanned code becomes a saved item of that name only when that item has no code of its own (0100).
    (!l.productId && !products.some((p) => p.name.trim().toLowerCase() === l.name.trim().toLowerCase() && (!l.barcode || /^QK-/.test(p.sku ?? "")))));

  /** After a credit sale is recorded or kept: his day goes with him. It never holds the sale back. */
  const rememberDue = (who: string | null) => {
    const day = dueDay;
    setDueDay("");
    if (!sales || !credit || !who || !day) return;
    void (async () => {
      const allowed = await mayRemind(true);
      await setDue(supabase, ctx, who, day);
      await refreshReminders(supabase, ctx);
      if (!allowed) notify("ok", tr("حُفظ الموعد ويظهر في الديون. لتصلك الإشعارات اسمح بها من إعدادات الهاتف.", "The day is saved and shown in Debts. To be notified, allow notifications in the phone's settings."));
    })().catch((e) => notify("err", errText(e, tr)));
  };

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
      setProducts(p); setPeople(c); setFailed(false);
      // Lines added from the saved copy follow the current price, unless the seller typed one.
      const now = new Map(p.map((x) => [x.id, priceTextRef.current(x)]));
      let moved = false;
      const follow = (ls: DraftLine[]) => ls.map((l) => {
        const price = l.productId ? now.get(l.productId) : undefined;
        if (!price || l.base === undefined || l.price !== l.base || price === l.base) return l;
        moved = true;
        return { ...l, price, base: price };
      });
      follow(linesRef.current); // only to know whether to say so
      setLines(follow);
      if (moved) notify("ok", tr("تغيّرت أسعار محفوظة، فتحدّثت في الفاتورة. راجع المجموع.", "Saved prices changed and were updated on the invoice. Check the total."));
      if (isOffline()) notify("ok", tr("لا يوجد اتصال: تعمل الآن من آخر نسخة محفوظة، والعمليات تُرسل عند عودة الإنترنت.", "Offline: working from the last saved copy; operations are sent when the internet is back."));
    } catch (e) {
      // Never opened online on this device: a new sale or purchase still works with new names.
      if (isOffline()) notify("ok", tr("لا يوجد اتصال: اكتب الأصناف بأسمائها، وتُحفظ وتُرسل عند عودة الإنترنت.", "Offline: type the items by name; they are saved and sent when the internet is back."));
      else { setFailed(true); notify("err", errText(e, tr)); }
    }
    setLoaded(true);
  }, [ctx, notify, sales, tr]);
  useEffect(() => { void load(); }, [load]);
  // The prices are read again after a new exchange rate, and when the app comes back after a while.
  useEffect(() => {
    let at = Date.now();
    const again = () => { at = Date.now(); void load(); };
    const back = () => { if (document.visibilityState === "visible" && Date.now() - at > 5 * 60_000) again(); };
    window.addEventListener(RATE_SAVED, again);
    document.addEventListener("visibilitychange", back);
    return () => { window.removeEventListener(RATE_SAVED, again); document.removeEventListener("visibilitychange", back); };
  }, [load]);

  // The invoice being built stays on the device (trade-draft.ts).
  const [restored, setRestored] = useState(false);
  const putBack = useCallback((d: TradeDraft<DraftLine>) => {
    seq.current = Math.max(seq.current, ...d.lines.map((l) => l.key + 1));
    // Names saved on the device meanwhile have their real ids now; a new item is looked up by its name again.
    setLines(d.lines.map((l) => { const n = newItemOf(l.productId); return n ? { ...l, productId: null, base: undefined, ...(n.barcode ? { barcode: n.barcode } : {}) } : l; }));
    setCredit(d.credit); setPersonId(readIdMap(idMapKey(ctx.orgId, ctx.userId)).get(d.personId) ?? d.personId); setNewPerson(d.newPerson); setNewPhone(d.newPhone);
    setPay(d.pay); setOwnMoney(d.ownMoney); setDueDay(d.dueDay >= todayISO() ? d.dueDay : ""); setSheetOpen(true);
    notify("ok", sales ? tr("رجعت الفاتورة التي لم تُبع بعد.", "The invoice you had not sold yet is back.") : tr("رجعت فاتورة الشراء التي لم تُحفظ بعد.", "The purchase you had not saved yet is back."));
  }, [ctx, notify, sales, tr]);
  const sayRef = useRef((_r: { recorded: string[]; waiting: number }) => {});
  useEffect(() => {
    sayRef.current = ({ recorded, waiting }) => {
      if (recorded.length) notify("ok", tr(`العملية السابقة سُجّلت برقم ${recorded.join("، ")}.`, `The previous operation was recorded as ${recorded.join(", ")}.`));
      else if (waiting) notify("ok", tr("لك فاتورة سابقة لم يصل جوابها. نتأكد منها عند عودة الإنترنت.", "An earlier invoice got no answer. It is checked when the internet is back."));
    };
  });
  const putBackRef = useRef(putBack);
  const ctxRef = useRef(ctx);
  const settleRef = useRef(() => {});
  useEffect(() => { putBackRef.current = putBack; ctxRef.current = ctx; });
  const { orgId, userId, branchId } = ctx;
  // Once per shop, branch and person: a refreshed ctx or language must not read the draft a second time.
  useEffect(() => {
    let live = true;
    const shop = { orgId, userId, branchId };
    // What became of a key: in the queue of this phone, recorded on the server, or neither.
    const ask = async (key: string) => (readOutbox(outboxKey(orgId, userId)).some((o) => o.key === key) ? "" : recordedNumber(supabase, ctxRef.current, key));
    let asking = false, later: ReturnType<typeof setTimeout> | undefined;
    const settle = async (say = true) => {
      if (asking) return;
      asking = true;
      try {
        await whenSettled(shop, kind); // never while the app itself is still sending one
        if (!live || inFlight.current || linesRef.current.length) return;
        const r = await resolveSent<DraftLine>(shop, kind, ask);
        if (r.restore) { if (live && !inFlight.current && !linesRef.current.length) putBackRef.current(r.restore); else keepSent(shop, kind, r.restore); }
        if (live && (say || r.recorded.length)) sayRef.current(r);
        if (live && r.waiting) { clearTimeout(later); later = setTimeout(() => void settle(false), FRESH_MS); }
      } finally { asking = false; }
    };
    settleRef.current = () => { clearTimeout(later); later = setTimeout(() => void settle(false), FRESH_MS + 500); };
    void (async () => {
      // A save started on this screen before it was left: its result decides what is shown.
      await whenSettled(shop, kind);
      if (!live) return;
      const d = readDraft<DraftLine>(shop, kind);
      if (d && linesRef.current.length) keepSent(shop, kind, d); else if (d) { putBackRef.current(d); linesRef.current = d.lines; }
      setRestored(true);
      void settle();
    })();
    const online = () => void settle();
    window.addEventListener("online", online);
    return () => { live = false; clearTimeout(later); window.removeEventListener("online", online); };
  }, [orgId, userId, branchId, kind]);
  const draftNow = { lines, credit, personId, newPerson, newPhone, pay, ownMoney, dueDay };
  const draftRef = useRef(draftNow);
  useEffect(() => { draftRef.current = draftNow; });
  useEffect(() => {
    // While «بيع» waits for its answer the invoice is «sent», not a draft.
    if (restored && !inFlight.current) saveDraft(ctx, kind, { lines, credit, personId, newPerson, newPhone, pay, ownMoney, dueDay });
  }, [restored, ctx, kind, lines, credit, personId, newPerson, newPhone, pay, ownMoney, dueDay]);

  const q = query.trim().toLowerCase();
  const [cat, setCat] = useState("");
  const cats = useMemo(() => categoriesOf(products), [products]);
  const shown = useMemo(
    () => products.filter((p) => matchCategory(p.category, cat) && (!q || p.name.toLowerCase().includes(q) || (q && codeKey(p.sku) === codeKey(query)))).slice(0, 90),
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
  // One more of an item already in the list; a number being typed («2.») or not readable stays as it is.
  const oneMore = (qty: string) => { try { return qtyText(parseQty(qty || "0") + 1000n); } catch { return qty; } };
  const onInvoice = useMemo(() => new Map(lines.filter((l) => l.productId).map((l) => [l.productId!, l.qty])), [lines]);
  const inCart = (id: string) => lines.find((l) => l.productId === id);

  const add = (p: ShopProduct | null) => {
    const name = p ? p.name : query.trim();
    if (!name) return;
    const existing = p ? inCart(p.id) : undefined;
    if (existing) setLines((ls) => ls.map((l) => (l.key === existing.key ? { ...l, qty: oneMore(l.qty) } : l)));
    else setLines((ls) => [...ls, {
      key: seq.current++, productId: p?.id ?? null, name, qty: "1", price: p ? priceText(p) : "", ...(p ? { base: priceText(p) } : {}),
      pack: p && buysByPack(p) ? p.pack_size : null, byPack: !!p && buysByPack(p),
    }]);
    setQuery("");
  };
  // A sale said out loud fills this invoice; prices are the saved ones.
  const [voice, setVoice] = useState(false);
  const fillSpoken = (v: SpokenInvoice) => {
    setLines((ls) => v.lines.reduce((cur, s) => {
      const price = s.price || priceText(s.product);
      // Added to a line already there only at the very same price; otherwise it is a line of its own,
      // so nothing already on the invoice is repriced.
      const same = (l: DraftLine) => {
        try { return l.productId === s.product.id && !l.byPack && parseMinor(l.price || "0", ctx.decimals) === parseMinor(price || "0", ctx.decimals) && parseQty(l.qty) > 0n; } catch { return false; }
      };
      const had = cur.find(same);
      if (!had) return [...cur, { key: seq.current++, productId: s.product.id, name: s.product.name, qty: s.qty, price, ...(s.price ? {} : { base: price }), pack: null, byPack: false }];
      return cur.map((l) => (l === had ? { ...l, qty: qtyText(parseQty(l.qty) + parseQty(s.qty)) } : l));
    }, ls));
    // Payment that was not spoken about stays as it is: an open debt is never turned into cash.
    if (v.credit !== null) { setCredit(v.credit); setPersonId(v.personId); if (v.newPerson.trim() !== newPerson.trim()) setNewPhone(""); setNewPerson(v.newPerson); setPay(v.paid); }
    setSheetOpen(true); setVoice(false);
  };
  // Manual entry without camera: the typed name becomes a new item, or an empty line is added
  // to fill in (name, quantity, price).
  const exactMatch = (typed: string) => {
    const t = typed.trim().toLowerCase();
    return t ? products.find((p) => p.name.trim().toLowerCase() === t || codeKey(p.sku) === codeKey(typed)) : undefined;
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
    const found = findByCode(products, code);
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
    const saved = { qty: l.qty, price: l.price };
    if (l.alt) { edit(l.key, { byPack: toPack, qty: l.alt.qty, price: l.alt.price, alt: saved }); return; }
    const p = toPack ? convertToCarton(l.qty, l.price, l.pack) : convertToPieces(l.qty, l.pack);
    edit(l.key, { byPack: toPack, qty: p.qty, price: p.price, alt: saved });
  };
  const convertToPieces = (qty: string, pack: number) => {
    try { const q = parseQty(qty || "0"); return { qty: q > 0n ? qtyText(q * BigInt(pack)) : "1", price: "" }; }
    catch { return { qty: "1", price: "" }; }
  };
  const convertToCarton = (qty: string, price: string, pack: number) => {
    const per = BigInt(pack) * 1000n;
    let q = "1", pr = "";
    try { const v = parseQty(qty || "0"); if (v > 0n && v % per === 0n) q = qtyText(v / BigInt(pack)); } catch { /* default 1 */ }
    try {
      const d = ctx.decimals;
      const v = parseMinor(price || "0", d);
      if (v > 0n) pr = formatMinor(v * BigInt(pack), d).replace(/,/g, "");
    } catch { /* leave empty */ }
    return { qty: q, price: pr };
  };
  const packPiecesText = (l: DraftLine) => {
    try {
      const q = parseQty(l.qty || "0");
      return q > 0n && l.pack ? tr(`${qtyText(q * BigInt(l.pack))} قطعة`, `${qtyText(q * BigInt(l.pack))} pcs`) : "";
    } catch { return ""; }
  };
  const step = (key: number, d: bigint) => setLines((ls) => ls.map((l) => {
    if (l.key !== key) return l;
    let v = 0n;
    try { v = parseQty(l.qty || "0"); } catch { v = 0n; }
    return { ...l, qty: qtyText(stepQty(v, d)) };
  }));

  let total = 0n;
  let cart: CartLine[] = [];
  let parseError = "";
  try {
    cart = lines.map((l) => ({
      productId: l.productId, name: l.name, barcode: l.barcode ?? null, qtyMilli: parseQty(l.qty || "0"),
      unitMinor: parseMinor(l.price || "0", ctx.decimals), pack: l.byPack && l.pack ? l.pack : null,
      ...(needsCost(l) && l.cost?.trim() ? { costMinor: parseMinor(l.cost, ctx.decimals) } : {}),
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
  const invoiceNow = opSig(cart, total, pay, credit, ownMoney, personId, newPerson, newPhone);
  const invoiceRef = useRef(invoiceNow);
  useEffect(() => { invoiceRef.current = invoiceNow; });

  // «بيع» / «شراء»: a number that looks like a slip is asked about first; then the same save goes on.
  function submit() {
    if (parseError || inFlight.current) { void finish(); return; }
    const shown = invoiceNow;
    guard.ask([...checkTrade(kind, cart, products), ...(credit && !personId ? checkNewName(newPerson, people) : [])], () => {
      // A fresh price list may have arrived while the question was open: never save other figures than those shown now.
      if (invoiceRef.current !== shown) { notify("err", tr("تغيّر سعر في الفاتورة. راجع المجموع ثم اضغط مرة أخرى.", "A price on the invoice changed. Check the total, then press again.")); return; }
      void finish();
    });
  }
  async function finish() {
    if (parseError) return notify("err", parseError);
    // A second tap before the first one is answered does nothing: one press, one sale.
    if (inFlight.current) return;
    inFlight.current = true;
    try { await sendDraft(ctx, kind, () => draftRef.current, (leaving) => finishOnce(leaving)); } finally { inFlight.current = false; }
  }
  /** True once the invoice is recorded or kept in the queue; "unknown" when its answer was lost. */
  async function finishOnce(noteKey: (key: string) => void): Promise<boolean | "unknown"> {
    let left = false;
    const leaving = (key: string) => { left = true; noteKey(key); };
    const own = !sales && ownMoney && !credit;
    const sig = opSig(kind, cart, pay, credit, own, personId, newPerson);
    setBusy(true);
    try {
      const received = parseMinor(pay || "0", ctx.decimals);
      let paid = total;
      if (credit) {
        if (received > total) throw new Error(tr("المدفوع أكبر من مجموع الفاتورة", "The amount paid is more than the total"));
        paid = received;
      } else if (!own && received > 0n && !cashOutcome(total, received).covered) {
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
        setLines([]); setCredit(false); setPersonId(""); setNewPerson(""); setNewPhone(""); setPay("");
        rememberDue(paid < total ? who : null);
        onDone();
      };
      if (own) {
        // One server operation (owner's money in, purchase paid); online only, never twice.
        if (isOffline()) throw new Error(tr("«من مالي» يحتاج الإنترنت. اتصل ثم اضغط مرة أخرى، أو اختر «من الصندوق».", "“My own money” needs the internet. Connect and tap again, or choose “From the box”."));
        const done = await recordTrade(supabase, ctx, kind, cart, total, null, "owner", undefined, leaving);
        notify("ok", done.replayed
          ? tr(`هذه العملية سُجّلت من المحاولة السابقة برقم ${done.number} ولم تتكرر.`, `Already recorded by the previous attempt as ${done.number}; not duplicated.`)
          : tr("تم الشراء من مالك الخاص، والصندوق كما هو", "Bought with your own money; the cash box is unchanged"));
        setLines([]); setOwnMoney(false); setPay("");
        void load(); onDone(); openReceipt(done.invoiceId, true);
        setBusy(false);
        return true;
      }
      if (offlineOk && isOffline()) { queue(cart, contactId); setBusy(false); return true; }
      // A line that does not answer: after a few seconds the operation is kept on the device.
      const wait = offlineOk ? saveWait() : undefined;
      if (credit && !contactId && newPerson.trim()) {
        // Keep the new name, so a retry after a lost reply reuses it (same trade key, no duplicate).
        const got = await addContactAnyway(supabase, ctx, newPerson, sales ? "customer" : "supplier", newPhone, wait);
        contactId = got.id;
        keepNewPerson(got.id);
        if (got.offline && offlineOk) { queue(cart, contactId); setBusy(false); return true; }
      }
      let done: Awaited<ReturnType<typeof recordTrade>>;
      try { done = await recordTrade(supabase, ctx, kind, cart, paid, credit ? contactId : null, "box", wait, leaving); }
      catch (e) {
        // No connection: kept on the device. A lost reply hands over what it had already resolved,
        // so the queued copy takes over the same key and can never be recorded twice.
        if (offlineOk && canKeepOffline(e)) { const r = resolvedTrade(e, cart, contactId); queue(r.lines, r.contactId); setBusy(false); return true; }
        throw e;
      }
      notify("ok", done.replayed
        ? tr(`هذه العملية سُجّلت من المحاولة السابقة برقم ${done.number} ولم تتكرر.`, `Already recorded by the previous attempt as ${done.number}; not duplicated.`)
        : sales ? tr("تم البيع", "Sale recorded") : tr("تم الشراء", "Purchase recorded"));
      if (sales) imageMatch.learn(cart.flatMap((l) => (l.productId ? [l.productId] : [])));
      setLines([]); setCredit(false); setPersonId(""); setNewPerson(""); setNewPhone(""); setPay("");
      rememberDue(paid < total ? contactId : null);
      void load();
      onDone();
      openReceipt(done.invoiceId, true);
      setBusy(false);
      return true;
    } catch (e) {
      const lost = left && e instanceof Error && e.message.includes(LOST_CONNECTION);
      if (lost) {
        // It left and nobody knows whether it arrived, and there is no queue to take it over (goods bought with
        // the owner's own money). It leaves the screen, so it cannot be recorded a second time from there; the
        // server is asked, and it comes back by itself if it was not recorded.
        setLines([]); setOwnMoney(false); setCredit(false); setPersonId(""); setNewPerson(""); setNewPhone(""); setPay(""); setDueDay("");
        notify("err", tr("انقطع الاتصال قبل وصول الجواب. لا تُعد كتابة الفاتورة: نتأكد منها، وترجع وحدها إن لم تُسجَّل.", "The connection dropped before the answer. Do not type the invoice again: it is being checked, and comes back by itself if it was not recorded."));
        settleRef.current();
        setBusy(false);
        return "unknown";
      }
      soft.note(e, sig);
      const text = errText(e, tr);
      // Refused for want of stock: the goods may be on the shelf and only not registered. His cost lets them in.
      const ask = maySayCost && /نفد المخزون|المتوفرة في المخزون لا تكفي|insufficient stock/.test(`${text} ${e instanceof Error ? e.message : ""}`);
      if (ask) setLines((ls) => ls.map((l) => ({ ...l, askCost: true })));
      notify("err", ask ? `${localizeErrorText(text)} ${tr("أو اكتب سعر الجملة إن كانت القطعة عندك ولم تُسجَّل.", "Or type its cost if you have the piece and it was not registered.")}` : text);
    }
    setBusy(false);
    return false;
  }

  return (
    <div className="pt-4">
      <div className="mb-2 flex justify-end empty:hidden"><FxBadge ctx={ctx} /></div>
      {voice ? <VoiceSale ctx={ctx} notify={notify} onInvoice={onInvoice} bill={{ started: lines.length > 0, credit, personId, newPerson, paid: pay }} products={products} people={people} onUse={fillSpoken} onClose={() => setVoice(false)} /> : (
        <input ref={searchBox} className="field !min-h-12" value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addOnEnter(); } }} enterKeyHint={sales ? "search" : "done"}
          placeholder={sales ? tr("ابحث عن صنف أو اكتب اسماً جديداً", "Search items or type a new name") : tr("اسم الصنف الذي اشتريته", "Name of the item you bought")} />
      )}
      {/* The ways to add an item, side by side and named; they rest while the seller speaks. */}
      <div className="mt-2.5 grid auto-cols-fr grid-flow-col gap-2">
        {sales && products.length > 0 && <AddWay icon={Mic} tone="#1D4ED8" on={voice} disabled={voice} onClick={() => setVoice(true)} label={tr("بيع بالصوت", "Sale by voice")}>{tr("بالصوت", "Voice")}</AddWay>}
        <AddWay icon={Camera} tone="#0F7A4F" disabled={voice} onClick={() => void startScan()} label={tr("مسح الباركود بالكاميرا", "Scan barcode with camera")}>{tr("باركود", "Barcode")}</AddWay>
        {sales && <AddWay icon={ScanSearch} tone="#6D4BC3" disabled={voice} onClick={() => void imageMatch.start()} label={tr("التعرّف على القطعة بالصورة", "Recognise item by photo")}>{tr("بالصورة", "Photo")}</AddWay>}
        <AddWay icon={Plus} tone="#B45309" disabled={voice} onClick={addManual} label={tr("إضافة يدوية بدون كاميرا", "Add manually, without camera")}>{tr("يدوي", "Manual")}</AddWay>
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
      {!products.length && failed && <LoadFailed onRetry={() => void load()} />}
      {!products.length && !failed && !q && (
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
              <ClearInvoice key={count} count={count} onClear={() => { setLines([]); setCredit(false); setPay(""); setDueDay(""); }} />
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
                  {!needsCost(l) && <><span className="text-[var(--muted)]">×</span>
                  <input className={`field num min-w-0 flex-1 !min-h-12 !text-lg font-bold ${l.price ? "" : "!border-[var(--primary)]"}`} inputMode="decimal" value={l.price} placeholder={sales ? tr("سعر البيع", "Selling price") : tr("سعر الشراء", "Cost price")} onChange={(e) => edit(l.key, { price: e.target.value })}
                    aria-label={`${tr("السعر", "Price")} (${ctx.currency})`} /></>}
                </div>
                {needsCost(l) && (
                  <div className="mt-2 grid grid-cols-2 gap-2" data-new-cost>
                    <label className="block min-w-0"><span className="mb-1 block text-sm text-[var(--muted)]">{tr("سعر البيع", "Selling price")}</span>
                      <input className={`field num !min-h-12 !text-lg font-bold ${l.price ? "" : "!border-[var(--primary)]"}`} inputMode="decimal" value={l.price} placeholder="0" onChange={(e) => edit(l.key, { price: e.target.value })} aria-label={`${tr("السعر", "Price")} (${ctx.currency})`} />
                      <FxHint ctx={ctx} dual={dual} text={l.price} /></label>
                    <label className="block min-w-0"><span className="mb-1 block text-sm text-[var(--muted)]">{tr("سعر الجملة", "Cost price")}</span>
                      <input className="field num !min-h-12 !text-lg font-bold" inputMode="decimal" value={l.cost ?? ""} placeholder="0" onChange={(e) => edit(l.key, { cost: e.target.value })} aria-label={`${tr("سعر الجملة", "Cost price")} (${ctx.currency})`} />
                      <FxHint ctx={ctx} dual={dual} text={l.cost ?? ""} /></label>
                    <LineProfit ctx={ctx} qty={l.qty} price={l.price} cost={l.cost ?? ""} />
                  </div>
                )}
                <LineSum ctx={ctx} qty={l.qty} price={l.price} />
                {!needsCost(l) && <FxHint ctx={ctx} dual={dual} text={l.price} className="text-end" />}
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
            {/* Sales only: on a purchase the sheet stays short so «يدوي» above it is still in reach. */}
            {sales && (
              <button type="button" onClick={addAnother} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[var(--p-royal,#1D4ED8)] text-[15px] font-bold text-[var(--p-royal,#1D4ED8)]">
                <Plus className="h-5 w-5" />{tr("أضف غرضاً آخر للفاتورة", "Add another item to this invoice")}
              </button>
            )}
          </div>

          <div className="my-4 flex items-baseline justify-between px-1">
            <span className="font-semibold">{tr("المجموع", "Total")}</span>
            <DualPrice ctx={ctx} minor={total} className="text-end text-3xl font-bold" subClassName="!text-sm" />
          </div>

          <div className="seg">
            <button aria-pressed={!credit && !(ownMoney && !sales)} onClick={() => { if (credit) setPay(""); setCredit(false); setOwnMoney(false); }}>{sales ? tr("قبضت المبلغ كاملاً", "Paid in full") : tr("من الصندوق", "From the box")}</button>
            {!sales && <button aria-pressed={ownMoney && !credit} onClick={() => { setPay(""); setCredit(false); setOwnMoney(true); }}>{tr("من مالي", "My own money")}</button>}
            <button aria-pressed={credit} onClick={() => { if (!credit) setPay(""); setCredit(true); setOwnMoney(false); }}>{sales ? tr("دَين", "On credit") : tr("دَين للمورد", "Supplier credit")}</button>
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
              <PayField ctx={ctx} total={total} value={pay} onChange={setPay} mode="credit" sales={sales} />
              {sales && ctx.role !== "viewer" && <DuePicker value={dueDay} onChange={setDueDay} />}
            </div>
          )}
          {!sales && ownMoney && !credit && (
            <p className="tile mt-3 px-3 py-2 text-xs leading-5 text-[var(--muted)]">
              {tr("تدخل البضاعة المحل بقيمتها، ويُسجَّل المبلغ من مالك الخاص؛ لا يُخصم من الصندوق.", "The goods enter the shop at their value and the amount is recorded as your own money; nothing comes out of the cash box.")}
            </p>
          )}
          {!credit && !(ownMoney && !sales) && <div className="mt-3 empty:hidden"><PayField ctx={ctx} total={total} value={pay} onChange={setPay} mode="full" sales={sales} /></div>}
              </div>
            )}
            <div className="border-t border-[var(--line)] p-2.5">
              <button type="button" onClick={submit} disabled={busy || voice || total <= 0n} aria-label={sales ? tr("بيع", "Sell") : tr("شراء", "Buy")}
                className="flex w-full items-center gap-3 rounded-2xl bg-[var(--p-green,#18B879)] px-4 py-3 text-white shadow-md disabled:opacity-60">
                <span className="text-[19px] font-extrabold">{busy ? tr("جارِ الحفظ…", "Saving…") : sales ? tr("بيع", "Sell") : tr("شراء", "Buy")}</span>
                <FxMoney ctx={ctx} minor={total} className="ms-auto text-end text-lg font-bold" subClassName="!text-[12px] !text-white/85" />
              </button>
            </div>
          </section>
        </div>
      )}
      {count > 0 && <div className={sheetOpen ? "h-[62dvh]" : "h-36"} aria-hidden />}
      {guard.view}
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
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  async function finish() {
    const sig = opSig("exp", amount, what, note);
    setBusy(true);
    try {
      const v = parseMinor(amount || "0", ctx.decimals);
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
      try { exp = await recordExpense(supabase, ctx, v, what, note, offlineOk ? saveWait() : undefined); }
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
          <label className="block text-sm text-[var(--muted)]" htmlFor="exp-amount">{tr("المبلغ", "Amount")} ({ctx.currency})</label>
        </div>
        <input id="exp-amount" className="field num !min-h-14 !text-2xl font-bold" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
        <FxHint ctx={ctx} dual={dual} text={amount} />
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
  const [notebook, setNotebook] = useState(false);
  const [rows, setRows] = useState<Balance[]>([]);
  const [linked, setLinked] = useState<Map<string, LinkedDebt>>(new Map());
  // False while the rows are only the saved copy: who is dollar-linked is then asked before a payment.
  const [linksFresh, setLinksFresh] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  // Debts open at once from the last saved copy (corrected by what is still queued on this
  // device), then the fresh list replaces it; without a connection the copy stays in use.
  // Dollar-linked customers known from the last copy: offline, they are never paid by the book value.
  const linkedIdsKey = cacheKey("linked", ctx.orgId, ctx.currency);
  const [savedLinked, setSavedLinked] = useState<Set<string>>(new Set());
  // Offline payments are allowed only once the dollar-linked list is known (fetched or saved).
  const [linkedKnown, setLinkedKnown] = useState(false);
  // Until the first answer (or a saved copy) nothing is claimed about who owes what.
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const lang = useLang();
  const [dues, setDues] = useState<Due[]>(() => savedDues(ctx));
  const [dueBusy, setDueBusy] = useState(false);
  useEffect(() => { let live = true; void loadDues(supabase, ctx).then((d) => { if (live) setDues(d); }); return () => { live = false; }; }, [ctx]);
  const dueOf = (id: string) => dues.find((d) => d.contactId === id)?.date ?? "";
  async function changeDue(id: string, date: string) {
    setDueBusy(true);
    try {
      const allowed = date ? await mayRemind(true) : true;
      await setDue(supabase, ctx, id, date || null);
      setDues(savedDues(ctx));
      await refreshReminders(supabase, ctx);
      if (date) notify("ok", allowed ? tr("حُفظ الموعد. يصلك إشعار في ذلك اليوم الساعة 10 صباحاً ولو كان التطبيق مغلقاً.", "Saved. You are notified that day at 10 in the morning, even with the app closed.")
        : tr("حُفظ الموعد ويظهر هنا. لتصلك الإشعارات افتح تطبيق أندرويد واسمح بها.", "Saved and shown here. To be notified, use the Android app and allow notifications."));
    } catch (e) { setDues(savedDues(ctx)); notify("err", errText(e, tr)); }
    setDueBusy(false);
  }
  const load = useCallback(async () => {
    const copy = loadBalancesCopy(ctx);
    setSavedLinked(new Set(loadCache<string>(linkedIdsKey)));
    let saved = false;
    try { saved = typeof localStorage !== "undefined" && localStorage.getItem(linkedIdsKey) !== null; } catch { /* no storage */ }
    setLinkedKnown(saved);
    if (copy?.length) { setRows((cur) => (cur.length ? cur : offlineBalances(ctx, copy))); setState("ready"); }
    const offlineCopy = () => {
      // A saved empty list is a real answer (no debts); only "never saved" needs a connection.
      if (copy) { setRows(offlineBalances(ctx, copy)); setState("ready"); return; }
      setState("failed");
      notify("ok", tr("لا يوجد اتصال، ولم تُحفظ الديون على هذا الجهاز بعد. افتح هذه الشاشة مرة مع الإنترنت.", "Offline, and debts were never saved on this device. Open this screen once while online."));
    };
    // Known to be offline: the saved copy at once, without waiting for requests that cannot succeed.
    if (typeof navigator !== "undefined" && navigator.onLine === false) { offlineCopy(); return; }
    try {
      // Send what is queued first, so an operation the server already has is not counted twice.
      await syncOutbox(supabase, ctx).catch(() => undefined);
      // Dollar-linked customers come at today's value; the offline copy keeps that value too.
      const { rows: b, linked: l } = await loadDebtsOnline(supabase, ctx);
      saveBalancesCopy(ctx, b);
      saveCache(linkedIdsKey, [...l.keys()]);
      setSavedLinked(new Set(l.keys()));
      setLinkedKnown(true);
      setLinksFresh(true);
      setRows(offlineBalances(ctx, b)); setLinked(l); setState("ready");
    } catch (e) {
      if (isNetworkError(e instanceof Error ? e.message : String(e))) offlineCopy();
      else { setState((cur) => (cur === "ready" ? cur : "failed")); notify("err", errText(e, tr)); }
    }
  }, [ctx, notify, tr, linkedIdsKey]);
  useEffect(() => { void load(); }, [load]);

  const shown = rows.filter((r) => r.side === side);
  const sum = shown.reduce((t, r) => t + r.amount, 0n);
  const dial = dialCodeFor(ctx.currency);

  async function settle(b: Balance) {
    const sig = opSig("pay", b.contactId, b.side, amount);
    setBusy(true);
    try {
      const v = parseMinor(amount || "0", ctx.decimals);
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
        const wait = offlineOk ? saveWait() : undefined;
        const link = ld ?? (b.side === "receivable" && !linksFresh && !isLocalId(b.contactId) ? await getLinkedDebt(supabase, ctx, b.contactId, wait) : null);
        paid = link && link.due !== null
          ? await receiveLinkedPayment(supabase, ctx, b.contactId, v, link.due)
          : await settleBalance(supabase, ctx, b, v, wait);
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
    const text = debtReminderText({ name: b.name, shop: ctx.orgName, amount: b.amount, currency: ctx.currency, decimals: ctx.decimals });
    openExternal(whatsappLink(normalizePhone(b.phone, dial), text));
  }
  // The reminder as a picture: drawn off screen, turned into a PNG and shared (WhatsApp shows a photo).
  const [card, setCard] = useState<ReminderCardData | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  function remindImage(b: Balance) {
    const ld = linked.get(b.contactId);
    const d = new Date();
    setCard({
      shop: ctx.orgName, name: b.name, amount: b.amount, currency: ctx.currency, decimals: ctx.decimals,
      usdCents: ld ? ld.linked : null,
      equiv: (() => { const o = otherOf(ctx, dual, b.amount); return o ? `${formatMinor(o.minor, o.decimals)} ${o.currency}` : null; })(),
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
      {side === "receivable" && ["owner", "admin", "accountant"].includes(ctx.role) && (
        <button type="button" onClick={() => setNotebook(true)} className="btn btn-soft w-full !min-h-12"><Camera className="h-5 w-5 text-[var(--p-royal,#1D4ED8)]" /><span className="font-bold">{tr("انقل دفترك القديم", "Move your old debt book")}</span></button>
      )}
      {notebook && <NotebookSheet ctx={ctx} notify={notify} onClose={() => { setNotebook(false); void load(); }} onDone={onDone} />}
      {state === "ready" && <div className="flex items-baseline justify-between px-1">
        <span className="text-sm text-[var(--muted)]">{side === "receivable"
          ? tr(`${shown.length} زبون`, `${shown.length} ${shown.length === 1 ? "customer" : "customers"}`)
          : tr(`${shown.length} مورد`, `${shown.length} ${shown.length === 1 ? "supplier" : "suppliers"}`)}</span>
        <DualPrice ctx={ctx} minor={sum} className={`text-end text-2xl font-bold ${side === "receivable" ? "text-[#8a5a00]" : "text-[var(--pome)]"}`} subClassName="!text-sm" />
      </div>}
      {shown.length ? shown.map((b) => {
        const isOpen = open === b.contactId;
        return (
          <div key={`${b.side}-${b.contactId}`} className="tile">
            <button className="flex w-full items-center gap-3 p-3 text-start" aria-expanded={isOpen}
              onClick={() => { setOpen(isOpen ? null : b.contactId); setAmount(fmt(ctx, b.amount).replace(/,/g, "")); }}>
              <Initial name={b.name} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{b.name}</span>
                {b.phone && <span className="num text-xs text-[var(--muted)]">{b.phone}</span>}
                {b.side === "receivable" && dueOf(b.contactId) && <span className={`block text-[13px] font-bold ${dueOf(b.contactId) <= todayISO() ? "text-[var(--p-red)]" : "text-[var(--p-royal,#1D4ED8)]"}`} data-due>{dueText(dueOf(b.contactId), tr, lang)}</span>}
              </span>
              <span className="text-end">
                <DualPrice ctx={ctx} minor={b.amount} className="text-end font-bold" />
                {b.side === "receivable" && linked.get(b.contactId) && (
                  <span className="mt-0.5 block text-[11px] font-semibold text-[var(--p-green,#18B879)]">
                    {tr("يتبع سعر الصرف", "Follows the rate")} · $<span className="num" dir="ltr">{formatMinor(linked.get(b.contactId)!.linked, 2)}</span>
                  </span>
                )}
              </span>
            </button>
            {isOpen && (
              <div className="space-y-2 border-t border-[var(--line)] p-3">
                <div className="flex gap-2">
                  <input className="field num min-w-0 flex-1" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label={`${tr("المبلغ", "Amount")} (${ctx.currency})`} />
                  <button onClick={() => void settle(b)} disabled={busy} className={`btn ${b.side === "receivable" ? "btn-mint" : "btn-pome"}`}>
                    {busy ? "…" : b.side === "receivable" ? tr("قبضت", "Received") : tr("دفعت", "Paid")}
                  </button>
                </div>
                <FxHint ctx={ctx} dual={dual} text={amount} className="!mt-0 px-1" />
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
                {b.side === "receivable" && ctx.role !== "viewer" && <DuePicker value={dueOf(b.contactId)} busy={dueBusy} onChange={(d) => void changeDue(b.contactId, d)} />}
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
      }) : state === "failed" ? <LoadFailed onRetry={() => { setState("loading"); void load(); }} /> : state === "loading" ? <p className="py-8 text-center text-[var(--muted)]">{tr("جارِ التحميل…", "Loading…")}</p> : <p className="py-8 text-center text-[var(--muted)]">{side === "receivable" ? tr("لا أحد مدين لك الآن.", "No one owes you right now.") : tr("لست مديناً لأحد الآن.", "You don't owe anyone right now.")}</p>}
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
      <button type="button" disabled={imgBusy} className="btn mb-2 w-full !min-h-14 !bg-[#0F8A4B] text-base font-bold !text-white" onClick={() => void sendImage()}>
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


