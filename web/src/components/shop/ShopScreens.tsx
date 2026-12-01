"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Camera, Minus, Phone, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { browserCanScan, isNativeApp, scanNative } from "@/lib/scanner";
import { supabase } from "@/lib/supabase";
import { formatMinor, parseMinor } from "@/lib/money";
import {
  addContact, cartTotal, listBalances, listContacts, listProducts, loadToday, recordExpense, recordTrade, settleBalance,
  type Balance, type CartLine, type ShopContact, type ShopContext, type ShopProduct, type TodayFigures,
} from "@/lib/shop";

export type Notify = (type: "ok" | "err", text: string) => void;
type Props = { ctx: ShopContext; notify: Notify; onDone?: () => void };

const btn = "rounded-2xl px-5 py-4 text-lg font-bold active:scale-[0.98] transition disabled:opacity-50";
const input = "w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-lg text-slate-900 outline-none focus:border-emerald-500";

function money(ctx: ShopContext, v: bigint | string) {
  return `${formatMinor(typeof v === "string" ? BigInt(v) : v, ctx.decimals)} ${ctx.currency}`;
}

function errText(e: unknown) {
  return e instanceof Error ? e.message : "حدث خطأ";
}

/* ---------------- اليوم ---------------- */
export function TodayScreen({ ctx, notify }: Props) {
  const [data, setData] = useState<TodayFigures | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try { setData(await loadToday(supabase, ctx)); } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }, [ctx, notify]);
  useEffect(() => { void load(); }, [load]);

  const card = (title: string, value: string, hint: string, tone: string) => (
    <div className={`rounded-3xl p-5 ${tone}`}>
      <div className="text-base opacity-80">{title}</div>
      <div className="mt-1 text-3xl font-extrabold tracking-tight" dir="ltr">{value}</div>
      <div className="mt-1 text-sm opacity-70">{hint}</div>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-extrabold text-slate-900">اليوم</h2>
        <button onClick={() => void load()} disabled={busy} className="rounded-full bg-slate-100 p-3 text-slate-700" aria-label="تحديث">
          <RefreshCw className={`h-5 w-5 ${busy ? "animate-spin" : ""}`} />
        </button>
      </div>
      {data ? (
        <>
          {card("بعت اليوم", money(ctx, data.salesToday), `${data.salesCount} عملية بيع`, "bg-emerald-600 text-white")}
          {card("في الصندوق الآن", money(ctx, data.cash), "النقد المسجل في المحل", "bg-slate-900 text-white")}
          <div className="grid grid-cols-2 gap-3">
            {card("لي عند الناس", money(ctx, data.owedToMe), "ديون الزبائن", "bg-amber-100 text-amber-950")}
            {card("عليّ للناس", money(ctx, data.iOwe), "ديون الموردين", "bg-rose-100 text-rose-950")}
          </div>
          <div className="rounded-3xl bg-white p-5 shadow-sm">
            <div className="text-lg font-bold text-slate-900">أصناف قاربت على النفاد</div>
            {data.lowStock.length ? (
              <ul className="mt-2 divide-y divide-slate-100">
                {data.lowStock.map((p) => (
                  <li key={p.name} className="flex justify-between py-2 text-base">
                    <span>{p.name}</span>
                    <span className="font-bold text-rose-600">{formatMinor(p.qtyMilli, 3).replace(/\.?0+$/, "")}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-2 text-slate-500">لا شيء ينقص الآن.</p>}
          </div>
        </>
      ) : <p className="text-slate-500">جارِ التحميل…</p>}
    </div>
  );
}

/* ---------------- بعت / اشتريت ---------------- */
type DraftLine = { key: number; productId: string | null; name: string; qty: string; price: string; barcode?: string };

export function TradeScreen({ ctx, notify, kind, onDone }: Props & { kind: "sales" | "purchase" }) {
  const sales = kind === "sales";
  const [products, setProducts] = useState<ShopProduct[]>([]);
  const [people, setPeople] = useState<ShopContact[]>([]);
  const [query, setQuery] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [onCredit, setOnCredit] = useState(false);
  const [personId, setPersonId] = useState("");
  const [newPerson, setNewPerson] = useState("");
  const [paidNow, setPaidNow] = useState("0");
  const [busy, setBusy] = useState(false);
  const [seq, setSeq] = useState(1);

  const load = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([listProducts(supabase, ctx), listContacts(supabase, ctx, sales ? "customer" : "supplier")]);
      setProducts(p); setPeople(c);
    } catch (e) { notify("err", errText(e)); }
  }, [ctx, notify, sales]);
  useEffect(() => { void load(); }, [load]);

  const q = query.trim().toLowerCase();
  const matches = useMemo(() => (q ? products.filter((p) => p.name.toLowerCase().includes(q)) : products).slice(0, 12), [products, q]);
  const exact = products.some((p) => p.name.trim().toLowerCase() === q);

  const priceOf = (p: ShopProduct) => {
    const v = BigInt(sales ? p.price_minor : p.cost_minor);
    return v > 0n ? formatMinor(v, ctx.decimals).replace(/,/g, "") : "";
  };
  const add = (p: ShopProduct | null) => {
    const name = p ? p.name : query.trim();
    if (!name) return;
    const existing = p ? lines.find((l) => l.productId === p.id) : undefined;
    if (existing) {
      setLines((ls) => ls.map((l) => (l.key === existing.key ? { ...l, qty: String(Number(l.qty || "0") + 1) } : l)));
    } else {
      setLines((ls) => [...ls, { key: seq, productId: p?.id ?? null, name, qty: "1", price: p ? priceOf(p) : "" }]);
      setSeq((n) => n + 1);
    }
    setQuery("");
  };
  const [webScan, setWebScan] = useState(false);
  const [manualCode, setManualCode] = useState<string | null>(null);
  const onCode = (code: string) => {
    const found = products.find((p) => p.sku === code);
    if (found) { add(found); notify("ok", `أُضيف: ${found.name}`); return; }
    if (lines.some((l) => l.barcode === code)) return;
    setLines((ls) => [...ls, { key: seq, productId: null, name: "", qty: "1", price: "", barcode: code }]);
    setSeq((n) => n + 1);
    notify("ok", "صنف جديد: اكتب اسمه وسعره مرة واحدة، وفي المرة القادمة يُعرف وحده.");
  };
  async function startScan() {
    if (isNativeApp()) {
      try { const code = await scanNative(); if (code) onCode(code); } catch (e) { notify("err", errText(e)); }
    } else if (browserCanScan()) setWebScan(true);
    else setManualCode("");
  }
  const edit = (key: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const step = (key: number, d: number) => setLines((ls) => ls.map((l) => {
    if (l.key !== key) return l;
    const n = Math.max(1, (Number(l.qty) || 0) + d);
    return { ...l, qty: String(n) };
  }));

  let total = 0n;
  let cart: CartLine[] = [];
  let parseError = "";
  try {
    cart = lines.map((l) => ({ productId: l.productId, name: l.name, barcode: l.barcode ?? null, qtyMilli: parseMinor(l.qty || "0", 3), unitMinor: parseMinor(l.price || "0", ctx.decimals) }));
    total = cartTotal(cart);
  } catch (e) { parseError = errText(e); }

  async function finish() {
    if (parseError) return notify("err", parseError);
    setBusy(true);
    try {
      let contactId: string | null = personId || null;
      if (onCredit && !contactId && newPerson.trim()) contactId = await addContact(supabase, ctx, newPerson, sales ? "customer" : "supplier", "");
      const paid = onCredit ? parseMinor(paidNow || "0", ctx.decimals) : total;
      await recordTrade(supabase, ctx, kind, cart, paid, onCredit ? contactId : null);
      notify("ok", sales ? `تم البيع ✓ ${money(ctx, total)}` : `تم الشراء ✓ ${money(ctx, total)}`);
      setLines([]); setOnCredit(false); setPersonId(""); setNewPerson(""); setPaidNow("0");
      void load();
      onDone?.();
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-extrabold text-slate-900">{sales ? "بعت" : "اشتريت"}</h2>

      <div className="rounded-3xl bg-white p-4 shadow-sm">
        <div className="flex gap-2">
          <input className={input} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="اكتب اسم الصنف" />
          <button onClick={() => void startScan()} className="shrink-0 rounded-2xl bg-slate-900 px-4 text-white" aria-label="مسح الباركود"><Camera className="h-6 w-6" /></button>
        </div>
        {manualCode !== null && (
          <div className="mt-3 flex gap-2">
            <input className={input} inputMode="numeric" autoFocus value={manualCode} onChange={(e) => setManualCode(e.target.value)} placeholder="الكاميرا غير متاحة هنا: اكتب رقم الباركود" />
            <button onClick={() => { if (manualCode.trim()) onCode(manualCode.trim()); setManualCode(null); }} className="shrink-0 rounded-2xl bg-emerald-600 px-4 font-bold text-white">إضافة</button>
          </div>
        )}
        {webScan && <WebScanner onCode={(c) => { setWebScan(false); onCode(c); }} onClose={() => setWebScan(false)} onError={(m) => { setWebScan(false); notify("err", m); setManualCode(""); }} />}
        <div className="mt-3 flex flex-wrap gap-2">
          {matches.map((p) => (
            <button key={p.id} onClick={() => add(p)} className="rounded-full bg-slate-100 px-4 py-2 text-base text-slate-800">
              {p.name}{BigInt(sales ? p.price_minor : p.cost_minor) > 0n ? ` · ${formatMinor(BigInt(sales ? p.price_minor : p.cost_minor), ctx.decimals)}` : ""}
            </button>
          ))}
          {q && !exact && (
            <button onClick={() => add(null)} className="rounded-full bg-emerald-100 px-4 py-2 text-base font-bold text-emerald-800">
              + صنف جديد «{query.trim()}»
            </button>
          )}
          {!products.length && !q && <span className="text-slate-500">اكتب اسم أول صنف لإضافته.</span>}
        </div>
      </div>

      {lines.length > 0 && (
        <div className="space-y-2">
          {lines.map((l) => (
            <div key={l.key} className="rounded-3xl bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                {l.productId ? <span className="text-lg font-bold text-slate-900">{l.name}</span>
                  : <input className={`${input} me-2 ${l.name ? "" : "border-amber-400"}`} value={l.name} placeholder={l.barcode ? `اسم الصنف (${l.barcode})` : "اسم الصنف"} onChange={(e) => edit(l.key, { name: e.target.value })} />}
                <button onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="p-2 text-slate-400" aria-label="حذف"><Trash2 className="h-5 w-5" /></button>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-3">
                <div>
                  <div className="mb-1 text-sm text-slate-500">العدد</div>
                  <div className="flex items-center gap-2">
                    <button onClick={() => step(l.key, -1)} className="rounded-xl bg-slate-100 p-3"><Minus className="h-5 w-5" /></button>
                    <input className={`${input} text-center`} inputMode="decimal" value={l.qty} onChange={(e) => edit(l.key, { qty: e.target.value })} />
                    <button onClick={() => step(l.key, 1)} className="rounded-xl bg-slate-100 p-3"><Plus className="h-5 w-5" /></button>
                  </div>
                </div>
                <div>
                  <div className="mb-1 text-sm text-slate-500">{sales ? "سعر البيع" : "سعر الشراء"} ({ctx.currency})</div>
                  <input className={`${input} ${l.price ? "" : "border-amber-400"}`} inputMode="decimal" value={l.price} placeholder="السعر" onChange={(e) => edit(l.key, { price: e.target.value })} />
                </div>
              </div>
            </div>
          ))}

          <div className="rounded-3xl bg-white p-4 shadow-sm">
            <div className="flex items-baseline justify-between">
              <span className="text-lg text-slate-600">المجموع</span>
              <span className="text-3xl font-extrabold text-slate-900" dir="ltr">{money(ctx, total)}</span>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button onClick={() => setOnCredit(false)} className={`${btn} ${!onCredit ? "bg-emerald-600 text-white" : "bg-slate-100 text-slate-700"}`}>{sales ? "قبضت كامل المبلغ" : "دفعت كامل المبلغ"}</button>
              <button onClick={() => setOnCredit(true)} className={`${btn} ${onCredit ? "bg-amber-500 text-white" : "bg-slate-100 text-slate-700"}`}>دَين</button>
            </div>
            {onCredit && (
              <div className="mt-4 space-y-3">
                <select className={input} value={personId} onChange={(e) => setPersonId(e.target.value)}>
                  <option value="">{sales ? "اختر الزبون…" : "اختر المورد…"}</option>
                  {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                {!personId && <input className={input} value={newPerson} onChange={(e) => setNewPerson(e.target.value)} placeholder={sales ? "أو اكتب اسم زبون جديد" : "أو اكتب اسم مورد جديد"} />}
                <div>
                  <div className="mb-1 text-sm text-slate-500">{sales ? "قبضت منه الآن (اختياري)" : "دفعت له الآن (اختياري)"}</div>
                  <input className={input} inputMode="decimal" value={paidNow} onChange={(e) => setPaidNow(e.target.value)} />
                </div>
              </div>
            )}
            <button onClick={() => void finish()} disabled={busy || total <= 0n} className={`${btn} mt-4 w-full bg-slate-900 text-white`}>
              {busy ? "جارِ الحفظ…" : "تم ✓"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------- صرفت ---------------- */
const EXPENSES = ["إيجار", "كهرباء وماء", "رواتب", "نقل", "صيانة", "أخرى"];

export function ExpenseScreen({ ctx, notify, onDone }: Props) {
  const [what, setWhat] = useState(EXPENSES[0]);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  async function finish() {
    setBusy(true);
    try {
      const v = parseMinor(amount || "0", ctx.decimals);
      await recordExpense(supabase, ctx, v, what, note);
      notify("ok", `تم تسجيل ${what} ✓ ${money(ctx, v)}`);
      setAmount(""); setNote("");
      onDone?.();
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }
  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-extrabold text-slate-900">صرفت</h2>
      <div className="rounded-3xl bg-white p-4 shadow-sm">
        <div className="mb-2 text-base text-slate-600">على ماذا؟</div>
        <div className="grid grid-cols-3 gap-2">
          {EXPENSES.map((x) => (
            <button key={x} onClick={() => setWhat(x)} className={`rounded-2xl px-3 py-3 text-base font-bold ${what === x ? "bg-rose-600 text-white" : "bg-slate-100 text-slate-700"}`}>{x}</button>
          ))}
        </div>
        <div className="mt-4 mb-1 text-base text-slate-600">المبلغ ({ctx.currency})</div>
        <input className={input} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" />
        <input className={`${input} mt-3`} value={note} onChange={(e) => setNote(e.target.value)} placeholder="ملاحظة (اختياري)" />
        <button onClick={() => void finish()} disabled={busy || !amount.trim()} className={`${btn} mt-4 w-full bg-slate-900 text-white`}>{busy ? "جارِ الحفظ…" : "تم ✓"}</button>
      </div>
    </div>
  );
}

/* ---------------- الديون ---------------- */
export function DebtsScreen({ ctx, notify, onDone }: Props) {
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

  async function settle(b: Balance) {
    setBusy(true);
    try {
      const v = parseMinor(amount || "0", ctx.decimals);
      await settleBalance(supabase, ctx, b, v);
      notify("ok", `${b.side === "receivable" ? "قبضت من" : "دفعت إلى"} ${b.name} ✓ ${money(ctx, v)}`);
      setOpen(null); setAmount("");
      await load();
      onDone?.();
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }

  return (
    <div className="space-y-4">
      <h2 className="text-2xl font-extrabold text-slate-900">الديون</h2>
      <div className="grid grid-cols-2 gap-2">
        <button onClick={() => setSide("receivable")} className={`${btn} ${side === "receivable" ? "bg-amber-500 text-white" : "bg-slate-100 text-slate-700"}`}>لي عند الناس</button>
        <button onClick={() => setSide("payable")} className={`${btn} ${side === "payable" ? "bg-rose-600 text-white" : "bg-slate-100 text-slate-700"}`}>عليّ للناس</button>
      </div>
      <div className="rounded-3xl bg-white p-4 shadow-sm">
        <div className="flex justify-between text-lg"><span className="text-slate-600">المجموع</span><span className="font-extrabold" dir="ltr">{money(ctx, sum)}</span></div>
      </div>
      {shown.length ? shown.map((b) => (
        <div key={`${b.side}-${b.contactId}`} className="rounded-3xl bg-white p-4 shadow-sm">
          <button className="flex w-full items-center justify-between text-right" onClick={() => { setOpen(open === b.contactId ? null : b.contactId); setAmount(formatMinor(b.amount, ctx.decimals).replace(/,/g, "")); }}>
            <span className="text-lg font-bold text-slate-900">{b.name}</span>
            <span className="text-lg font-extrabold text-slate-900" dir="ltr">{money(ctx, b.amount)}</span>
          </button>
          {b.phone && <a href={`tel:${b.phone}`} className="mt-1 inline-flex items-center gap-1 text-sm text-emerald-700"><Phone className="h-4 w-4" />{b.phone}</a>}
          {open === b.contactId && (
            <div className="mt-3 space-y-2">
              <input className={input} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              <button onClick={() => void settle(b)} disabled={busy} className={`${btn} w-full ${b.side === "receivable" ? "bg-amber-500" : "bg-rose-600"} text-white`}>
                {busy ? "جارِ الحفظ…" : b.side === "receivable" ? "قبضت ✓" : "دفعت ✓"}
              </button>
            </div>
          )}
        </div>
      )) : <p className="text-center text-slate-500">لا توجد ديون هنا.</p>}
    </div>
  );
}

/* ---------------- ماسح المتصفح ---------------- */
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
      <div className="pointer-events-none absolute inset-x-10 top-1/3 h-40 rounded-3xl border-4 border-white/80" />
      <button onClick={onClose} className="absolute top-5 left-5 rounded-full bg-white/90 p-3" aria-label="إغلاق"><X className="h-6 w-6" /></button>
      <p className="absolute inset-x-0 bottom-10 text-center text-lg font-bold text-white">وجّه الكاميرا إلى الباركود</p>
    </div>
  );
}
