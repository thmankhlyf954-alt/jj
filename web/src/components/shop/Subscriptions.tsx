"use client";
// الاشتراكات: شاشة الباقات للمحل، ولوحة التحكم الكاملة لمالك المنصة.
import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarClock, Check, Copy, Crown, KeyRound, MessageCircle, Plus, Search, Share2, Sparkles } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { formatCode, isLifetime, redeemCode, subscriptionState, type ShopContext } from "@/lib/shop";
import {
  LIFETIME, bestValue, fetchOffer, fetchPayments, ownerGrant, ownerIssuePackageCodes, ownerPackages, ownerSavePackage, ownerMarkTest, ownerSetEnd,
  ownerSetSupport, ownerSetTrialDays, ownerShops, ownerSummary, parsePrice, perMonthMinor, priceText, savingPercent, shopStatus, whatsappLink,
  type Offer, type OwnerShop, type Package, type Payment, type PlanLimit, type SalesSummary, type ShopStatus,
} from "@/lib/subscriptions";
import { openExternal, shareText } from "@/lib/native-share";
import { useLang, useTr, type Lang, type Tr } from "@/components/premium/i18n";
import { Sheet, type Notify } from "./ShopScreens";
import { dateText } from "./ShopBits";
import { canManage, subscriptionLine } from "./ShopAdmin";

const errText = (e: unknown, tr: Tr) => (e instanceof Error ? e.message : tr("حدث خطأ", "Something went wrong"));
const money = (m: bigint, cur = "USD") => (cur === "USD" ? `$${priceText(m)}` : `${priceText(m)} ${cur}`);

function durationText(months: number, tr: Tr): string {
  if (months === LIFETIME) return tr("مدى الحياة", "for life");
  if (months === 1) return tr("شهر", "month");
  if (months === 12) return tr("سنة", "year");
  if (months === 24) return tr("سنتان", "2 years");
  return tr(`${months} أشهر`, `${months} months`);
}
const endText = (end: string | Date, lang: Lang) => (isLifetime(end) ? (lang === "en" ? "for life" : "مدى الحياة") : dateText(new Date(end), lang));

/* ---------------- بطاقة باقة ---------------- */
function PackageCard({ p, all, selected, onSelect }: { p: Package; all: Package[]; selected: boolean; onSelect: () => void }) {
  const tr = useTr();
  const lang = useLang();
  const save = savingPercent(p, all);
  const best = bestValue(all) === p.code;
  const badge = (lang === "en" ? p.badgeEn : p.badgeAr) || (best ? tr("الأوفر", "Best value") : null);
  return (
    <button type="button" onClick={onSelect} aria-pressed={selected}
      className={`relative w-full min-w-0 rounded-2xl border-2 p-4 text-start transition ${selected ? "border-[var(--p-royal,#1D4ED8)] bg-[var(--p-royal-soft,#EEF3FF)] shadow-md" : "border-[var(--p-line)] bg-[var(--p-surface,#fff)]"}`}>
      {badge && <span className="absolute -top-3 start-4 rounded-full bg-[var(--p-royal,#1D4ED8)] px-3 py-0.5 text-[11px] font-bold text-white">{badge}</span>}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-base font-bold">{lang === "en" ? p.nameEn : p.nameAr}</div>
          <div className="mt-0.5 text-[12px] text-[var(--p-muted)]">
            {p.months === LIFETIME ? tr("تدفع مرة واحدة ولا ينتهي", "Pay once, never ends") : p.months > 1 ? <><span className="num" dir="ltr">{money(perMonthMinor(p), p.currency)}</span> {tr("شهرياً", "/ month")}</> : tr("تجديد كل شهر", "Renews monthly")}
          </div>
        </div>
        <div className="shrink-0 text-end">
          <div className="num text-2xl font-extrabold leading-none" dir="ltr">{money(p.priceMinor, p.currency)}</div>
          <div className="mt-1 text-[11px] text-[var(--p-muted)]">{p.months === LIFETIME ? "" : "/ "}{durationText(p.months, tr)}</div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
        {save > 0 && <span className="rounded-full bg-[var(--p-green-soft,#E3F7EF)] px-2 py-0.5 font-bold text-[var(--p-green,#18B879)]">{tr(`وفّر ${save}%`, `Save ${save}%`)}</span>}
        {p.maxBranches != null && <span className="rounded-full bg-[var(--p-surface-2,#F2F4F8)] px-2 py-0.5">{tr(`${p.maxBranches} فروع`, `${p.maxBranches} branches`)}</span>}
        {p.maxMembers != null && <span className="rounded-full bg-[var(--p-surface-2,#F2F4F8)] px-2 py-0.5">{tr(`${p.maxMembers} موظفين`, `${p.maxMembers} staff`)}</span>}
        {selected && <Check className="ms-auto h-5 w-5 text-[var(--p-royal,#1D4ED8)]" />}
      </div>
    </button>
  );
}

const FEATURES: Array<[string, string]> = [
  ["بيع غير محدود بالكاميرا والباركود", "Unlimited sales with camera and barcode"],
  ["البيع دون إنترنت والمزامنة تلقائياً", "Offline selling with automatic sync"],
  ["المخزون والمشتريات والديون والتقارير", "Stock, purchases, debts and reports"],
  ["قيمة كل مبلغ بالدولار ونسخ احتياطي آمن", "The dollar value of every amount and secure backups"],
];

