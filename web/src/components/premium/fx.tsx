"use client";
// التسعير المزدوج في الواجهة: سعر الصرف لكل منظمة محفوظ على الجهاز (localStorage «sama-fx:<orgId>»)،
// ومتزامن بين المكونات عبر حدث النافذة «sama-fx» وحدث storage بين التبويبات.
// القيم المخزنة والمرسلة للقاعدة تبقى بعملة المحل وحدها؛ هنا العرض والتحويل الدقيق للإدخال فقط.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { wrote } from "@/lib/read-memo";
import { supabase } from "@/lib/supabase";
import { formatMinor, parseMinor } from "@/lib/money";
import {
  cashOutcome, convertMinor, decimalsOf, FX_DEFAULT_LOCAL, FX_LOCALS, formatRate, fxStorageKey, normalizeRate, otherCurrency, parseFxSetting, parseRate,
  type DecimalsMap, type FxSetting,
} from "@/lib/fx";
import { getListPriceStep, followRateForAll, setListPriceStep, type ShopContext } from "@/lib/shop";
import { localizeErrorText } from "@/lib/rpc-errors";
import { Sheet } from "@/components/shop/ShopScreens";
import { useTr } from "./i18n";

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

/** The server has the new rate and has moved the prices that follow it: open lists are read again. */
export const RATE_SAVED = "sama-rate-saved";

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
      if (!error) { wrote(); window.dispatchEvent(new Event(RATE_SAVED)); } // debts linked to the dollar are read again at the new rate
      return error ? "local" : "shared";
    } catch { return "local"; }
  }, [key, orgId]);
  const clearFx = useCallback(() => writeRaw(key, null), [key]);
  return { fx, setFx, clearFx, decimals };
}

/** قيمة أي مبلغ بالدولار بسعر المحل، للعرض فقط: كل ما يُكتب ويُقبض ويُسجّل بعملة المحل. */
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

  return { fx, setFx, clearFx, decimals, other, otherDecimals, toOther };
}
export type Dual = ReturnType<typeof useDual>;

/* ---------- العرض ---------- */
const SYMBOL_AR: Record<string, string> = {
  USD: "$", SYP: "ل.س", IQD: "د.ع", LBP: "ل.ل", TRY: "₺", EGP: "ج.م", JOD: "د.أ", AED: "د.إ", SAR: "ر.س",
};

/** The dollar is shown by its sign; any other currency by its code. */
export const symbolOf = (currency: string): string => (currency.toUpperCase() === "USD" ? "$" : currency);

/** هل عملة المحل مما يدعمه التسعير المزدوج (لإظهار دعوة تحديد السعر)؟ */
function fxEligible(currency: string): boolean {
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
  return <Money ctx={ctx} minor={minor} className={className} subClassName={subClassName} inline={inline} code={code} />;
}

/**
 * The amount in the other currency (shop ↔ the other one: SYP → USD, USD → SYP) at today's rate,
 * or null when no rate is set. `currency` is the amount's own currency (default: the shop's).
 */
export function otherOf(ctx: ShopContext, dual: Dual, minor: bigint, currency: string = ctx.currency): { minor: bigint; currency: string; decimals: number } | null {
  const cur = currency.toUpperCase();
  if (!dual.other || !dual.fx) return null;
  try {
    if (cur === ctx.currency.toUpperCase()) {
      const v = dual.toOther(minor);
      return v === null ? null : { minor: v, currency: dual.other, decimals: dual.otherDecimals };
    }
    if (cur === dual.other.toUpperCase()) {
      return { minor: convertMinor(minor, cur, ctx.currency, dual.fx, dual.decimals), currency: ctx.currency, decimals: ctx.decimals };
    }
  } catch { /* unknown pair: no equivalent */ }
  return null;
}

/** "1,530.00 SYP (≈ 10.00 $)" for messages and chart labels: every amount with its equivalent. */
export function dualText(ctx: ShopContext, dual: Dual, minor: bigint, currency: string = ctx.currency): string {
  const decimals = currency.toUpperCase() === ctx.currency.toUpperCase() ? ctx.decimals : decimalsOf(currency.toUpperCase(), dual.decimals);
  const base = `${formatMinor(minor, decimals)} ${currency}`;
  const o = otherOf(ctx, dual, minor, currency);
  return o ? `${base} (≈ ${formatMinor(o.minor, o.decimals)} ${symbolOf(o.currency)})` : base;
}

