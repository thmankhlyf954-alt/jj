"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Camera, Home, Minus, MoreHorizontal, Package, Phone, Plus, Printer, RefreshCw, Share2, ShoppingCart,
  Trash2, Truck, Users, Wallet, Wrench, X, Zap,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { formatMinor, parseMinor } from "@/lib/money";
import { browserCanScan, isNativeApp, scanNative } from "@/lib/scanner";
import { CategoryChips, matchCategory } from "./ShopBits";
import { isNative, openExternal, shareText } from "@/lib/native-share";
import {
  arabicDate, clock, debtReminderText, dialCodeFor, lineTotal, normalizePhone, qtyText, receiptText, whatsappLink,
  type Receipt,
} from "@/lib/share";
import {
  addContact, cartTotal, categoriesOf, listBalances, listContacts, listProducts, loadRecent, loadToday, recordExpense, recordTrade, settleBalance,
  type Balance, type CartLine, type RecentItem, type ShopContact, type ShopContext, type ShopProduct, type TodayFigures,
} from "@/lib/shop";

export type Notify = (type: "ok" | "err", text: string) => void;
type Base = { ctx: ShopContext; notify: Notify };

const fmt = (ctx: ShopContext, v: bigint) => formatMinor(v, ctx.decimals);
const errText = (e: unknown) => (e instanceof Error ? e.message : "حدث خطأ");

