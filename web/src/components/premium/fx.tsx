"use client";
// التسعير المزدوج في الواجهة: سعر الصرف لكل منظمة محفوظ على الجهاز (localStorage «sama-fx:<orgId>»)،
// ومتزامن بين المكونات عبر حدث النافذة «sama-fx» وحدث storage بين التبويبات.
// القيم المخزنة والمرسلة للقاعدة تبقى بعملة المحل وحدها؛ هنا العرض والتحويل الدقيق للإدخال فقط.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { supabase } from "@/lib/supabase";
import { formatMinor, parseMinor } from "@/lib/money";
import {
  convertMinor, decimalsOf, FX_DEFAULT_LOCAL, FX_LOCALS, formatRate, fxStorageKey, normalizeRate, otherCurrency, parseFxSetting, parseRate,
  type DecimalsMap, type FxSetting,
} from "@/lib/fx";
import { getListPriceStep, listAllPricesInUsd, setListPriceStep, type ShopContext } from "@/lib/shop";
import { localizeErrorText } from "@/lib/rpc-errors";
import { Sheet } from "@/components/shop/ShopScreens";
import { useTr } from "./i18n";

export type FxCur = "shop" | "other";

const EVT = "sama-fx";
const FALLBACK: DecimalsMap = { USD: 2 };

/* ---------- التخزين ---------- */
const memory = new Map<string, string>(); // احتياط حين يُمنع localStorage (وضع التصفح الخاص).

function readRaw(key: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const v = window.localStorage.getItem(key);
    if (v !== null) return v;
  } catch { /* storage blocked */ }
  return memory.get(key) ?? null;
}

function writeRaw(key: string, value: string | null) {
  if (value === null) memory.delete(key); else memory.set(key, value);
  try {
    if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value);
  } catch { /* storage blocked: memory copy still syncs this tab */ }
  try { window.dispatchEvent(new CustomEvent(EVT, { detail: { key } })); } catch { /* no window */ }
}

function subscribe(cb: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(EVT, cb);
  window.addEventListener("storage", cb);
  return () => { window.removeEventListener(EVT, cb); window.removeEventListener("storage", cb); };
}

/* ---------- خانات العملات العشرية (تحميل واحد لكل الجلسة) ---------- */
let decimalsCache: DecimalsMap | null = null;
let decimalsLoad: Promise<DecimalsMap> | null = null;

function loadDecimals(): Promise<DecimalsMap> {
  if (decimalsCache) return Promise.resolve(decimalsCache);
  if (!decimalsLoad) {
    decimalsLoad = (async () => {
      const map: DecimalsMap = { ...FALLBACK };
      try {
        const { data, error } = await supabase.from("currencies").select("code,decimals");
        if (!error) {
          for (const row of (data ?? []) as Array<{ code: string; decimals: number | string | null }>) {
            const d = Number(row.decimals);
            if (row.code && Number.isSafeInteger(d) && d >= 0 && d <= 18) map[String(row.code).toUpperCase()] = d;
          }
          decimalsCache = map;
        } else decimalsLoad = null; // retry on next mount
      } catch { decimalsLoad = null; }
      return map;
    })();
  }
  return decimalsLoad;
}

/* ---------- مزامنة السعر مع الخادم (جدول exchange_rates المؤرخ، الترحيل 0054) ---------- */
const serverChecked = new Set<string>();

type ServerRate = { quote: string; rate: string; rate_date: string; source: string };

/** يجلب أحدث سعر نافذ لكل عملة مقابل الدولار؛ يعيد null إن لم تتوفر الدالة أو تعذر الاتصال. */
async function fetchServerRates(orgId: string): Promise<ServerRate[] | null> {
  try {
    const { data, error } = await supabase.rpc("get_exchange_rates", { p_org: orgId, p_base: "USD", p_date: null });
    if (error || !Array.isArray(data)) return null;
    return (data as ServerRate[]).filter((r) => r && typeof r.quote === "string" && typeof r.rate === "string");
  } catch { return null; }
}