/* ---------------- شاشة الاشتراك للمحل ---------------- */
export function SubscriptionSheet({ ctx, notify, onClose, onChanged }: { ctx: ShopContext; notify: Notify; onClose: () => void; onChanged: () => void }) {
  const tr = useTr();
  const lang = useLang();
  const [offer, setOffer] = useState<Offer | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pick, setPick] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Payment[]>([]);
  const s = subscriptionState(ctx.planCode, ctx.periodEnd);
  const manager = canManage(ctx);

  useEffect(() => {
    let live = true;
    fetchOffer(supabase).then((o) => {
      if (!live) return;
      setOffer(o); setFailed(false);
      setPick(bestValue(o.packages) ?? o.packages[0]?.code ?? null);
    }).catch((e) => { if (live) { setFailed(true); notify("err", errText(e, tr)); } });
    if (manager) void fetchPayments(supabase, ctx.orgId).then((h) => { if (live) setHistory(h); });
    return () => { live = false; };
  }, [ctx.orgId, manager, notify, tr, attempt]);

  const chosen = offer?.packages.find((p) => p.code === pick) ?? null;
  const wa = chosen && offer ? whatsappLink(offer.whatsapp, tr(
    `مرحباً، أريد الاشتراك في سما بزنس\nالباقة: ${chosen.nameAr} (${money(chosen.priceMinor, chosen.currency)})\nالمحل: ${ctx.orgName}\nالبريد: ${ctx.email}\nرقم المحل: ${ctx.orgId.slice(0, 8)}`,
    `Hello, I'd like to subscribe to Sama Business\nPackage: ${chosen.nameEn} (${money(chosen.priceMinor, chosen.currency)})\nShop: ${ctx.orgName}\nEmail: ${ctx.email}\nShop ID: ${ctx.orgId.slice(0, 8)}`,
  )) : null;

  async function redeem() {
    setBusy(true);
    try {
      const end = await redeemCode(supabase, ctx, code);
      notify("ok", isLifetime(end) ? tr("تم التفعيل مدى الحياة", "Activated for life") : tr(`تم التفعيل حتى ${dateText(new Date(end), "ar")}`, `Activated until ${dateText(new Date(end), "en")}`));
      setCode(""); onChanged(); onClose();
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }

  const tone = s.kind === "expired" ? "from-[#E5484D] to-[#B4232A]" : s.kind === "trial" ? "from-[#F5A524] to-[#C27C0E]" : "from-[#1D4ED8] to-[#1E3A8A]";
  return (
    <Sheet title={tr("الاشتراك والباقات", "Subscription & plans")} onClose={onClose}>
      <div className={`mb-4 rounded-2xl bg-gradient-to-br ${tone} p-4 text-white shadow-lg`}>
        <div className="flex items-center gap-2 text-[12px] opacity-90"><Crown className="h-4 w-4" />{tr("اشتراكك الحالي", "Your subscription")}</div>
        <div className="mt-1 text-xl font-extrabold">{subscriptionLine(ctx, lang)}</div>
        {s.until && s.kind !== "expired" && <div className="mt-1 text-[12px] opacity-90">{tr(`ينتهي ${dateText(s.until, "ar")}`, `Ends ${dateText(s.until, "en")}`)}{s.daysLeft != null ? ` · ${tr(`${s.daysLeft} يوم`, `${s.daysLeft} days`)}` : ""}</div>}
        {s.kind === "expired" && <p className="mt-2 text-[13px] leading-6">{tr("بياناتك محفوظة وتستطيع رؤيتها. اختر باقة لتعود للبيع.", "Your data is safe and viewable. Pick a plan to sell again.")}</p>}
      </div>

      <div className="mb-2 flex items-center gap-2 font-bold"><Sparkles className="h-4 w-4 text-[var(--p-gold,#C9A227)]" />{tr("اختر باقتك", "Choose your plan")}</div>
      {!offer && <div className="tile p-4 text-sm text-[var(--p-muted)]">{failed
        ? <span className="flex items-center justify-between gap-2">{tr("تعذر تحميل الباقات.", "Could not load the plans.")}<button type="button" className="btn btn-soft" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>{tr("أعد المحاولة", "Try again")}</button></span>
        : tr("جارِ تحميل الباقات…", "Loading plans…")}</div>}
      {offer && !offer.packages.length && <div className="tile p-4 text-sm text-[var(--p-muted)]">{tr("لا توجد باقات معروضة حالياً.", "No plans are offered right now.")}</div>}
      <div className="space-y-4 pt-2">
        {offer?.packages.map((p) => <PackageCard key={p.code} p={p} all={offer.packages} selected={pick === p.code} onSelect={() => setPick(p.code)} />)}
      </div>

      {offer && offer.packages.length > 0 && (
        <ul className="mt-4 space-y-1.5 text-[13px]">
          {FEATURES.map(([ar, en]) => <li key={en} className="flex items-center gap-2"><Check className="h-4 w-4 shrink-0 text-[var(--p-green,#18B879)]" />{tr(ar, en)}</li>)}
        </ul>
      )}

      {chosen && (
        <div className="mt-4 space-y-2">
          {wa ? (
            <button type="button" onClick={() => openExternal(wa)} className="btn w-full !min-h-14 !bg-[#0F8A4B] text-base font-bold !text-white">
              <MessageCircle className="h-5 w-5" />{tr(`اشترك في ${chosen.nameAr} · ${money(chosen.priceMinor, chosen.currency)}`, `Subscribe to ${chosen.nameEn} · ${money(chosen.priceMinor, chosen.currency)}`)}
            </button>
          ) : (
            <p className="rounded-xl bg-[var(--p-surface-2,#F2F4F8)] p-3 text-[13px] leading-6">{tr("اطلب كود التفعيل لهذه الباقة من الوكيل، ثم أدخله بالأسفل.", "Ask your reseller for this plan's activation code, then enter it below.")}</p>
          )}
          {offer?.note && <p className="text-center text-[12px] text-[var(--p-muted)]">{offer.note}</p>}
        </div>
      )}

      {manager ? (
        <div className="tile mt-5 p-4">
          <label htmlFor="act-code" className="mb-1 block text-sm font-semibold">{tr("لديك كود تفعيل؟", "Have an activation code?")}</label>
          <input id="act-code" className="field num tracking-widest" dir="ltr" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX" />
          <button onClick={() => void redeem()} disabled={busy || code.trim().length < 6} className="btn btn-primary mt-3 w-full !min-h-12"><KeyRound className="h-4 w-4" />{busy ? tr("جارِ التفعيل…", "Activating…") : tr("تفعيل", "Activate")}</button>
        </div>
      ) : <p className="mt-4 text-sm text-[var(--p-muted)]">{tr("التفعيل يقوم به صاحب المحل أو المدير.", "Only the shop owner or a manager can activate.")}</p>}

      {history.length > 0 && (
        <div className="tile mt-4 p-4">
          <div className="mb-2 font-bold">{tr("سجل الاشتراكات", "Subscription history")}</div>
          <ul className="divide-y divide-[var(--p-line)] text-[13px]">
            {history.map((h) => (
              <li key={h.at} className="flex items-center justify-between gap-2 py-2">
                <span className="min-w-0">
                  <span className="block font-semibold">{durationText(h.months, tr)} · <span className="num" dir="ltr">{money(h.priceMinor, h.currency)}</span></span>
                  <span className="text-[11px] text-[var(--p-muted)]">{dateText(new Date(h.at), lang)} · {h.source === "code" ? tr("كود", "Code") : tr("يدوي", "Manual")}</span>
                </span>
                <span className="shrink-0 text-[11px] text-[var(--p-muted)]">{isLifetime(h.periodEnd) ? "" : `${tr("حتى", "until")} `}{endText(h.periodEnd, lang)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Sheet>
  );
}

/* ---------------- لوحة مالك المنصة ---------------- */
type OwnerTab = "summary" | "packages" | "shops" | "codes";

const STATUS: Record<ShopStatus, [string, string, string]> = {
  active: ["فعّال", "Active", "bg-[#E3F7EF] text-[#0F8A5F]"],
  trial: ["تجربة", "Trial", "bg-[#FFF4E5] text-[#9a6b0b]"],
  expiring: ["ينتهي قريباً", "Expiring", "bg-[#FFF0E0] text-[#C2410C]"],
  expired: ["منتهي", "Expired", "bg-[#FDECEC] text-[#B4232A]"],
  unlimited: ["مدى الحياة", "For life", "bg-[#EEF3FF] text-[#1D4ED8]"],
};

function Kpi({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-[var(--p-line)] bg-[var(--p-surface,#fff)] p-3">
      <div className="truncate text-[11px] text-[var(--p-muted)]">{label}</div>
      <div className={`num mt-1 truncate text-xl font-extrabold ${tone ?? ""}`} dir="ltr">{value}</div>
    </div>
  );
}

export function PlatformScreen({ notify }: { notify: Notify }) {
  const tr = useTr();
  const [tab, setTab] = useState<OwnerTab>("summary");
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [packages, setPackages] = useState<Package[]>([]);
  const [plans, setPlans] = useState<PlanLimit[]>([]);
  const [support, setSupport] = useState({ whatsapp: "", note: "" });
  const [trialDays, setTrialDays] = useState(3);
  const [ownerEmails, setOwnerEmails] = useState<string[]>([]);
  const [shops, setShops] = useState<OwnerShop[]>([]);

  const reload = useCallback(async () => {
    try {
      const [sm, pk, sh] = await Promise.all([ownerSummary(supabase), ownerPackages(supabase), ownerShops(supabase)]);
      setSummary(sm); setPackages(pk.packages); setPlans(pk.plans); setShops(sh);
      setSupport({ whatsapp: pk.whatsapp ?? "", note: pk.note ?? "" });
      setTrialDays(pk.trialDays); setOwnerEmails(pk.ownerEmails);
    } catch (e) { notify("err", errText(e, tr)); }
  }, [notify, tr]);
  useEffect(() => { void reload(); }, [reload]);

  const tabs: Array<[OwnerTab, string]> = [["summary", tr("الملخص", "Overview")], ["packages", tr("الباقات", "Plans")], ["shops", tr("المحلات", "Shops")], ["codes", tr("الأكواد", "Codes")]];
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <span className="grid h-11 w-11 place-items-center rounded-2xl bg-gradient-to-br from-[#F5C542] to-[#C9A227] text-white shadow"><Crown className="h-6 w-6" /></span>
        <div className="min-w-0">
          <h2 className="truncate text-xl font-extrabold">{tr("إدارة الاشتراكات", "Subscriptions")}</h2>
          <p className="text-[12px] text-[var(--p-muted)]">{tr("الباقات والأسعار والمحلات والأكواد", "Plans, prices, shops and codes")}</p>
          {ownerEmails.length > 0 && <p className="truncate text-[11px] font-semibold text-[#9a6b0b]" dir="ltr">{tr("المالك", "Owner")}: {ownerEmails.join(", ")}</p>}
        </div>
      </div>
      <div className="p-seg" role="tablist">
        {tabs.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}
      </div>
      {tab === "summary" && <OwnerSummary summary={summary} shops={shops} onGo={setTab} />}
      {tab === "packages" && <OwnerPackages packages={packages} plans={plans} support={support} trialDays={trialDays} notify={notify} onSaved={reload} />}
      {tab === "shops" && <OwnerShops shops={shops} packages={packages} notify={notify} onSaved={reload} />}
      {tab === "codes" && <OwnerCodes packages={packages} notify={notify} onIssued={reload} />}
    </div>
  );
}

function OwnerSummary({ summary, shops, onGo }: { summary: SalesSummary | null; shops: OwnerShop[]; onGo: (t: OwnerTab) => void }) {
  const tr = useTr();
  const lang = useLang();
  if (!summary) return <div className="tile p-4 text-sm text-[var(--p-muted)]">{tr("جارِ التحميل…", "Loading…")}</div>;
  const soon = shops.filter((s) => !s.test && shopStatus(s) === "expiring");
  const real = shops.filter((s) => !s.test).length;
  return (
    <div className="space-y-3">
      <div className="rounded-2xl bg-gradient-to-br from-[#1D4ED8] to-[#1E3A8A] p-4 text-white shadow-lg">
        <div className="text-[12px] opacity-90">{tr("إيراد هذا الشهر", "Revenue this month")}</div>
        <div className="num mt-1 text-3xl font-extrabold" dir="ltr">{money(summary.monthMinor)}</div>
        <div className="mt-2 flex gap-4 text-[12px] opacity-90">
          <span>{tr("هذه السنة", "This year")}: <b className="num" dir="ltr">{money(summary.yearMinor)}</b></span>
          <span>{tr("الإجمالي", "All time")}: <b className="num" dir="ltr">{money(summary.totalMinor)}</b></span>
        </div>
      </div>
      <button type="button" onClick={() => onGo("shops")} className="tile flex w-full items-center justify-between gap-3 p-4 text-start">
        <span><span className="block font-bold">{tr("محلات حقيقية", "Real shops")}</span>
          <span className="text-[12px] text-[var(--p-muted)]">{tr(`المحلات التجريبية (${shops.length - real}) لا تدخل في هذه الأرقام`, `Test shops (${shops.length - real}) are not in these figures`)}</span></span>
        <span className="num text-3xl font-extrabold text-[var(--p-royal)]">{real}</span>
      </button>
      <div className="grid grid-cols-2 gap-2">
        <Kpi label={tr("مشتركون فعّالون", "Active subscribers")} value={String(summary.active)} tone="text-[#0F8A5F]" />
        <Kpi label={tr("في التجربة", "On trial")} value={String(summary.trial)} tone="text-[#9a6b0b]" />
        <Kpi label={tr("ينتهي خلال 7 أيام", "Ending in 7 days")} value={String(summary.expiring7d)} tone="text-[#C2410C]" />
        <Kpi label={tr("منتهية", "Expired")} value={String(summary.expired)} tone="text-[#B4232A]" />
        <Kpi label={tr("عمليات دفع", "Payments")} value={String(summary.payments)} />
        <Kpi label={tr("أكواد لم تُستخدم", "Unused codes")} value={String(summary.codesUnused)} />
      </div>
      {soon.length > 0 && (
        <div className="tile p-4">
          <div className="mb-2 flex items-center gap-2 font-bold"><CalendarClock className="h-4 w-4 text-[#C2410C]" />{tr("تواصل معهم للتجديد", "Contact them to renew")}</div>
          <ul className="space-y-1 text-[13px]">
            {soon.slice(0, 8).map((s) => <li key={s.orgId} className="flex justify-between gap-2"><span className="truncate">{s.name}</span><span className="shrink-0 text-[var(--p-muted)]">{dateText(new Date(s.periodEnd!), lang)}</span></li>)}
          </ul>
          <button type="button" className="btn btn-soft mt-3 w-full" onClick={() => onGo("shops")}>{tr("فتح المحلات", "Open shops")}</button>
        </div>
      )}
    </div>
  );
}

const blank = (sort: number): Package => ({ code: "", nameAr: "", nameEn: "", planCode: "shop", months: 1, priceMinor: 0n, currency: "USD", badgeAr: null, badgeEn: null, sort, active: true, maxBranches: null, maxMembers: null });

function OwnerPackages({ packages, plans, support, trialDays, notify, onSaved }: { packages: Package[]; plans: PlanLimit[]; support: { whatsapp: string; note: string }; trialDays: number; notify: Notify; onSaved: () => Promise<void> }) {
  const tr = useTr();
  const [edit, setEdit] = useState<Package | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [price, setPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [wa, setWa] = useState(support.whatsapp);
  const [note, setNote] = useState(support.note);
  const [days, setDays] = useState(String(trialDays));
  useEffect(() => { setWa(support.whatsapp); setNote(support.note); }, [support]);
  useEffect(() => { setDays(String(trialDays)); }, [trialDays]);
  async function saveTrial() {
    try {
      const n = Number(days);
      await ownerSetTrialDays(supabase, n);
      notify("ok", tr(`التجربة المجانية للمحلات الجديدة: ${n} ${n === 1 ? "يوم" : "أيام"}`, `Free trial for new shops: ${n} days`));
      await onSaved();
    } catch (e) { notify("err", errText(e, tr)); }
  }

  function open(p: Package, fresh: boolean) { setEdit({ ...p }); setIsNew(fresh); setPrice(fresh ? "" : priceText(p.priceMinor)); }
  async function save() {
    if (!edit) return;
    const minor = parsePrice(price);
    if (minor === null) { notify("err", tr("اكتب السعر بالدولار، مثل 17 أو 9.99", "Type the price in dollars, like 17 or 9.99")); return; }
    if (!/^[a-z0-9_]{2,30}$/.test(edit.code)) { notify("err", tr("رمز الباقة: حروف إنجليزية صغيرة وأرقام فقط، مثل quarter", "Plan code: lowercase letters and digits, like quarter")); return; }
    if (!edit.nameAr.trim() || !edit.nameEn.trim()) { notify("err", tr("اكتب اسم الباقة بالعربية والإنجليزية", "Enter the plan name in Arabic and English")); return; }
    setBusy(true);
    try {
      await ownerSavePackage(supabase, { ...edit, priceMinor: minor });
      notify("ok", tr(`حُفظت باقة «${edit.nameAr}» بسعر $${priceText(minor)}`, `Saved «${edit.nameEn}» at $${priceText(minor)}`));
      setEdit(null); await onSaved();
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }
  async function toggle(p: Package) {
    try {
      await ownerSavePackage(supabase, { ...p, active: !p.active });
      notify("ok", p.active ? tr(`أُخفيت «${p.nameAr}» عن المحلات`, `«${p.nameEn}» hidden from shops`) : tr(`عُرضت «${p.nameAr}» للمحلات`, `«${p.nameEn}» shown to shops`));
      await onSaved();
    } catch (e) { notify("err", errText(e, tr)); }
  }
  async function saveSupport() {
    try { await ownerSetSupport(supabase, wa, note); notify("ok", tr("حُفظ رقم واتساب الاشتراكات", "Subscription WhatsApp saved")); await onSaved(); }
    catch (e) { notify("err", errText(e, tr)); }
  }

  return (
    <div className="space-y-3">
      {packages.map((p) => (
        <div key={p.code} className={`tile p-4 ${p.active ? "" : "opacity-60"}`}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate font-bold">{p.nameAr} <span className="text-[12px] font-normal text-[var(--p-muted)]" dir="ltr">· {p.code}</span></div>
              <div className="text-[12px] text-[var(--p-muted)]">{durationText(p.months, tr)} · {p.planCode}{p.badgeAr ? ` · ${p.badgeAr}` : ""}</div>
            </div>
            <div className="num shrink-0 text-xl font-extrabold" dir="ltr">${priceText(p.priceMinor)}</div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" className="btn btn-soft" onClick={() => open(p, false)}>{tr("تعديل", "Edit")}</button>
            <button type="button" className="btn btn-soft" onClick={() => void toggle(p)}>{p.active ? tr("إخفاء", "Hide") : tr("عرض", "Show")}</button>
          </div>
        </div>
      ))}
      <button type="button" className="btn btn-primary w-full !min-h-12" onClick={() => open(blank(packages.length + 1), true)}><Plus className="h-4 w-4" />{tr("باقة جديدة", "New plan")}</button>

      <div className="tile space-y-2 p-4">
        <div className="flex items-center gap-2 font-bold"><CalendarClock className="h-4 w-4 text-[#9a6b0b]" />{tr("التجربة المجانية", "Free trial")}</div>
        <p className="text-[12px] leading-5 text-[var(--p-muted)]">{tr("مدة التجربة لكل محل جديد. المحلات التي في التجربة الآن تبقى على تاريخها، وتعدّله من «المحلات».", "Trial length for every new shop. Shops already on trial keep their date; change it under «Shops».")}</p>
        <div className="flex items-center gap-2">
          <input className="field num !w-24 text-center !text-xl font-bold" dir="ltr" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, "").slice(0, 2))} aria-label={tr("أيام التجربة", "Trial days")} />
          <span className="text-sm">{tr("أيام", "days")}</span>
          <button type="button" className="btn btn-night ms-auto" onClick={() => void saveTrial()}>{tr("حفظ", "Save")}</button>
        </div>
      </div>

      <div className="tile space-y-2 p-4">
        <div className="flex items-center gap-2 font-bold"><MessageCircle className="h-4 w-4 text-[#0F8A4B]" />{tr("رقم واتساب للاشتراك", "WhatsApp for subscriptions")}</div>
        <p className="text-[12px] leading-5 text-[var(--p-muted)]">{tr("يضغط صاحب المحل «اشترك» فتفتح محادثة واتساب معك وفيها الباقة واسم المحل.", "Tapping «Subscribe» opens a WhatsApp chat with you, with the plan and shop name filled in.")}</p>
        <input className="field num" dir="ltr" inputMode="tel" placeholder="+963 9xx xxx xxx" value={wa} onChange={(e) => setWa(e.target.value)} aria-label={tr("رقم واتساب", "WhatsApp number")} />
        <input className="field" placeholder={tr("ملاحظة تظهر تحت الزر (طرق الدفع مثلاً)", "Note under the button (payment methods)")} value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
        <button type="button" className="btn btn-night w-full" onClick={() => void saveSupport()}>{tr("حفظ", "Save")}</button>
      </div>

      {edit && (
        <Sheet title={isNew ? tr("باقة جديدة", "New plan") : tr(`تعديل «${edit.nameAr}»`, `Edit «${edit.nameEn}»`)} onClose={() => setEdit(null)}>
          <div className="space-y-3">
            {isNew && (
              <label className="block"><span className="mb-1 block text-sm text-[var(--p-muted)]">{tr("رمز الباقة (إنجليزي، لا يتغير)", "Plan code (fixed)")}</span>
                <input className="field" dir="ltr" value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "") })} placeholder="quarter" /></label>
            )}
            <div className="grid grid-cols-2 gap-2">
              <label className="block min-w-0"><span className="mb-1 block text-sm text-[var(--p-muted)]">{tr("الاسم بالعربية", "Arabic name")}</span>
                <input className="field" value={edit.nameAr} onChange={(e) => setEdit({ ...edit, nameAr: e.target.value })} maxLength={60} /></label>
              <label className="block min-w-0"><span className="mb-1 block text-sm text-[var(--p-muted)]">{tr("الاسم بالإنجليزية", "English name")}</span>
                <input className="field" dir="ltr" value={edit.nameEn} onChange={(e) => setEdit({ ...edit, nameEn: e.target.value })} maxLength={60} /></label>
            </div>
            <div>
              <div className="mb-1 text-sm text-[var(--p-muted)]">{tr("مدة الباقة", "How long it lasts")}</div>
              <div className="seg">
                <button type="button" aria-pressed={edit.months !== LIFETIME} onClick={() => { if (edit.months === LIFETIME) setEdit({ ...edit, months: 12 }); }}>{tr("بالأشهر", "Months")}</button>
                <button type="button" aria-pressed={edit.months === LIFETIME} onClick={() => setEdit({ ...edit, months: LIFETIME })}>{tr("مدى الحياة", "For life")}</button>
              </div>
            </div>
            <div className={edit.months === LIFETIME ? "" : "grid grid-cols-2 gap-2"}>
              <label className="block min-w-0"><span className="mb-1 block text-sm text-[var(--p-muted)]">{edit.months === LIFETIME ? tr("السعر ($)، يُدفع مرة واحدة", "Price ($), paid once") : tr("السعر ($)", "Price ($)")}</span>
                <input className="field num !text-xl font-bold" dir="ltr" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="17" /></label>
              {edit.months !== LIFETIME && <label className="block min-w-0"><span className="mb-1 block text-sm text-[var(--p-muted)]">{tr("المدة بالأشهر", "Months")}</span>
                <input className="field num !text-xl font-bold" dir="ltr" inputMode="numeric" value={String(edit.months)} onChange={(e) => setEdit({ ...edit, months: Math.max(1, Math.min(36, Number(e.target.value.replace(/\D/g, "")) || 1)) })} /></label>}
            </div>
            <label className="block"><span className="mb-1 block text-sm text-[var(--p-muted)]">{tr("حدود الباقة", "Plan limits")}</span>
              <select className="field" value={edit.planCode} onChange={(e) => setEdit({ ...edit, planCode: e.target.value })}>
                {plans.map((pl) => <option key={pl.code} value={pl.code}>{pl.code} · {tr(`${pl.maxBranches} فروع، ${pl.maxMembers} موظفين`, `${pl.maxBranches} branches, ${pl.maxMembers} staff`)}</option>)}
              </select></label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block min-w-0"><span className="mb-1 block text-sm text-[var(--p-muted)]">{tr("شارة (اختياري)", "Badge (optional)")}</span>
                <input className="field" value={edit.badgeAr ?? ""} onChange={(e) => setEdit({ ...edit, badgeAr: e.target.value })} maxLength={30} placeholder={tr("الأوفر", "")} /></label>
              <label className="block min-w-0"><span className="mb-1 block text-sm text-[var(--p-muted)]">Badge (EN)</span>
                <input className="field" dir="ltr" value={edit.badgeEn ?? ""} onChange={(e) => setEdit({ ...edit, badgeEn: e.target.value })} maxLength={30} placeholder="Best value" /></label>
            </div>
            <label className="block"><span className="mb-1 block text-sm text-[var(--p-muted)]">{tr("الترتيب في القائمة", "Order in the list")}</span>
              <input className="field num" dir="ltr" inputMode="numeric" value={String(edit.sort)} onChange={(e) => setEdit({ ...edit, sort: Math.min(1000, Number(e.target.value.replace(/\D/g, "")) || 0) })} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />{tr("معروضة للمحلات", "Shown to shops")}</label>
            <p className="text-[12px] leading-5 text-[var(--p-muted)]">{tr("تغيير السعر لا يغيّر الأكواد المصدرة سابقاً ولا الاشتراكات الحالية.", "A new price doesn't change codes already issued or current subscriptions.")}</p>
            <button type="button" onClick={() => void save()} disabled={busy} className="btn btn-primary w-full !min-h-12">{busy ? "…" : tr("حفظ الباقة", "Save plan")}</button>
          </div>
        </Sheet>
      )}
    </div>
  );
}

function OwnerShops({ shops, packages, notify, onSaved }: { shops: OwnerShop[]; packages: Package[]; notify: Notify; onSaved: () => Promise<void> }) {
  const tr = useTr();
  const lang = useLang();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | ShopStatus>("all");
  const [kind, setKind] = useState<"all" | "real" | "test">("all");
  const [sel, setSel] = useState<OwnerShop | null>(null);
  const [pkg, setPkg] = useState("");
  const [note, setNote] = useState("");
  const [end, setEnd] = useState("");
  const [busy, setBusy] = useState(false);
  // «الكل» is every shop: a shop marked as a test keeps its place in the list, with a mark on it.
  const ofKind = useMemo(() => shops.filter((s) => kind === "all" || s.test === (kind === "test")), [shops, kind]);
  const rows = useMemo(() => ofKind.filter((s) => (filter === "all" || shopStatus(s) === filter) && s.name.toLowerCase().includes(q.trim().toLowerCase())), [ofKind, filter, q]);
  const counts = useMemo(() => { const c: Record<string, number> = { all: ofKind.length }; for (const s of ofKind) { const k = shopStatus(s); c[k] = (c[k] ?? 0) + 1; } return c; }, [ofKind]);
  const tests = shops.filter((s) => s.test).length;

  function open(s: OwnerShop) { setSel(s); setPkg(packages.find((p) => p.active)?.code ?? packages[0]?.code ?? ""); setNote(""); setEnd(s.periodEnd && !isLifetime(s.periodEnd) ? s.periodEnd.slice(0, 10) : ""); }
  async function grant() {
    if (!sel || !pkg) return;
    const p = packages.find((x) => x.code === pkg);
    if (!window.confirm(tr(`تمديد «${sel.name}» بباقة ${p?.nameAr} (${p ? money(p.priceMinor) : ""})؟ يُسجَّل كدفعة.`, `Extend «${sel.name}» with ${p?.nameEn} (${p ? money(p.priceMinor) : ""})? It is logged as a payment.`))) return;
    setBusy(true);
    try { const e = await ownerGrant(supabase, sel.orgId, pkg, note); notify("ok", isLifetime(e) ? tr(`«${sel.name}» مشترك مدى الحياة`, `«${sel.name}» is subscribed for life`) : tr(`مُدِّد «${sel.name}» حتى ${dateText(new Date(e), "ar")}`, `«${sel.name}» extended to ${dateText(new Date(e), "en")}`)); setSel(null); await onSaved(); }
    catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }
  async function mark(test: boolean) {
    if (!sel || sel.test === test) return;
    setBusy(true);
    try {
      await ownerMarkTest(supabase, sel.orgId, test);
      setSel({ ...sel, test }); // the shop stays open and shows the new choice
      notify("ok", test ? tr(`«${sel.name}» تجريبي، خارج الأرقام`, `«${sel.name}» is a test, out of the figures`) : tr(`«${sel.name}» محل حقيقي`, `«${sel.name}» is a real shop`));
      await onSaved();
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }
  async function setEndDate(stop: boolean, forever = false) {
    if (!sel) return;
    const d = forever ? new Date("2126-12-31T12:00:00Z") : stop ? new Date(Date.now() - 60_000) : new Date(`${end}T23:59:59`);
    if (!stop && Number.isNaN(d.getTime())) { notify("err", tr("اختر تاريخاً", "Pick a date")); return; }
    if (stop && !window.confirm(tr(`إيقاف «${sel.name}» الآن؟ بياناته تبقى محفوظة ولا يستطيع تسجيل عمليات جديدة.`, `Stop «${sel.name}» now? Data stays; new transactions are blocked.`))) return;
    if (forever && !window.confirm(tr(`جعل اشتراك «${sel.name}» مدى الحياة؟ لا يُسجَّل كدفعة.`, `Make «${sel.name}» subscribed for life? It is not logged as a payment.`))) return;
    setBusy(true);
    try { await ownerSetEnd(supabase, sel.orgId, d, note); notify("ok", stop ? tr(`أُوقف «${sel.name}»`, `«${sel.name}» stopped`) : isLifetime(d) ? tr(`«${sel.name}» مشترك مدى الحياة`, `«${sel.name}» is subscribed for life`) : tr(`ينتهي «${sel.name}» في ${dateText(d, "ar")}`, `«${sel.name}» ends ${dateText(d, "en")}`)); setSel(null); await onSaved(); }
    catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }

  const chips: Array<["all" | ShopStatus, string]> = [["all", tr("كل الحالات", "Any status")], ["active", STATUS.active[lang === "en" ? 1 : 0]], ["trial", STATUS.trial[lang === "en" ? 1 : 0]], ["expiring", STATUS.expiring[lang === "en" ? 1 : 0]], ["expired", STATUS.expired[lang === "en" ? 1 : 0]], ["unlimited", STATUS.unlimited[lang === "en" ? 1 : 0]]];
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 rounded-xl border border-[var(--p-line)] bg-[var(--p-surface,#fff)] px-3">
        <Search className="h-4 w-4 text-[var(--p-muted)]" />
        <input className="h-11 min-w-0 flex-1 bg-transparent outline-none" value={q} onChange={(e) => setQ(e.target.value)} placeholder={tr("ابحث عن محل", "Search shops")} />
      </label>
      <div className="seg" role="group" aria-label={tr("نوع المحل", "Kind of shop")}>
        {([["all", tr("الكل", "All"), shops.length], ["real", tr("حقيقي", "Real"), shops.length - tests], ["test", tr("تجريبي", "Test"), tests]] as const).map(([id, label, n]) => (
          <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>{label} {n}</button>
        ))}
      </div>
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {chips.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setFilter(id)} className={`shrink-0 rounded-full border px-3 py-1 text-[12px] font-semibold ${filter === id ? "border-[var(--p-royal,#1D4ED8)] bg-[var(--p-royal,#1D4ED8)] text-white" : "border-[var(--p-line)]"}`}>
            {label} {counts[id] ?? 0}
          </button>
        ))}
      </div>
      <ul className="space-y-2">
        {rows.map((s) => {
          const st = shopStatus(s);
          return (
            <li key={s.orgId}>
              <button type="button" onClick={() => open(s)} className="tile flex w-full items-center gap-3 p-3 text-start">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold">{s.name}</span>
                  <span className="text-[11px] text-[var(--p-muted)]">
                    {s.periodEnd && !isLifetime(s.periodEnd) ? `${tr("حتى", "until")} ${dateText(new Date(s.periodEnd), lang)}` : tr("مدى الحياة", "For life")} · {tr(`${s.members} عضو`, `${s.members} members`)}
                    {s.paidMinor > 0n && <> · <span className="num" dir="ltr">{money(s.paidMinor)}</span></>}
                  </span>
                  {s.ownerEmail && <span className="block truncate text-[11px] text-[var(--p-muted)]" dir="ltr">{s.ownerEmail}</span>}
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <span className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${s.test ? "border-dashed border-[var(--p-gold,#9a6b0b)] text-[var(--p-gold,#9a6b0b)]" : "border-[var(--p-royal,#1D4ED8)] text-[var(--p-royal,#1D4ED8)]"}`}>{s.test ? tr("تجريبي", "Test") : tr("حقيقي", "Real")}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${STATUS[st][2]}`}>{STATUS[st][lang === "en" ? 1 : 0]}</span>
                </span>
              </button>
            </li>
          );
        })}
        {!rows.length && <li className="tile p-4 text-sm text-[var(--p-muted)]">{kind === "real" && filter === "all" && !q.trim() ? tr("لا محل حقيقياً بعد. يظهر هنا أول من يسجّل، ويصلك إشعار به.", "No real shop yet. The first to sign up shows here, with an alert on your phone.") : tr("لا توجد محلات بهذا البحث.", "No shops match.")}</li>}
      </ul>

      {sel && (
        <Sheet title={sel.name} onClose={() => setSel(null)}>
          <div className="space-y-3">
            <div className="tile space-y-2 p-3">
              <b className="block text-[15px]">{tr("نوع الحساب", "Kind of account")}</b>
              <div className="seg" role="group" aria-label={tr("نوع الحساب", "Kind of account")}>
                <button type="button" disabled={busy} aria-pressed={!sel.test} onClick={() => void mark(false)}>{tr("حقيقي", "Real")}</button>
                <button type="button" disabled={busy} aria-pressed={sel.test} onClick={() => void mark(true)}>{tr("تجريبي", "Test")}</button>
              </div>
              <p className="text-[12px] text-[var(--p-muted)]">{sel.test ? tr("لا يدخل في أرقام المبيعات. بياناته كما هي، ويبقى في القائمة.", "Not in the sales figures. Its data is untouched and it stays in the list.") : tr("يدخل في أرقام المبيعات.", "Counted in the sales figures.")}</p>
            </div>
            {sel.ownerEmail && (
              <a href={`mailto:${sel.ownerEmail}`} className="tile block truncate p-3 text-sm font-semibold text-[var(--p-royal,#1D4ED8)]" dir="ltr">{sel.ownerEmail}</a>
            )}
            <div className="grid grid-cols-3 gap-2 text-center">
              <Kpi label={tr("الحالة", "Status")} value={STATUS[shopStatus(sel)][lang === "en" ? 1 : 0]} />
              <Kpi label={tr("الأعضاء", "Members")} value={String(sel.members)} />
              <Kpi label={tr("دفع", "Paid")} value={money(sel.paidMinor)} />
            </div>
            <div className="tile space-y-2 p-4">
              <div className="font-bold">{tr("تمديد بباقة (دفع نقداً أو تحويل)", "Extend with a plan (cash or transfer)")}</div>
              <select className="field" value={pkg} onChange={(e) => setPkg(e.target.value)} aria-label={tr("الباقة", "Plan")}>
                {packages.map((p) => <option key={p.code} value={p.code}>{p.nameAr} · ${priceText(p.priceMinor)}{p.active ? "" : tr(" (مخفية)", " (hidden)")}</option>)}
              </select>
              <input className="field" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder={tr("ملاحظة (مثلاً: دفع نقداً)", "Note (e.g. paid cash)")} />
              <button type="button" disabled={busy || !pkg} onClick={() => void grant()} className="btn btn-primary w-full !min-h-12">{tr("تمديد الاشتراك", "Extend subscription")}</button>
            </div>
            <div className="tile space-y-2 p-4">
              <div className="font-bold">{tr("تعديل تاريخ الانتهاء", "Change the end date")}</div>
              <input type="date" className="field num" dir="ltr" value={end} onChange={(e) => setEnd(e.target.value)} aria-label={tr("تاريخ الانتهاء", "End date")} />
              <div className="grid grid-cols-2 gap-2">
                <button type="button" disabled={busy || !end} onClick={() => void setEndDate(false)} className="btn btn-soft">{tr("حفظ التاريخ", "Save date")}</button>
                <button type="button" disabled={busy} onClick={() => void setEndDate(true)} className="btn btn-soft !text-[var(--pome,#E5484D)]">{tr("إيقاف الآن", "Stop now")}</button>
              </div>
              {sel.planCode === "free"
                ? <p className="text-[12px] leading-5 text-[var(--p-muted)]">{tr("لجعله مدى الحياة، مدّده بباقة «مدى الحياة» من الأعلى حتى يأخذ حدودها.", "To make it for life, extend it with a lifetime plan above so it gets that plan's limits.")}</p>
                : <button type="button" disabled={busy || shopStatus(sel) === "unlimited"} onClick={() => void setEndDate(false, true)} className="btn btn-soft w-full">{shopStatus(sel) === "unlimited" ? tr("مشترك مدى الحياة", "Subscribed for life") : tr("اجعله مدى الحياة", "Make it for life")}</button>}
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
}

function OwnerCodes({ packages, notify, onIssued }: { packages: Package[]; notify: Notify; onIssued: () => Promise<void> }) {
  const tr = useTr();
  const [pkg, setPkg] = useState("");
  const [count, setCount] = useState(5);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const chosen = packages.find((p) => p.code === (pkg || packages[0]?.code));
  async function issue() {
    if (!chosen) return;
    setBusy(true);
    try {
      const c = await ownerIssuePackageCodes(supabase, chosen.code, count);
      setCodes(c); notify("ok", tr(`أُصدر ${c.length} كود لباقة ${chosen.nameAr}`, `Issued ${c.length} codes for ${chosen.nameEn}`)); await onIssued();
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }
  const text = codes.length && chosen
    ? tr(`أكواد تفعيل سما بزنس · ${chosen.nameAr} ($${priceText(chosen.priceMinor)})\n`, `Sama Business codes · ${chosen.nameEn} ($${priceText(chosen.priceMinor)})\n`) + codes.map(formatCode).join("\n")
    : "";
  return (
    <div className="space-y-3">
      <div className="tile space-y-3 p-4">
        <div className="mb-1 text-sm text-[var(--p-muted)]">{tr("الباقة", "Plan")}</div>
        <div className="grid grid-cols-1 gap-2">
          {packages.map((p) => (
            <button key={p.code} type="button" onClick={() => setPkg(p.code)} aria-pressed={chosen?.code === p.code}
              className={`flex items-center justify-between rounded-xl border-2 px-3 py-2 ${chosen?.code === p.code ? "border-[var(--p-royal,#1D4ED8)]" : "border-[var(--p-line)]"}`}>
              <span className="font-semibold">{p.nameAr} · {durationText(p.months, tr)}</span><span className="num font-bold" dir="ltr">${priceText(p.priceMinor)}</span>
            </button>
          ))}
        </div>
        <div>
          <div className="mb-1 text-sm text-[var(--p-muted)]">{tr("عدد الأكواد", "Number of codes")}</div>
          <div className="seg">{[1, 5, 10, 20].map((n) => <button key={n} aria-pressed={count === n} onClick={() => setCount(n)}>{n}</button>)}</div>
        </div>
        <button onClick={() => void issue()} disabled={busy || !chosen} className="btn btn-primary w-full !min-h-12"><KeyRound className="h-4 w-4" />{busy ? tr("جارِ الإصدار…", "Issuing…") : tr("إصدار", "Issue")}</button>
      </div>
      {codes.length > 0 && (
        <div className="tile p-4">
          <p className="mb-2 text-[13px] leading-6 text-[var(--p-muted)]">{tr("كل كود يُستخدم مرة واحدة ولن يُعرض مرة ثانية: شاركه أو انسخه الآن.", "Each code works once and won't be shown again: share or copy it now.")}</p>
          <ul className="num space-y-1 text-center text-lg font-bold tracking-wider" dir="ltr">{codes.map((c) => <li key={c}>{formatCode(c)}</li>)}</ul>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button className="btn btn-night" onClick={() => void shareText(tr("أكواد سما", "Sama codes"), text)}><Share2 className="h-4 w-4" />{tr("مشاركة", "Share")}</button>
            <button className="btn btn-soft" onClick={() => void navigator.clipboard?.writeText(text).then(() => notify("ok", tr("نُسخت الأكواد", "Codes copied")))}><Copy className="h-4 w-4" />{tr("نسخ", "Copy")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
