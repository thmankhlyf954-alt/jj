"use client";
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useLang, useTr, type Lang } from "./i18n";
import { Icon3D, type Icon3DName, type Icon3DTone } from "./Icon3D";

export type Appearance = "light" | "dark" | "system";
export const APP_VERSION = "6.0.0";

function Row({ icon, tile, title, hint, onClick, end }: { icon: Icon3DName; tile?: Icon3DTone; title: string; hint?: string; onClick?: () => void; end?: ReactNode }) {
  const lang = useLang();
  const Chevron = lang === "ar" ? ChevronLeft : ChevronRight;
  const inner = (
    <>
      <Icon3D name={icon} tile={tile} size={42} />
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-bold">{title}</span>
        {hint && <span className="block truncate text-[12.5px] text-[var(--p-muted)]">{hint}</span>}
      </span>
      {end ?? (onClick && <Chevron className="h-5 w-5 text-[var(--p-muted)]" />)}
    </>
  );
  return onClick
    ? <button type="button" onClick={onClick} className="p-row !px-3 !py-3">{inner}</button>
    : <div className="p-row !px-3 !py-3">{inner}</div>;
}

export function SettingsScreen({ appearance, setAppearance, lang, setLang, planLine, onSubscription, onStaff, onCodes, onPro, onFx, fxLine, onDoctor, onSignOut, email, orgName, currency }: {
  appearance: Appearance; setAppearance: (a: Appearance) => void; lang: Lang; setLang: (l: Lang) => void;
  planLine: string; onSubscription: () => void; onStaff: (() => void) | null; onCodes: (() => void) | null; onPro: (() => void) | null; onFx: (() => void) | null;
  onSignOut: () => void; email: string; orgName: string; currency: string;
  /** Current two-currency state, e.g. "SYP + USD · 1$ = 13,000"; empty when off. */
  fxLine?: string;
  /** Opens «إصلاح التطبيق» (check every part, fix what it can, report the rest). */
  onDoctor?: () => void;
}) {
  const tr = useTr();
  const seg = <T extends string>(value: T, set: (v: T) => void, opts: Array<{ id: T; label: string }>, label: string) => (
    <div className="p-seg" role="group" aria-label={label}>
      {opts.map((o) => <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => set(o.id)}>{o.label}</button>)}
    </div>
  );
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <section className="p-card p-rise flex items-center gap-4 p-4">
        <span className="p-avatar h-14 w-14 text-[22px]">{(orgName.trim()[0] ?? "S").toUpperCase()}</span>
        <div className="min-w-0">
          <div className="truncate text-[18px] font-bold">{orgName}</div>
          <div className="truncate text-[13px] text-[var(--p-muted)]" dir="ltr">{email}</div>
          <div className="mt-1 text-[12px] text-[var(--p-muted)]">{tr("عملة المحل", "Shop currency")}: <span className="num font-semibold">{currency}</span></div>
        </div>
      </section>

      <section className="p-card p-rise p-rise-2 p-2">
        <div className="px-3 pb-1 pt-2 text-[12px] font-bold text-[var(--p-muted)]">{tr("المظهر واللغة", "Appearance & language")}</div>
        <Row icon={appearance === "dark" ? "moon" : "sun"} title={tr("المظهر", "Appearance")} hint={tr("الوضع الليلي مريح في الإضاءة الخافتة", "Dark mode is easier in low light")}
          end={seg(appearance, setAppearance, [{ id: "light", label: tr("فاتح", "Light") }, { id: "dark", label: tr("ليلي", "Dark") }, { id: "system", label: tr("تلقائي", "Auto") }], tr("المظهر", "Appearance"))} />
        <Row icon="language" title={tr("اللغة", "Language")} hint={tr("العربية من اليمين، والإنجليزية من اليسار", "Arabic right-to-left, English left-to-right")}
          end={seg(lang, setLang, [{ id: "ar", label: "العربية" }, { id: "en", label: "English" }], tr("اللغة", "Language"))} />
      </section>

      {onFx && (
        <section className="p-card p-rise p-rise-2 p-2">
          <div className="px-3 pb-1 pt-2 text-[12px] font-bold text-[var(--p-muted)]">{tr("العملات", "Currencies")}</div>
          <Row icon="revenue" tile="green" title={tr("البيع بعملتين", "Two currencies")}
            hint={fxLine ? `${tr("مفعّل", "On")} · ${fxLine}` : tr(`غير مفعّل · ${currency} فقط. اضغط لإضافة الدولار أو الليرة`, `Off · ${currency} only. Tap to add a second currency`)}
            onClick={onFx} end={<span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${fxLine ? "bg-[var(--p-green-soft,#E3F7EF)] text-[var(--p-green,#18B879)]" : "bg-[var(--p-surface)] text-[var(--p-muted)]"}`}>{fxLine ? tr("مفعّل", "On") : tr("مغلق", "Off")}</span>} />
        </section>
      )}

      <section className="p-card p-rise p-rise-3 p-2">
        <div className="px-3 pb-1 pt-2 text-[12px] font-bold text-[var(--p-muted)]">{tr("الحساب والاشتراك", "Account & subscription")}</div>
        <Row icon="subscription" tile="gold" title={tr("الاشتراك والباقات", "Subscription & plans")} hint={planLine} onClick={onSubscription} />
        {onStaff && <Row icon="employees" tile="blue" title={tr("الموظفون والصلاحيات", "Staff & roles")} hint={tr("أضف كاشير أو محاسب ببريده", "Add a cashier or accountant by email")} onClick={onStaff} />}
        {onCodes && <Row icon="crown" tile="purple" title={tr("إدارة الاشتراكات", "Manage subscriptions")} hint={tr("الباقات والأسعار والمحلات والأكواد · لمالك المنصة", "Plans, prices, shops, codes · platform owner")} onClick={onCodes} />}
        {onPro && <Row icon="settings" tile="navy" title={tr("الشركة والعملات والإقفال", "Company, currencies & closing")} hint={tr("العملات المفعلة، إقفال الفترة، فحص النظام", "Enabled currencies, period closing, system check")} onClick={onPro} />}
        {onDoctor && <Row icon="settings" tile="blue" title={tr("إصلاح التطبيق", "Repair the app")} hint={tr("يفحص كل جزء، يصلح الأعطال، ويُبلغ بما لا يُصلح", "Checks every part, fixes problems, reports the rest")} onClick={onDoctor} />}
        <Row icon="logout" tile="red" title={tr("تسجيل الخروج", "Sign out")} onClick={onSignOut} />
      </section>

      <p className="pb-2 text-center text-[12px] text-[var(--p-muted)]">Sama Business Premium · <span className="num">v{APP_VERSION}</span></p>
    </div>
  );
}

const GUIDE: Array<{ icon: Icon3DName; ar: [string, string]; en: [string, string] }> = [
  { icon: "sales", ar: ["البيع", "اضغط «إضافة عملية» ثم «بيع»، اختر الأصناف أو امسح الباركود، ثم «إتمام البيع». يُطبع الإيصال ويمكن إرساله بواتساب."], en: ["Selling", "Tap Add → Sell, pick items or scan a barcode, then Checkout. Print or WhatsApp the receipt."] },
  { icon: "purchases", ar: ["الشراء", "سجّل ما تشتريه بسعر الشراء حتى يُحسب ربحك وتكلفة المخزون بدقة."], en: ["Buying", "Record purchases at cost so profit and stock value stay exact."] },
  { icon: "debts", ar: ["الديون", "البيع أو الشراء بالدَّين يُسجّل على الزبون أو المورد، وتقبضه أو تدفعه لاحقاً من «الديون»."], en: ["Debts", "Credit sales and purchases land on the customer or supplier; settle them later under Debts."] },
  { icon: "expenses", ar: ["المصروفات", "الإيجار والكهرباء والرواتب تُخصم من ربحك تلقائياً."], en: ["Expenses", "Rent, utilities and wages are deducted from profit automatically."] },
  { icon: "reports", ar: ["التقارير", "اللوحة الرئيسية تعرض الأداء لآخر 7 أو 30 يوماً أو 12 شهراً، والقوائم المالية الكاملة في «التقارير والتحليلات»."], en: ["Reports", "The dashboard shows 7/30-day and 12-month performance; full statements live under Reports & analytics."] },
];

export function HelpScreen() {
  const tr = useTr();
  const lang = useLang();
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <section className="p-welcome p-rise">
        <div className="relative z-[1] flex items-center gap-4">
          <Icon3D name="support" size={64} />
          <div>
            <h2 className="text-[20px] font-bold">{tr("مركز المساعدة", "Help center")}</h2>
            <p className="text-[13px] leading-6 text-white/80">{tr("كل ما تحتاجه لتبدأ خلال دقائق.", "Everything you need to get going in minutes.")}</p>
          </div>
        </div>
      </section>
      <section className="p-card p-rise p-rise-2 divide-y divide-[var(--p-line)]">
        {GUIDE.map((g) => {
          const [title, body] = lang === "en" ? g.en : g.ar;
          return (
            <div key={g.icon} className="flex gap-3 p-4">
              <Icon3D name={g.icon} size={40} />
              <div><h3 className="font-bold">{title}</h3><p className="mt-1 text-[13.5px] leading-6 text-[var(--p-muted)]">{body}</p></div>
            </div>
          );
        })}
      </section>
      <section className="p-card p-rise p-rise-3 p-4">
        <h3 className="mb-2 flex items-center gap-2 font-bold"><Icon3D name="invoice" size={28} />{tr("سجل التحديثات", "What's new")} · <span className="num">v{APP_VERSION}</span></h3>
        <ul className="list-disc space-y-1 ps-5 text-[13.5px] leading-6 text-[var(--p-muted)]">
          <li>{tr("واجهة Premium جديدة للكمبيوتر والهاتف بنفس النسخة.", "New Premium interface for desktop and phone in one app.")}</li>
          <li>{tr("لوحة مؤشرات مع مقارنة بالفترة السابقة ورسوم تفاعلية.", "Dashboard with period comparison and interactive charts.")}</li>
          <li>{tr("بحث شامل، إشعارات، وضع ليلي، ودعم الإنجليزية.", "Global search, alerts, dark mode and English.")}</li>
          <li>{tr("شاشة العملاء والموردين.", "Customers & suppliers screen.")}</li>
        </ul>
      </section>
    </div>
  );
}