/** سعر الصرف المحفوظ لهذه المنظمة، مع حفظه وحذفه، وخانات العملات العشرية. */
export function useFx(orgId: string) {
  const key = fxStorageKey(orgId || "_");
  const raw = useSyncExternalStore(subscribe, () => readRaw(key), () => null);
  const fx = useMemo<FxSetting | null>(() => parseFxSetting(raw), [raw]);
  const [decimals, setDecimals] = useState<DecimalsMap>(() => decimalsCache ?? FALLBACK);
  useEffect(() => {
    let live = true;
    void loadDecimals().then((m) => { if (live) setDecimals(m); });
    return () => { live = false; };
  }, []);
  // السعر المشترك على الخادم هو المرجع لكل أجهزة المنظمة؛ النسخة المحلية للعمل السريع ودون اتصال.
  useEffect(() => {
    if (!orgId || serverChecked.has(orgId)) return;
    serverChecked.add(orgId);
    void fetchServerRates(orgId).then((rates) => {
      if (!rates) return; // offline or an older database: keep the device's copy
      const current = parseFxSetting(readRaw(key));
      if (!rates.length) {
        // The shop has no shared rate yet, but this device has one (typed before rates were shared,
        // or while offline): share it now, so the other phones and the Android app get it too.
        // The server accepts it only from a role allowed to set rates; otherwise nothing changes.
        let rate = "";
        try { rate = current ? normalizeRate(current.rate) : ""; } catch { rate = ""; }
        if (current && rate) {
          const d = new Date();
          const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
          void supabase.rpc("set_exchange_rate", { p_org: orgId, p_base: "USD", p_quote: current.local, p_rate: rate, p_date: today, p_source: "manual" })
            .then(() => undefined, () => undefined);
        }
        return;
      }
      const pick = rates.find((r) => r.quote === current?.local) ?? rates.find((r) => r.quote === FX_DEFAULT_LOCAL) ?? rates[0];
      try {
        const rate = normalizeRate(pick.rate);
        if (!current || current.local !== pick.quote || normalizeRate(current.rate) !== rate) {
          writeRaw(key, JSON.stringify({ local: pick.quote, rate }));
        }
      } catch { /* a malformed server value is ignored */ }
    });
  }, [orgId, key]);

  /** يحفظ السعر على الجهاز فوراً ثم على الخادم ليصل لكل الأجهزة؛ يعيد «local» إن بقي على هذا الجهاز فقط. */
  const setFx = useCallback(async (next: FxSetting): Promise<"shared" | "local"> => {
    const local = next.local.toUpperCase();
    if (local === "USD") throw new Error("اختر عملة محلية غير الدولار");
    const rate = normalizeRate(next.rate);
    writeRaw(key, JSON.stringify({ local, rate }));
    if (!orgId) return "local";
    try {
      const d = new Date();
      const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const { error } = await supabase.rpc("set_exchange_rate", { p_org: orgId, p_base: "USD", p_quote: local, p_rate: rate, p_date: today, p_source: "manual" });
      return error ? "local" : "shared";
    } catch { return "local"; }
  }, [key, orgId]);
  const clearFx = useCallback(() => writeRaw(key, null), [key]);
  return { fx, setFx, clearFx, decimals };
}