/**
 * Every amount shown in the app: the amount, its currency, and right under it (or beside it) the
 * same amount in the other currency at today's rate. `sign` prints + or − for money in and out;
 * a negative amount prints −. Use this for any money on screen; DualPrice is the older name.
 */
export function Money({ ctx, minor, currency, sign, className = "", subClassName = "", inline = false, code = true, equiv }: {
  ctx: ShopContext; minor: bigint; currency?: string; sign?: "+" | "-"; className?: string; subClassName?: string; inline?: boolean; code?: boolean;
  /** The equivalent saved with the operation (its own day's rate), shown instead of today's. */
  equiv?: { minor: bigint; currency: string; decimals: number } | null;
}) {
  const dual = useDual(ctx);
  const cur = (currency ?? ctx.currency).toUpperCase();
  const decimals = cur === ctx.currency.toUpperCase() ? ctx.decimals : decimalsOf(cur, dual.decimals);
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const mark = neg ? "−" : sign && abs !== 0n ? (sign === "+" ? "+" : "−") : "";
  const saved = equiv ? { ...equiv, minor: equiv.minor < 0n ? -equiv.minor : equiv.minor } : null;
  const o = saved ?? otherOf(ctx, dual, abs, cur);
  // A saved equivalent has its own sign: over days with different rates a profit in pounds can be a loss in dollars.
  const oMark = equiv && equiv.minor < 0n ? "−" : equiv && neg ? "" : mark;
  return (
    <span className={`whitespace-nowrap ${className}`}>
      <span className="num" dir="ltr">{mark}{formatMinor(abs, decimals)}</span>
      {code && <span className="cur-code ms-1.5 text-[0.72em] font-bold opacity-90">{cur}</span>}
      {o && (
        <span className={`${inline ? "ms-2 inline" : "block"} text-xs font-medium text-[var(--p-muted)] ${subClassName}`}>
          <span className="num" dir="ltr">{"≈ " + oMark}{formatMinor(o.minor, o.decimals)} {symbolOf(o.currency)}</span>
        </span>
      )}
    </span>
  );
}

/** سطر تحت حقل المبلغ: قيمته بالدولار بسعر اليوم. الكتابة والقبض بعملة المحل وحدها. */
export function FxHint({ ctx, dual, text, className = "" }: { ctx: ShopContext; dual: Dual; text: string; className?: string }) {
  const tr = useTr();
  if (!text.trim()) return null;
  let value: bigint | null;
  try { value = dual.toOther(parseMinor(text, ctx.decimals)); } catch {
    return <span className={`mt-1 block text-xs text-[var(--pome)] ${className}`}>{tr("رقم غير صالح", "Invalid number")}</span>;
  }
  if (value === null || !dual.other) return null;
  return (
    <span className={`mt-1 block text-xs text-[var(--p-muted)] ${className}`}>
      <span className="num font-semibold" dir="ltr">≈ {formatMinor(value, dual.otherDecimals)} {symbolOf(dual.other)}</span>
    </span>
  );
}

/**
 * ما قبضه البائع بعملة المحل، وتحته الباقي للزبون أو الناقص، مع قيمة كل مبلغ بالدولار.
 * mode="full": اختياري لحساب الباقي. mode="credit": المدفوع الآن من دين.
 */