function Money({ ctx, value, className = "" }: { ctx: ShopContext; value: bigint; className?: string }) {
  return (
    <span className={`whitespace-nowrap ${className}`}>
      <span className="num">{fmt(ctx, value)}</span>
      <span className="ms-1 text-[0.55em] font-medium opacity-70">{ctx.currency}</span>
    </span>
  );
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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end" role="dialog" aria-modal="true" aria-label={title}>
      <button className="sheet-backdrop absolute inset-0" aria-label="إغلاق" onClick={onClose} />
      <div className="sheet relative mx-auto w-full max-w-xl px-4 pb-[max(env(safe-area-inset-bottom),16px)] pt-2">
        <div className="mb-2 flex justify-center"><span className="grip" /></div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold">{title}</h2>
          <button onClick={onClose} className="btn btn-soft !min-h-9 !px-2" aria-label="إغلاق"><X className="h-5 w-5" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/* ================= اليوم ================= */
export function TodayScreen({ ctx, notify, openReceipt, go, quick }: Base & { openReceipt: (id: string) => void; go: (tab: "debts") => void; quick?: (tab: "expense" | "debts") => void }) {
  const [data, setData] = useState<TodayFigures | null>(null);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [t, r] = await Promise.all([loadToday(supabase, ctx), loadRecent(supabase, ctx)]);
      setData(t); setRecent(r);
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }, [ctx, notify]);
  useEffect(() => { void load(); }, [load]);

  const now = new Date();
  const row = (label: string, value: bigint, sign: "+" | "-", hint?: string) => (
    <div className="flex items-baseline justify-between py-1.5">
      <span className="text-[15px]">{label}{hint && <span className="ms-2 text-xs text-[var(--muted)]">{hint}</span>}</span>
      <span className={`num text-[17px] font-semibold ${sign === "-" ? "text-[var(--pome)]" : ""}`}>{sign === "-" && value > 0n ? "−" : ""}{fmt(ctx, value)}</span>
    </div>
  );

  return (
    <div>
      <section className="band -mx-4 -mt-px rounded-b-[28px] px-4 pb-9 pt-1">
        <div className="paper px-5 pb-5 pt-4">
          <div className="mb-2 flex items-center justify-between text-sm text-[var(--muted)]">
            <span>حساب اليوم حتى الساعة <span className="num">{clock(now)}</span></span>
            <button onClick={() => void load()} disabled={busy} aria-label="تحديث" className="rounded-lg p-1 text-[var(--night)]">
              <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
            </button>
          </div>
          {!data ? <p className="py-8 text-center text-[var(--muted)]">جارِ الحساب…</p> : data.profit ? (
            <>
              {row("المبيعات", data.profit.revenue, "+", `${data.salesCount} فاتورة`)}
              {row("تكلفة البضاعة المباعة", data.profit.cogs, "-")}
              {row("المصاريف", data.profit.expenses, "-")}
              <div className="rule my-2" />
              <div className="flex items-end justify-between pt-1">
                <span className="text-base font-bold">ربح اليوم</span>
                <Money ctx={ctx} value={data.profit.net} className={`text-[34px] font-bold leading-none ${data.profit.net < 0n ? "text-[var(--pome)]" : "text-[var(--mint)]"}`} />
              </div>
              {data.profit.estimated && (
                <p className="mt-3 rounded-lg bg-[var(--warn-soft)] px-3 py-2 text-[13px] leading-6 text-[#6b4a00]">
                  بعت أصنافاً لم تسجّل سعر شرائها، فالربح تقديري. سجّلها مرة في «شراء» ليصبح دقيقاً.
                </p>
              )}
            </>
          ) : (
            <div className="flex items-end justify-between pt-1">
              <span className="text-base font-bold">بعت اليوم<span className="ms-2 text-xs font-normal text-[var(--muted)]">{data.salesCount} فاتورة</span></span>
              <Money ctx={ctx} value={data.salesToday} className="text-[34px] font-bold leading-none text-[var(--mint)]" />
            </div>
          )}
        </div>
      </section>

      {data && (
        <div className="mt-6 space-y-3">
          {quick && (
            <div className="grid grid-cols-2 gap-3">
              <button onClick={() => quick("expense")} className="btn btn-soft !min-h-12">سجّل مصروفاً</button>
              <button onClick={() => quick("debts")} className="btn btn-soft !min-h-12">قبض دَين</button>
            </div>
          )}
          <div className="tile flex items-center gap-3 px-4 py-3">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-[var(--night)] text-white"><Wallet className="h-5 w-5" /></span>
            <span className="flex-1 text-[15px]">في الصندوق الآن</span>
            <Money ctx={ctx} value={data.cash} className="text-xl font-bold" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <button onClick={() => go("debts")} className="tile px-4 py-3 text-start">
              <div className="text-[13px] text-[var(--muted)]">لي عند الناس</div>
              <Money ctx={ctx} value={data.owedToMe} className="mt-1 block text-lg font-bold text-[#8a5a00]" />
            </button>
            <button onClick={() => go("debts")} className="tile px-4 py-3 text-start">
              <div className="text-[13px] text-[var(--muted)]">عليّ للناس</div>
              <Money ctx={ctx} value={data.iOwe} className="mt-1 block text-lg font-bold text-[var(--pome)]" />
            </button>
          </div>

          <section className="tile px-4 py-3">
            <h3 className="mb-1 text-[15px] font-bold">آخر العمليات</h3>
            {recent.length ? (
              <ul className="divide-y divide-[var(--line)]">
                {recent.map((r) => (
                  <li key={r.id}>
                    <button onClick={() => openReceipt(r.id)} className="flex w-full items-center gap-3 py-2.5 text-start">
                      <span className={`grid h-9 w-9 place-items-center rounded-lg ${r.kind === "sales" ? "bg-[var(--mint-soft)] text-[var(--mint)]" : "bg-[#e6ebf5] text-[var(--night)]"}`}>
                        {r.kind === "sales" ? <ShoppingCart className="h-4 w-4" /> : <Package className="h-4 w-4" />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-semibold">{r.party ?? (r.kind === "sales" ? "بيع نقدي" : "شراء")}</span>
                        <span className="text-xs text-[var(--muted)]"><span className="num">{clock(new Date(r.createdAt))}</span> {r.number}</span>
                      </span>
                      <span className="text-end">
                        <Money ctx={ctx} value={r.total} className="block font-semibold" />
                        {r.paid < r.total && <span className="text-xs font-semibold text-[#8a5a00]">دَين</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="py-3 text-sm text-[var(--muted)]">لا عمليات بعد. اضغط زر البيع الذهبي لتسجيل أول بيعة.</p>}
          </section>

          {data.lowStock.length > 0 && (
            <section className="tile px-4 py-3">
              <h3 className="mb-2 text-[15px] font-bold">ينفد قريباً</h3>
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
type DraftLine = { key: number; productId: string | null; name: string; qty: string; price: string; barcode?: string };

export function TradeScreen({ ctx, notify, kind, onDone, openReceipt }: Base & { kind: "sales" | "purchase"; onDone: () => void; openReceipt: (id: string, fresh?: boolean) => void }) {
  const sales = kind === "sales";
  const [products, setProducts] = useState<ShopProduct[]>([]);
  const [people, setPeople] = useState<ShopContact[]>([]);
  const [query, setQuery] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [checkout, setCheckout] = useState(false);
  const [credit, setCredit] = useState(false);
  const [personId, setPersonId] = useState("");
  const [newPerson, setNewPerson] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [paidNow, setPaidNow] = useState("");
  const [busy, setBusy] = useState(false);
  const [webScan, setWebScan] = useState(false);
  const [manualCode, setManualCode] = useState<string | null>(null);
  const seq = useRef(1);

  const load = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([listProducts(supabase, ctx), listContacts(supabase, ctx, sales ? "customer" : "supplier")]);
      setProducts(p); setPeople(c);
    } catch (e) { notify("err", errText(e)); }
  }, [ctx, notify, sales]);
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
  const priceText = (p: ShopProduct) => (priceOf(p) > 0n ? fmt(ctx, priceOf(p)).replace(/,/g, "") : "");
  const inCart = (id: string) => lines.find((l) => l.productId === id);

  const add = (p: ShopProduct | null) => {
    const name = p ? p.name : query.trim();
    if (!name) return;
    const existing = p ? inCart(p.id) : undefined;
    if (existing) setLines((ls) => ls.map((l) => (l.key === existing.key ? { ...l, qty: qtyText(parseMinor(l.qty || "0", 3) + 1000n) } : l)));
    else setLines((ls) => [...ls, { key: seq.current++, productId: p?.id ?? null, name, qty: "1", price: p ? priceText(p) : "" }]);
    setQuery("");
  };
  const onCode = (code: string) => {
    const found = products.find((p) => p.sku === code);
    if (found) { add(found); notify("ok", `أُضيف ${found.name}`); return; }
    if (lines.some((l) => l.barcode === code)) return;
    setLines((ls) => [...ls, { key: seq.current++, productId: null, name: "", qty: "1", price: "", barcode: code }]);
    setCheckout(true);
    notify("ok", "صنف جديد. اكتب اسمه وسعره مرة واحدة، وفي المرة القادمة يُعرف وحده.");
  };
  async function startScan() {
    if (isNativeApp()) {
      try { const code = await scanNative(); if (code) onCode(code); } catch (e) { notify("err", errText(e)); }
    } else if (browserCanScan()) setWebScan(true);
    else setManualCode("");
  }
  const edit = (key: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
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
    cart = lines.map((l) => ({ productId: l.productId, name: l.name, barcode: l.barcode ?? null, qtyMilli: parseMinor(l.qty || "0", 3), unitMinor: parseMinor(l.price || "0", ctx.decimals) }));
    total = cartTotal(cart);
  } catch (e) { parseError = errText(e); }
  const count = lines.length;

  async function finish() {
    if (parseError) return notify("err", parseError);
    setBusy(true);
    try {
      let contactId: string | null = personId || null;
      if (credit && !contactId && newPerson.trim()) contactId = await addContact(supabase, ctx, newPerson, sales ? "customer" : "supplier", newPhone);
      const paid = credit ? parseMinor(paidNow || "0", ctx.decimals) : total;
      const done = await recordTrade(supabase, ctx, kind, cart, paid, credit ? contactId : null);
      notify("ok", sales ? "تم البيع" : "تم الشراء");
      setLines([]); setCredit(false); setPersonId(""); setNewPerson(""); setNewPhone(""); setPaidNow(""); setCheckout(false);
      void load();
      onDone();
      openReceipt(done.invoiceId, true);
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }

  return (
    <div className="pt-4">
      <div className="flex gap-2">
        <input className="field" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={sales ? "ابحث عن صنف أو اكتب اسماً جديداً" : "اسم الصنف الذي اشتريته"} />
        <button onClick={() => void startScan()} className="btn btn-night !px-3" aria-label="مسح الباركود بالكاميرا"><Camera className="h-5 w-5" /></button>
      </div>
      {manualCode !== null && (
        <div className="mt-2 flex gap-2">
          <input className="field num" inputMode="numeric" autoFocus value={manualCode} onChange={(e) => setManualCode(e.target.value)} placeholder="الكاميرا غير متاحة هنا: اكتب رقم الباركود" />
          <button onClick={() => { if (manualCode.trim()) onCode(manualCode.trim()); setManualCode(null); }} className="btn btn-primary">إضافة</button>
        </div>
      )}
      {webScan && <WebScanner onCode={(c) => { setWebScan(false); onCode(c); }} onClose={() => setWebScan(false)} onError={(m) => { setWebScan(false); notify("err", m); setManualCode(""); }} />}

      <div className="mt-3"><CategoryChips cats={cats} value={cat} onChange={setCat} withNone={products.some((p) => !p.category)} /></div>
      <div className="mt-3 grid grid-cols-3 gap-2.5">
        {q && !exact && (
          <button onClick={() => add(null)} className="tile flex min-h-[104px] flex-col items-center justify-center gap-1 border-dashed !border-[var(--primary)] p-2 text-center">
            <Plus className="h-6 w-6 text-[#8a5a00]" />
            <span className="line-clamp-2 text-[13px] font-semibold">{query.trim()}</span>
            <span className="text-[11px] text-[var(--muted)]">صنف جديد</span>
          </button>
        )}
        {shown.map((p) => {
          const c = inCart(p.id);
          return (
            <button key={p.id} onClick={() => add(p)} className={`tile relative flex min-h-[104px] flex-col items-center gap-1.5 p-2 pt-3 text-center ${c ? "!border-[var(--night)] ring-1 ring-[var(--night)]" : ""}`}>
              {c && <span className="num absolute -top-2 -left-2 grid h-6 min-w-6 place-items-center rounded-full bg-[var(--primary)] px-1.5 text-xs font-bold text-[var(--on-primary)]">{c.qty}</span>}
              <Initial name={p.name} size={36} />
              <span className="line-clamp-2 text-[13px] font-semibold leading-5">{p.name}</span>
              <span className="num mt-auto text-xs text-[var(--muted)]">{priceOf(p) > 0n ? fmt(ctx, priceOf(p)) : "بلا سعر"}</span>
            </button>
          );
        })}
      </div>
      {!products.length && !q && (
        <p className="mt-6 text-center text-[15px] leading-7 text-[var(--muted)]">
          {sales ? "لا أصناف بعد. اكتب اسم أول صنف تبيعه، أو امسح الباركود." : "اكتب اسم الصنف الذي اشتريته، أو امسح الباركود."}
        </p>
      )}

      {count > 0 && !checkout && (
        <div className="fixed inset-x-0 bottom-[84px] z-30 px-4">
          <button onClick={() => setCheckout(true)} className="mx-auto flex w-full max-w-xl items-center gap-3 rounded-2xl bg-[var(--night)] px-4 py-3 text-white shadow-lg">
            <span className="num grid h-8 min-w-8 place-items-center rounded-lg bg-[var(--primary)] px-2 font-bold text-[var(--on-primary)]">{count}</span>
            <Money ctx={ctx} value={total} className="text-lg font-bold" />
            <span className="ms-auto font-semibold">{sales ? "متابعة البيع" : "متابعة الشراء"}</span>
          </button>
        </div>
      )}

      {checkout && (
        <Sheet title={sales ? "فاتورة بيع" : "فاتورة شراء"} onClose={() => setCheckout(false)}>
          <div className="space-y-2">
            {lines.map((l) => (
              <div key={l.key} className="tile p-3">
                <div className="flex items-center gap-2">
                  {l.productId ? <span className="flex-1 truncate font-semibold">{l.name}</span>
                    : <input className={`field flex-1 ${l.name ? "" : "!border-[var(--primary)]"}`} value={l.name} placeholder={l.barcode ? `اسم الصنف (${l.barcode})` : "اسم الصنف"} onChange={(e) => edit(l.key, { name: e.target.value })} />}
                  <button onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="p-2 text-[var(--muted)]" aria-label={`حذف ${l.name || "الصنف"}`}><Trash2 className="h-4 w-4" /></button>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <div className="flex items-center rounded-xl border border-[var(--line)] bg-white">
                    <button onClick={() => step(l.key, -1000n)} className="grid h-11 w-10 place-items-center" aria-label="إنقاص"><Minus className="h-4 w-4" /></button>
                    <input className="num h-11 w-14 bg-transparent text-center text-base outline-none" inputMode="decimal" value={l.qty} onChange={(e) => edit(l.key, { qty: e.target.value })} aria-label="العدد" />
                    <button onClick={() => step(l.key, 1000n)} className="grid h-11 w-10 place-items-center" aria-label="زيادة"><Plus className="h-4 w-4" /></button>
                  </div>
                  <span className="text-[var(--muted)]">×</span>
                  <input className={`field num flex-1 ${l.price ? "" : "!border-[var(--primary)]"}`} inputMode="decimal" value={l.price} placeholder={sales ? "سعر البيع" : "سعر الشراء"} onChange={(e) => edit(l.key, { price: e.target.value })} aria-label="السعر" />
                </div>
              </div>
            ))}
          </div>

          <div className="my-4 flex items-baseline justify-between px-1">
            <span className="font-semibold">المجموع</span>
            <Money ctx={ctx} value={total} className="text-3xl font-bold" />
          </div>

          <div className="seg">
            <button aria-pressed={!credit} onClick={() => setCredit(false)}>{sales ? "قبضت المبلغ كاملاً" : "دفعت المبلغ كاملاً"}</button>
            <button aria-pressed={credit} onClick={() => setCredit(true)}>دَين</button>
          </div>
          {credit && (
            <div className="mt-3 space-y-2">
              <select className="field" value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label={sales ? "الزبون" : "المورد"}>
                <option value="">{sales ? "اختر الزبون، أو أضف اسماً جديداً تحت" : "اختر المورد، أو أضف اسماً جديداً تحت"}</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              {!personId && (
                <div className="grid grid-cols-2 gap-2">
                  <input className="field" value={newPerson} onChange={(e) => setNewPerson(e.target.value)} placeholder={sales ? "اسم زبون جديد" : "اسم مورد جديد"} />
                  <input className="field num" inputMode="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} placeholder="الهاتف (للتذكير)" />
                </div>
              )}
              <input className="field num" inputMode="decimal" value={paidNow} onChange={(e) => setPaidNow(e.target.value)} placeholder={sales ? "قبضت منه الآن (اختياري)" : "دفعت له الآن (اختياري)"} />
            </div>
          )}
          <button onClick={() => void finish()} disabled={busy || total <= 0n} className="btn btn-primary mt-4 w-full !min-h-12 text-base">
            {busy ? "جارِ الحفظ…" : sales ? "إتمام البيع" : "إتمام الشراء"}
          </button>
        </Sheet>
      )}
    </div>
  );
}

/* ================= مصروف ================= */
const EXPENSES: Array<{ label: string; icon: typeof Home }> = [
  { label: "إيجار", icon: Home }, { label: "كهرباء وماء", icon: Zap }, { label: "رواتب", icon: Users },
  { label: "نقل", icon: Truck }, { label: "صيانة", icon: Wrench }, { label: "أخرى", icon: MoreHorizontal },
];

export function ExpenseScreen({ ctx, notify, onDone }: Base & { onDone: () => void }) {
  const [what, setWhat] = useState(EXPENSES[0].label);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  async function finish() {
    setBusy(true);
    try {
      const v = parseMinor(amount || "0", ctx.decimals);
      await recordExpense(supabase, ctx, v, what, note);
      notify("ok", `تم تسجيل المصروف: ${what} ${fmt(ctx, v)} ${ctx.currency}`);
      setAmount(""); setNote("");
      onDone();
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }
  return (
    <div className="space-y-4 pt-4">
      <div className="grid grid-cols-3 gap-2.5">
        {EXPENSES.map(({ label, icon: Icon }) => (
          <button key={label} onClick={() => setWhat(label)} aria-pressed={what === label}
            className={`tile flex flex-col items-center gap-1.5 py-3 text-[13px] font-semibold ${what === label ? "is-on" : ""}`}>
            <Icon className="h-5 w-5" />{label}
          </button>
        ))}
      </div>
      <div className="tile p-4">
        <label className="mb-1 block text-sm text-[var(--muted)]" htmlFor="exp-amount">المبلغ ({ctx.currency})</label>
        <input id="exp-amount" className="field num !min-h-14 !text-2xl font-bold" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
        <input className="field mt-2" value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة (اختياري)" />
        <button onClick={() => void finish()} disabled={busy || !amount.trim()} className="btn btn-primary mt-3 w-full !min-h-12 text-base">{busy ? "جارِ الحفظ…" : "تسجيل المصروف"}</button>
      </div>
    </div>
  );
}

/* ================= الديون ================= */
export function DebtsScreen({ ctx, notify, onDone }: Base & { onDone: () => void }) {
  const [side, setSide] = useState<"receivable" | "payable">("receivable");
  const [rows, setRows] = useState<Balance[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setRows(await listBalances(supabase, ctx)); } catch (e) { notify("err", errText(e)); }
  }, [ctx, notify]);
  useEffect(() => { void load(); }, [load]);

  const shown = rows.filter((r) => r.side === side);
  const sum = shown.reduce((t, r) => t + r.amount, 0n);
  const dial = dialCodeFor(ctx.currency);

  async function settle(b: Balance) {
    setBusy(true);
    try {
      const v = parseMinor(amount || "0", ctx.decimals);
      await settleBalance(supabase, ctx, b, v);
      notify("ok", b.side === "receivable" ? `تم القبض من ${b.name}` : `تم الدفع إلى ${b.name}`);
      setOpen(null); setAmount("");
      await load();
      onDone();
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }
  function remind(b: Balance) {
    const text = debtReminderText({ name: b.name, shop: ctx.orgName, amount: b.amount, currency: ctx.currency, decimals: ctx.decimals });
    openExternal(whatsappLink(normalizePhone(b.phone, dial), text));
  }

  return (
    <div className="space-y-3 pt-4">
      <div className="seg">
        <button aria-pressed={side === "receivable"} onClick={() => { setSide("receivable"); setOpen(null); }}>لي عند الناس</button>
        <button aria-pressed={side === "payable"} onClick={() => { setSide("payable"); setOpen(null); }}>عليّ للناس</button>
      </div>
      <div className="flex items-baseline justify-between px-1">
        <span className="text-sm text-[var(--muted)]">{shown.length} {side === "receivable" ? "زبون" : "مورد"}</span>
        <Money ctx={ctx} value={sum} className={`text-2xl font-bold ${side === "receivable" ? "text-[#8a5a00]" : "text-[var(--pome)]"}`} />
      </div>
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
              </span>
              <Money ctx={ctx} value={b.amount} className="font-bold" />
            </button>
            {isOpen && (
              <div className="space-y-2 border-t border-[var(--line)] p-3">
                <div className="flex gap-2">
                  <input className="field num flex-1" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="المبلغ" />
                  <button onClick={() => void settle(b)} disabled={busy} className={`btn ${b.side === "receivable" ? "btn-mint" : "btn-pome"}`}>
                    {busy ? "…" : b.side === "receivable" ? "قبضت" : "دفعت"}
                  </button>
                </div>
                <div className="flex gap-2">
                  {b.side === "receivable" && (
                    <button onClick={() => remind(b)} className="btn btn-soft flex-1">
                      <svg viewBox="0 0 24 24" className="h-4 w-4 fill-[#1f9d6b]" aria-hidden><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .1-3.3-.8-2.8-1.1-4.5-4-4.6-4.2-.1-.2-1.1-1.5-1.1-2.8 0-1.3.7-2 1-2.3.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.4 0 .5l-.4.6-.4.4c-.1.2-.3.3-.1.6.2.3.8 1.4 1.8 2.2 1.2 1 2.2 1.4 2.5 1.5.3.2.5.1.7-.1l.9-1.1c.2-.3.4-.2.7-.1l2 .9c.3.1.5.2.5.3.1.2.1.7-.1 1.2Z"/></svg>
                      تذكير بواتساب
                    </button>
                  )}
                  {b.phone && <button onClick={() => openExternal(`tel:${b.phone}`)} className="btn btn-soft" aria-label={`اتصال بـ ${b.name}`}><Phone className="h-4 w-4" /></button>}
                </div>
              </div>
            )}
          </div>
        );
      }) : <p className="py-8 text-center text-[var(--muted)]">{side === "receivable" ? "لا أحد مدين لك الآن." : "لست مديناً لأحد الآن."}</p>}
    </div>
  );
}

/* ================= الإيصال ================= */
export function ReceiptView({ ctx, receipt, fresh, onClose, notify }: Base & { receipt: Receipt; fresh: boolean; onClose: () => void }) {
  const d = new Date(receipt.createdAt);
  const phone = normalizePhone(receipt.partyPhone, dialCodeFor(ctx.currency));
  const text = receiptText(receipt, ctx.orgName, ctx.decimals);
  const debt = receipt.total - receipt.paid;
  return (
    <Sheet title={receipt.kind === "sales" ? "إيصال البيع" : "إيصال الشراء"} onClose={onClose}>
      <div className={`paper print-area mx-1 mb-6 px-5 pb-6 pt-5 ${fresh ? "printing" : ""}`}>
        <div className="text-center">
          <div className="text-xl font-bold">{ctx.orgName}</div>
          <div className="mt-1 text-sm text-[var(--muted)]">{receipt.kind === "sales" ? "فاتورة بيع" : "فاتورة شراء"} <span className="num">{receipt.number}</span></div>
          <div className="mt-1 text-sm">{arabicDate(d)} <span className="num ms-1">{clock(d)}</span></div>
          {receipt.partyName && <div className="mt-1 text-sm">{receipt.kind === "sales" ? "الزبون" : "المورد"}: <b>{receipt.partyName}</b></div>}
        </div>
        <div className="rule my-3" />
        <table className="w-full text-[14px]">
          <thead><tr className="text-xs text-[var(--muted)]"><th className="pb-1 text-start font-medium">الصنف</th><th className="pb-1 font-medium">العدد</th><th className="pb-1 font-medium">السعر</th><th className="pb-1 text-end font-medium">المبلغ</th></tr></thead>
          <tbody>
            {receipt.lines.map((l, i) => (
              <tr key={i} className="align-top">
                <td className="py-1 pe-2 font-semibold">{l.name}</td>
                <td className="num py-1 text-center">{qtyText(l.qtyMilli)}</td>
                <td className="num py-1 text-center">{fmt(ctx, l.unitMinor)}</td>
                <td className="num py-1 text-end font-semibold">{fmt(ctx, lineTotal(l))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="rule my-3" />
        <div className="flex items-baseline justify-between"><span className="font-bold">المجموع</span><Money ctx={ctx} value={receipt.total} className="text-2xl font-bold" /></div>
        {debt > 0n && (
          <>
            <div className="mt-1 flex justify-between text-sm"><span>المدفوع</span><Money ctx={ctx} value={receipt.paid} /></div>
            <div className="mt-1 flex justify-between text-sm font-semibold text-[#8a5a00]"><span>الباقي دَين</span><Money ctx={ctx} value={debt} /></div>
          </>
        )}
        <p className="mt-4 text-center text-sm text-[var(--muted)]">{receipt.kind === "sales" ? "شكراً لزيارتكم" : "شكراً لتعاملكم"}</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button className="btn btn-night" onClick={() => void shareText("إيصال", text).catch((e) => notify("err", errText(e)))}><Share2 className="h-4 w-4" />مشاركة</button>
        {phone ? (
          <button className="btn btn-mint" onClick={() => openExternal(whatsappLink(phone, text))}>واتساب {receipt.kind === "sales" ? "للزبون" : "للمورد"}</button>
        ) : !isNative() ? (
          <button className="btn btn-soft" onClick={() => window.print()}><Printer className="h-4 w-4" />طباعة</button>
        ) : (
          <button className="btn btn-soft" onClick={onClose}>تم</button>
        )}
      </div>
      {isNative() && <p className="mt-3 text-center text-xs leading-5 text-[var(--muted)]">للطباعة على طابعة حرارية: «مشاركة» ثم اختر تطبيق الطابعة.</p>}
    </Sheet>
  );
}

/* ================= ماسح المتصفح ================= */
type Detector = { detect: (src: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>> };

function WebScanner({ onCode, onClose, onError }: { onCode: (code: string) => void; onClose: () => void; onError: (msg: string) => void }) {
  const video = useRef<HTMLVideoElement | null>(null);
  const handlers = useRef({ onCode, onError });
  useEffect(() => { handlers.current = { onCode, onError }; }, [onCode, onError]);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (stop || !video.current) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.current.srcObject = stream;
        await video.current.play();
        const Ctor = (window as unknown as { BarcodeDetector: new () => Detector }).BarcodeDetector;
        const detector = new Ctor();
        while (!stop) {
          const found = await detector.detect(video.current).catch(() => []);
          const code = found.find((f) => f.rawValue)?.rawValue?.trim();
          if (code) { handlers.current.onCode(code); return; }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch {
        if (!stop) handlers.current.onError("تعذر فتح الكاميرا. اسمح للتطبيق باستخدامها، أو اكتب رقم الباركود.");
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      <video ref={video} className="h-full w-full object-cover" playsInline muted />
      <div className="pointer-events-none absolute inset-x-10 top-1/3 h-40 rounded-3xl border-4 border-[var(--primary)]" />
      <button onClick={onClose} className="absolute top-5 left-5 rounded-full bg-white/90 p-3" aria-label="إغلاق"><X className="h-6 w-6" /></button>
      <p className="absolute inset-x-0 bottom-10 text-center text-lg font-bold text-white">وجّه الكاميرا إلى الباركود</p>
    </div>
  );
}