/** كل ما تحتاجه شاشة لعرض وإدخال سعر بعملتين، مع عملة المحل وخاناتها من ctx. */
export function useDual(ctx: ShopContext) {
  const { fx, setFx, clearFx, decimals: loaded } = useFx(ctx.orgId);
  const decimals = useMemo<DecimalsMap>(() => ({ ...loaded, [ctx.currency.toUpperCase()]: ctx.decimals }), [loaded, ctx.currency, ctx.decimals]);
  const other = otherCurrency(ctx.currency, fx);
  const otherDecimals = other ? decimalsOf(other, decimals) : 2;

  /** مبلغ بعملة المحل ← العملة الأخرى، أو null إن لم يكن التسعير المزدوج فعالاً. */
  const toOther = useCallback((minor: bigint): bigint | null => {
    if (!other || !fx) return null;
    try { return convertMinor(minor, ctx.currency, other, fx, decimals); } catch { return null; }
  }, [other, fx, ctx.currency, decimals]);

  /** يحلل نصاً مكتوباً بالعملة المختارة ويعيده بوحدات عملة المحل الصغرى (بدقة bigint). */
  const toShopMinor = useCallback((text: string, cur: FxCur = "shop"): bigint => {
    if (cur === "shop") return parseMinor(text || "0", ctx.decimals);
    if (!other || !fx) throw new Error("لم يعد سعر الصرف محدداً؛ اكتب السعر بعملة المحل");
    return convertMinor(parseMinor(text || "0", otherDecimals), other, ctx.currency, fx, decimals);
  }, [other, fx, otherDecimals, ctx.currency, ctx.decimals, decimals]);

  /** يحوّل نص مبلغ من عملة إلى أخرى عند تبديل زر العملة؛ يعيد النص كما هو إن تعذر تحليله. */
  const convertText = useCallback((text: string, from: FxCur, to: FxCur): string => {
    if (from === to || !other || !fx || !text.trim()) return text;
    try {
      const shopMinor = toShopMinor(text, from);
      const out = to === "shop" ? shopMinor : convertMinor(shopMinor, ctx.currency, other, fx, decimals);
      if (out <= 0n) return "";
      return formatMinor(out, to === "shop" ? ctx.decimals : otherDecimals).replace(/,/g, "");
    } catch { return text; }
  }, [other, fx, toShopMinor, ctx.currency, ctx.decimals, otherDecimals, decimals]);

  return { fx, setFx, clearFx, decimals, other, otherDecimals, toOther, toShopMinor, convertText };
}
export type Dual = ReturnType<typeof useDual>;

/* ---------- العرض ---------- */
const SYMBOL_AR: Record<string, string> = {
  USD: "$", SYP: "ل.س", IQD: "د.ع", LBP: "ل.ل", TRY: "₺", EGP: "ج.م", JOD: "د.أ", AED: "د.إ", SAR: "ر.س",
};
const NAME_AR: Record<string, string> = {
  SYP: "ليرة سورية", IQD: "دينار عراقي", LBP: "ليرة لبنانية", TRY: "ليرة تركية", EGP: "جنيه مصري", JOD: "دينار أردني", AED: "درهم إماراتي", SAR: "ريال سعودي",
};
const NAME_EN: Record<string, string> = {
  SYP: "Syrian pound", IQD: "Iraqi dinar", LBP: "Lebanese pound", TRY: "Turkish lira", EGP: "Egyptian pound", JOD: "Jordanian dinar", AED: "UAE dirham", SAR: "Saudi riyal",
};

/** هل عملة المحل مما يدعمه التسعير المزدوج (لإظهار دعوة تحديد السعر)؟ */
export function fxEligible(currency: string): boolean {
  const c = currency.toUpperCase();
  return c === "USD" || (FX_LOCALS as readonly string[]).includes(c);
}

/**
 * مبلغ بعملة المحل، وتحته (أو بجانبه) ما يعادله بالعملة الأخرى حين يكون التسعير المزدوج فعالاً.
 * code=false يخفي رمز عملة المحل للأماكن الضيقة التي لم تكن تعرضه أصلاً.
 */
export function DualPrice({ ctx, minor, className = "", subClassName = "", inline = false, code = true }: {
  ctx: ShopContext; minor: bigint; className?: string; subClassName?: string; inline?: boolean; code?: boolean;
}) {
  const dual = useDual(ctx);
  const conv = dual.toOther(minor);
  return (
    <span className={`whitespace-nowrap ${className}`}>
      <span className="num" dir="ltr">{formatMinor(minor, ctx.decimals)}</span>
      {code && <span className="cur-code ms-1.5 text-[0.72em] font-bold opacity-90">{ctx.currency}</span>}
      {dual.other && conv !== null && (
        <span className={`${inline ? "ms-2 inline" : "block"} text-xs font-medium text-[var(--p-muted)] ${subClassName}`}>
          <span className="num" dir="ltr">{formatMinor(conv, dual.otherDecimals)}</span>
          <span className="cur-code ms-1 text-[1.1em] font-bold">{dual.other}</span>
        </span>
      )}
    </span>
  );
}