export function PayField({ ctx, total, value, onChange, mode, sales = true }: {
  ctx: ShopContext; total: bigint; value: string; onChange: (v: string) => void; mode: "full" | "credit"; sales?: boolean;
}) {
  const tr = useTr();
  const dual = useDual(ctx);
  const credit = mode === "credit";
  const title = credit
    ? (sales ? tr("قبضت منه الآن (اختياري)", "Received now (optional)") : tr("دفعت له الآن (اختياري)", "Paid now (optional)"))
    : (sales ? tr("دفع الزبون (لحساب الباقي)", "Customer paid (to work out change)") : tr("دفعت للمورد (لحساب الباقي)", "Paid to supplier (to work out change)"));
  let received: bigint | null = null;
  try { received = parseMinor(value || "0", ctx.decimals); } catch { received = null; }
  const amount = (m: bigint) => dualText(ctx, dual, m);
  let outcome: ReactNode = null;
  if (received === null) outcome = <span className="text-[var(--pome)]">{tr("رقم غير صالح", "Invalid number")}</span>;
  else if (received > 0n) {
    if (credit) {
      outcome = received > total
        ? <span className="text-[var(--pome)]">{tr("المدفوع أكبر من المجموع", "More than the total")}</span>
        : <span>{tr("يبقى ديناً: ", "Left on credit: ")}<span dir="ltr">{amount(total - received)}</span></span>;
    } else {
      const r = cashOutcome(total, received);
      outcome = !r.covered
        ? <span className="font-semibold text-[var(--pome)]">{tr("ناقص: ", "Short: ")}<span dir="ltr">{amount(r.short)}</span></span>
        : <span className="font-semibold text-[var(--p-green,#18B879)]">{sales ? tr("الباقي للزبون: ", "Change to give: ") : tr("الباقي لك: ", "Change due: ")}<span dir="ltr">{amount(r.change)}</span></span>;
    }
  }
  return (
    <div className="rounded-2xl border border-[var(--p-line)] p-3">
      <label className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 text-sm font-semibold leading-5">{title}</span>
        <input className="field num !min-h-11 !w-[42%] shrink-0 text-lg font-semibold" inputMode="decimal" placeholder="0" value={value}
          onChange={(e) => onChange(e.target.value)} aria-label={title} />
      </label>
      {outcome && <p className="mt-1.5 text-[13px] leading-6">{outcome}</p>}
    </div>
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
          className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--p-line)] bg-[var(--p-gold-soft)] px-3 py-1 text-xs font-semibold text-[var(--ink)] ${className}`}>
          {label}
        </button>
      ) : (
        <button type="button" onClick={() => setOpen(true)}
          className={`flex w-full items-center gap-3 rounded-2xl border border-dashed border-[var(--p-royal)] bg-[var(--p-surface)] px-4 py-3 text-start ${className}`}>
          <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[var(--p-gold-soft)] text-base font-bold">$</span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-[var(--p-royal)]">{tr("حدد سعر الصرف", "Set the exchange rate")}</span>
            <span className="block text-xs leading-5 text-[var(--p-muted)]">{tr("تظهر قيمة كل مبلغ بالدولار تحته. البيع والقبض بالليرة فقط.", "The dollar value of every amount shows under it. Sales and cash stay in pounds.")}</span>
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
  const { fx, setFx, decimals } = useDual(ctx);
  const shop = ctx.currency.toUpperCase();
  const shopIsLocal = (FX_LOCALS as readonly string[]).includes(shop);
  const local = shopIsLocal ? shop : fx?.local ?? FX_DEFAULT_LOCAL;
  const eligible = shop === "USD" || shopIsLocal;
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
    <Sheet title={tr("سعر صرف الدولار", "Dollar rate")} onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm leading-6 text-[var(--p-muted)]">
          {tr("كل البيع والشراء والصناديق بالليرة السورية الجديدة. هذا السعر يحسب قيمة كل مبلغ بالدولار لتظهر تحته فقط.",
            "All sales, purchases and boxes are in new Syrian pounds. This rate only works out the dollar value shown under each amount.")}
        </p>
        {!eligible && (
          <p className="rounded-lg bg-[var(--p-gold-soft)] px-3 py-2 text-[13px] leading-6">
            {tr(`عملة المحل ${shop} غير مدعومة للبيع بعملتين بعد. المدعوم: الدولار مع ${FX_LOCALS.join("، ")}.`,
              `The shop currency ${shop} is not supported for two currencies yet. Supported: USD with ${FX_LOCALS.join(", ")}.`)}
          </p>
        )}
        <label className="block">
          <span className="mb-1 block text-sm text-[var(--p-muted)]">{tr(`كم ${local} يساوي 1 دولار؟`, `How many ${local} is 1 USD?`)}</span>
          <div className="flex items-center gap-2" dir="ltr">
            <span className="num shrink-0 text-sm font-semibold">1 USD =</span>
            <input className="field num text-start" dir="ltr" inputMode="decimal" autoFocus value={rate}
              onChange={(e) => { setRate(e.target.value); setErr(""); }} placeholder="153" aria-label={tr("سعر الصرف", "Exchange rate")} />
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
        {looksLikeOldLira(local, rate) && <OldLiraNote />}
        {err && <p className="text-[13px] text-[var(--pome)]">{err}</p>}
        {savedLocalOnly && (
          <p className="rounded-xl bg-[var(--warn-soft)] px-3 py-2 text-[13px] leading-6">
            {tr("حُفظ السعر على هذا الجهاز فقط: لا تملك صلاحية تغيير سعر الشركة، أو لا يوجد اتصال. سيُستخدم السعر المشترك عند توفره.",
              "Saved on this device only: you may not change the company rate, or you are offline. The shared rate is used when available.")}
          </p>
        )}
        <button type="button" onClick={() => void save()} disabled={!parsedOk || saving || !eligible} className="btn btn-primary w-full !min-h-12 text-base">
          {saving ? "…" : fx ? tr("حفظ السعر الجديد لكل الأجهزة", "Save the new rate for all devices") : tr("حفظ السعر", "Save the rate")}
        </button>
        {shop !== "USD" && ["owner", "admin"].includes(ctx.role) && <DollarPricing ctx={ctx} />}
      </div>
    </Sheet>
  );
}

/** A rate in the thousands is the old lira (two more zeros): the new one is about a hundredth of it. */
export function looksLikeOldLira(local: string, rate: string): boolean {
  if (local !== "SYP" || !rate.trim()) return false;
  try { const r = parseRate(rate); return r.num >= 2000n * 10n ** BigInt(r.scale); } catch { return false; }
}
export function OldLiraNote() {
  const tr = useTr();
  return (
    <p role="alert" className="rounded-xl bg-[var(--warn-soft,#FFF4DC)] px-3 py-2 text-[13px] leading-6 text-[#6b4a00]">
      {tr("هذا يشبه سعر الليرة القديمة. بالليرة الجديدة احذف صفرين: مثلاً 15,300 تصبح 153.", "This looks like the old pound's rate. For the new pound drop two zeros: 15,300 becomes 153.")}
    </p>
  );
}

/** Owner tools for prices that follow the rate: rounding, and turning it on for every item at once. */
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
      wrote(); window.dispatchEvent(new Event(RATE_SAVED));
      setMsg({ ok: true, text: tr(`حُفظ التقريب، وأُعيد تسعير ${n} صنف.`, `Rounding saved; ${n} items repriced.`) });
    } catch (e) { setMsg({ ok: false, text: localizeErrorText(e instanceof Error ? e.message : String(e)) }); }
    setBusy(false);
  };
  const pinAll = async () => {
    setBusy(true); setMsg(null); setConfirmAll(false);
    try {
      const r = await followRateForAll(supabase, ctx);
      setMsg({ ok: true, text: tr(`صارت ${r} صنف تتبع سعر الصرف، ولم يتغيّر أي سعر.`, `${r} items now follow the rate; no price changed.`) });
    } catch (e) { setMsg({ ok: false, text: localizeErrorText(e instanceof Error ? e.message : String(e)) }); }
    setBusy(false);
  };

  return (
    <div className="mt-2 space-y-3 border-t border-[var(--p-line)] pt-4">
      <div>
        <div className="font-semibold">{tr("الأسعار التي تتبع سعر الصرف", "Prices that follow the rate")}</div>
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
          <p>{tr("لن يتغيّر أي سعر الآن. عندما تحفظ سعر صرف جديداً يرتفع سعر كل صنف بالليرة أو ينخفض بالنسبة نفسها. يمكنك إيقاف ذلك لأي صنف لاحقاً.", "No price changes now. When you save a new rate, every pound price moves in the same proportion. You can turn it off for any item later.")}</p>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void pinAll()}>{tr("نعم، لكل الأصناف", "Yes, every item")}</button>
            <button type="button" className="btn btn-soft" onClick={() => setConfirmAll(false)}>{tr("إلغاء", "Cancel")}</button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn btn-soft w-full" disabled={busy} onClick={() => setConfirmAll(true)}>{tr("اجعل كل الأسعار تتبع سعر الصرف", "Make every price follow the rate")}</button>
      )}
      {msg && <p className={`text-[13px] ${msg.ok ? "text-[var(--p-green)]" : "text-[var(--pome)]"}`}>{msg.text}</p>}
    </div>
  );
}