/** زر صغير لاختيار عملة إدخال السعر: عملة المحل | العملة الأخرى. لا يظهر إن لم يكن التسعير المزدوج فعالاً. */
export function FxCurToggle({ ctx, dual, cur, onCur, className = "" }: {
  ctx: ShopContext; dual: Dual; cur: FxCur; onCur: (c: FxCur) => void; className?: string;
}) {
  const tr = useTr();
  if (!dual.other) return null;
  const opt = (c: FxCur, label: string) => (
    <button type="button" aria-pressed={cur === c} onClick={() => onCur(c)}
      className={`rounded-full px-2 py-0.5 transition-colors ${cur === c ? "bg-[var(--p-royal)] text-white" : "text-[var(--p-muted)]"}`}>
      {label}
    </button>
  );
  return (
    <span role="group" aria-label={tr("عملة السعر", "Price currency")} dir="ltr"
      className={`inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--p-line)] bg-[var(--p-surface)] p-0.5 text-[11px] font-semibold ${className}`}>
      {opt("shop", ctx.currency)}{opt("other", dual.other)}
    </span>
  );
}

/** سطر تحت حقل السعر يبيّن المعادل بالعملة الأخرى (أو بعملة المحل إن كُتب السعر بالعملة الأخرى). */
export function FxHint({ ctx, dual, text, cur, className = "" }: {
  ctx: ShopContext; dual: Dual; text: string; cur: FxCur; className?: string;
}) {
  const tr = useTr();
  if (!dual.other || !text.trim()) return null;
  let shopMinor: bigint;
  try { shopMinor = dual.toShopMinor(text, cur); } catch {
    return <span className={`mt-1 block text-xs text-[var(--pome)] ${className}`}>{tr("رقم غير صالح", "Invalid number")}</span>;
  }
  const showShop = cur === "other";
  const value = showShop ? shopMinor : dual.toOther(shopMinor);
  if (value === null) return null;
  return (
    <span className={`mt-1 block text-xs text-[var(--p-muted)] ${className}`}>
      {showShop ? tr("يُحفظ: ", "Saved as: ") : "= "}
      <span className="num font-semibold text-[var(--ink)]" dir="ltr">{formatMinor(value, showShop ? ctx.decimals : dual.otherDecimals)}</span>
      <span className="ms-1">{showShop ? ctx.currency : dual.other}</span>
    </span>
  );
}

/** شارة سعر الصرف «1$ = 13,000 ل.س ✎» تفتح المحرر. cta=true يعرض دعوة «حدد سعر الصرف» إن لم يُحدد. */
export function FxBadge({ ctx, cta = false, className = "" }: { ctx: ShopContext; cta?: boolean; className?: string }) {
  const tr = useTr();
  const dual = useDual(ctx);
  const [open, setOpen] = useState(false);
  let label: ReactNode = null;
  if (dual.fx && dual.other) {
    const local = dual.fx.local;
    let rate = dual.fx.rate;
    try { rate = formatRate(rate); } catch { /* shown raw */ }
    label = (
      <>
        <span className="num" dir="ltr">{tr(`1$ = ${rate} ${SYMBOL_AR[local] ?? local}`, `1 USD = ${rate} ${local}`)}</span>
        <span aria-hidden className="text-[var(--p-muted)]">✎</span>
      </>
    );
  }
  if (!label && !(cta && fxEligible(ctx.currency))) return null;
  return (
    <>
      {label ? (
        <button type="button" onClick={() => setOpen(true)} aria-label={tr("تعديل سعر الصرف", "Edit exchange rate")}
          className={`inline-flex items-center gap-1.5 rounded-full border border-[var(--p-line)] bg-[var(--p-gold-soft)] px-3 py-1 text-xs font-semibold text-[var(--ink)] ${className}`}>
          {label}
        </button>
      ) : (
        <button type="button" onClick={() => setOpen(true)}
          className={`flex w-full items-center gap-3 rounded-2xl border border-dashed border-[var(--p-royal)] bg-[var(--p-surface)] px-4 py-3 text-start ${className}`}>
          <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[var(--p-gold-soft)] text-base font-bold">$</span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-[var(--p-royal)]">{tr("حدد سعر الصرف", "Set the exchange rate")}</span>
            <span className="block text-xs leading-5 text-[var(--p-muted)]">{tr("اكتب الأسعار بالدولار أو بالليرة، ونحسب الثانية تلقائياً.", "Type prices in dollars or local currency; we work out the other.")}</span>
          </span>
        </button>
      )}
      {open && <FxEditor ctx={ctx} onClose={() => setOpen(false)} />}
    </>
  );
}

/** محرر سعر الصرف: العملة المحلية، السعر، مثال حي، حفظ أو حذف. */
export function FxEditor({ ctx, onClose }: { ctx: ShopContext; onClose: () => void }) {
  const tr = useTr();
  const { fx, setFx, clearFx, decimals } = useDual(ctx);
  const shop = ctx.currency.toUpperCase();
  const shopIsLocal = (FX_LOCALS as readonly string[]).includes(shop);
  const [local, setLocal] = useState(fx?.local ?? (shopIsLocal ? shop : FX_DEFAULT_LOCAL));
  const [rate, setRate] = useState(fx ? formatRate(fx.rate) : "");
  const [err, setErr] = useState("");

  let parsedOk = false;
  let rateError = "";
  let example: { usd: string; local: string; back: string } | null = null;
  if (rate.trim()) {
    try {
      parseRate(rate);
      parsedOk = true;
      const setting = { local, rate };
      const usd100 = 100n * 10n ** BigInt(decimalsOf("USD", decimals));
      const inLocal = convertMinor(usd100, "USD", local, setting, decimals);
      example = {
        usd: formatMinor(usd100, decimalsOf("USD", decimals)),
        local: formatMinor(inLocal, decimalsOf(local, decimals)),
        back: (() => {
          const tenK = 10000n * 10n ** BigInt(decimalsOf(local, decimals));
          return `${formatMinor(tenK, decimalsOf(local, decimals))} ${local} = ${formatMinor(convertMinor(tenK, local, "USD", setting, decimals), decimalsOf("USD", decimals))} USD`;
        })(),
      };
    } catch (e) { rateError = e instanceof Error ? e.message : tr("رقم غير صالح", "Invalid number"); }
  }
  const mismatch = shop !== "USD" && shop !== local;

  const [saving, setSaving] = useState(false);
  const [savedLocalOnly, setSavedLocalOnly] = useState(false);
  async function save() {
    setErr(""); setSaving(true);
    try {
      const where = await setFx({ local, rate });
      if (where === "shared") onClose();
      else setSavedLocalOnly(true);
    } catch (e) { setErr(e instanceof Error ? e.message : tr("حدث خطأ", "Something went wrong")); }
    setSaving(false);
  }

  return (
    <Sheet title={tr("سعر الصرف", "Exchange rate")} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm leading-6 text-[var(--p-muted)]">
          {tr(
            `تبقى الأسعار والفواتير محفوظة بعملة المحل (${ctx.currency}). السعر الذي تكتبه بالعملة الأخرى يُحوَّل بدقة قبل الحفظ.`,
            `Prices and invoices stay saved in the shop currency (${ctx.currency}). A price typed in the other currency is converted exactly before saving.`,
          )}
        </p>
        <label className="block">
          <span className="mb-1 block text-sm text-[var(--p-muted)]">{tr("العملة المحلية", "Local currency")}</span>
          <select className="field" value={local} onChange={(e) => setLocal(e.target.value)}>
            {FX_LOCALS.map((c) => <option key={c} value={c}>{c} · {tr(NAME_AR[c] ?? c, NAME_EN[c] ?? c)}</option>)}
          </select>
        </label>
        {mismatch && (
          <p className="rounded-lg bg-[var(--p-gold-soft)] px-3 py-2 text-[13px] leading-6">
            {tr(
              `عملة المحل ${ctx.currency}، فلن يظهر السعر المزدوج إلا إن كانت العملة المحلية ${ctx.currency}.`,
              `The shop currency is ${ctx.currency}, so dual prices only show when the local currency is ${ctx.currency}.`,
            )}
          </p>
        )}
        <label className="block">
          <span className="mb-1 block text-sm text-[var(--p-muted)]">{tr(`كم ${local} يساوي 1 دولار؟`, `How many ${local} is 1 USD?`)}</span>
          <div className="flex items-center gap-2" dir="ltr">
            <span className="num shrink-0 text-sm font-semibold">1 USD =</span>
            <input className="field num text-start" dir="ltr" inputMode="decimal" autoFocus value={rate}
              onChange={(e) => { setRate(e.target.value); setErr(""); }} placeholder="13000" aria-label={tr("سعر الصرف", "Exchange rate")} />
            <span className="num shrink-0 text-sm font-semibold">{local}</span>
          </div>
        </label>
        {rateError ? (
          <p className="text-[13px] text-[var(--pome)]">{rateError}</p>
        ) : example ? (
          <div className="rounded-xl border border-[var(--p-line)] bg-[var(--p-surface)] px-3 py-2 text-sm">
            <div className="text-xs text-[var(--p-muted)]">{tr("مثال", "Example")}</div>
            <div className="num font-semibold" dir="ltr">{example.usd}$ = {example.local} {local}</div>
            <div className="num text-xs text-[var(--p-muted)]" dir="ltr">{example.back}</div>
          </div>
        ) : null}
        {err && <p className="text-[13px] text-[var(--pome)]">{err}</p>}
        {savedLocalOnly && (
          <p className="rounded-xl bg-[var(--warn-soft)] px-3 py-2 text-[13px] leading-6">
            {tr("حُفظ السعر على هذا الجهاز فقط: لا تملك صلاحية تغيير سعر الشركة، أو لا يوجد اتصال. سيُستخدم السعر المشترك عند توفره.",
              "Saved on this device only: you may not change the company rate, or you are offline. The shared rate is used when available.")}
          </p>
        )}
        <button type="button" onClick={() => void save()} disabled={!parsedOk || saving} className="btn btn-primary w-full !min-h-12 text-base">
          {saving ? "…" : tr("حفظ سعر الصرف لكل الأجهزة", "Save rate for all devices")}
        </button>
        {fx && (
          <button type="button" onClick={() => { clearFx(); onClose(); }} className="btn btn-soft w-full text-[var(--pome)]">{tr("إزالة سعر الصرف", "Remove exchange rate")}</button>
        )}
        <p className="text-center text-xs text-[var(--p-muted)]">{tr("يُحفظ السعر على هذا الجهاز.", "The rate is saved on this device.")}</p>
        {shop !== "USD" && ["owner", "admin"].includes(ctx.role) && <DollarPricing ctx={ctx} />}
      </div>
    </Sheet>
  );
}

/** Owner tools for dollar-pinned items: rounding of the derived local price, and pinning every item at once. */
function DollarPricing({ ctx }: { ctx: ShopContext }) {
  const tr = useTr();
  const scale = 10n ** BigInt(ctx.decimals);
  const steps: Array<[bigint, string, string]> = [
    [1n, "بدون تقريب", "Exact"], [50n * scale, "لأقرب 50", "Nearest 50"], [100n * scale, "لأقرب 100", "Nearest 100"],
    [500n * scale, "لأقرب 500", "Nearest 500"], [1000n * scale, "لأقرب 1000", "Nearest 1000"],
  ];
  const [step, setStep] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  useEffect(() => {
    let live = true;
    void getListPriceStep(supabase, ctx).then((v) => { if (live) setStep(v); });
    return () => { live = false; };
  }, [ctx]);

  const pick = async (v: bigint) => {
    setBusy(true); setMsg(null);
    try {
      const n = await setListPriceStep(supabase, ctx, v);
      setStep(v);
      setMsg({ ok: true, text: tr(`حُفظ التقريب، وأُعيد تسعير ${n} صنف.`, `Rounding saved; ${n} items repriced.`) });
    } catch (e) { setMsg({ ok: false, text: localizeErrorText(e instanceof Error ? e.message : String(e)) }); }
    setBusy(false);
  };
  const pinAll = async () => {
    setBusy(true); setMsg(null); setConfirmAll(false);
    try {
      const r = await listAllPricesInUsd(supabase, ctx);
      setMsg({ ok: true, text: r.skipped
        ? tr(`ثُبّت ${r.listed} صنف بالدولار، وتُرك ${r.skipped} لعدم وجود سعر صرف.`, `${r.listed} items pinned; ${r.skipped} skipped without a rate.`)
        : tr(`كل الأصناف (${r.listed}) مثبّتة بالدولار الآن.`, `All ${r.listed} items are now pinned to the dollar.`) });
    } catch (e) { setMsg({ ok: false, text: localizeErrorText(e instanceof Error ? e.message : String(e)) }); }
    setBusy(false);
  };

  return (
    <div className="mt-2 space-y-3 border-t border-[var(--p-line)] pt-4">
      <div>
        <div className="font-semibold">{tr("الأصناف المسعّرة بالدولار", "Dollar-priced items")}</div>
        <p className="text-xs leading-5 text-[var(--p-muted)]">
          {tr(`عند حفظ سعر صرف جديد يتغيّر سعرها بالـ${ctx.currency} تلقائياً على كل الأجهزة.`, `When a new rate is saved, their ${ctx.currency} price changes automatically on every device.`)}
        </p>
      </div>
      <div>
        <div className="mb-1 text-sm text-[var(--p-muted)]">{tr(`تقريب سعر الـ${ctx.currency}`, `Round the ${ctx.currency} price`)}</div>
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={tr("التقريب", "Rounding")}>
          {steps.map(([v, ar, en]) => (
            <button key={v.toString()} type="button" role="radio" aria-checked={step === v} disabled={busy || step === null} onClick={() => void pick(v)}
              className={`chip border px-3 py-1.5 text-xs font-semibold ${step === v ? "border-[var(--p-royal)] bg-[var(--p-royal)] text-white" : "border-[var(--p-line)]"}`}>
              {tr(ar, en)}
            </button>
          ))}
        </div>
      </div>
      {confirmAll ? (
        <div className="space-y-2 rounded-xl bg-[var(--p-gold-soft)] p-3 text-[13px] leading-6">
          <p>{tr("سيُحسب لكل صنف سعره بالدولار من سعره الحالي وسعر الصرف المحفوظ، ثم يتبع الدولار تلقائياً. يمكنك إلغاء التثبيت لأي صنف لاحقاً.",
            "Each item gets a dollar price from its current price and the saved rate, then follows the dollar. You can unpin any item later.")}</p>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void pinAll()}>{tr("نعم، ثبّت الكل", "Yes, pin all")}</button>
            <button type="button" className="btn btn-soft" onClick={() => setConfirmAll(false)}>{tr("إلغاء", "Cancel")}</button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn btn-soft w-full" disabled={busy} onClick={() => setConfirmAll(true)}>{tr("ثبّت كل الأصناف بالدولار", "Pin every item to the dollar")}</button>
      )}
      {msg && <p className={`text-[13px] ${msg.ok ? "text-[var(--p-green)]" : "text-[var(--pome)]"}`}>{msg.text}</p>}
    </div>
  );
}
