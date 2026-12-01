"use client";
import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Share2, Trash2, UserPlus } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { shareText } from "@/lib/native-share";
import {
  addStaff, formatCode, issueCodes, listStaff, redeemCode, removeStaff, subscriptionState,
  type ShopContext, type StaffMember,
} from "@/lib/shop";
import { daysText, useLang, useTr, type Lang, type Tr } from "@/components/premium/i18n";
import { Sheet, type Notify } from "./ShopScreens";
import { dateText, planName, roleName } from "./ShopBits";

const errText = (e: unknown, tr?: Tr) => (e instanceof Error ? e.message : tr ? tr("حدث خطأ", "Something went wrong") : "حدث خطأ");

export function canManage(ctx: ShopContext) {
  return ctx.role === "owner" || ctx.role === "admin";
}

export function subscriptionLine(ctx: ShopContext, lang: Lang = "ar"): string {
  const s = subscriptionState(ctx.planCode, ctx.periodEnd);
  const plan = planName(ctx.planCode, lang);
  if (lang === "en") {
    if (s.kind === "unlimited") return `${plan}: no expiry date`;
    if (s.kind === "expired") return "Subscription expired";
    if (s.kind === "trial") return `Free trial: ${daysText("en", s.daysLeft ?? 0)} left`;
    return `${plan} until ${dateText(s.until!, "en")}`;
  }
  if (s.kind === "unlimited") return `${plan}: بلا تاريخ انتهاء`;
  if (s.kind === "expired") return "انتهى الاشتراك";
  if (s.kind === "trial") return `تجربة مجانية: باقي ${s.daysLeft} ${s.daysLeft === 1 ? "يوم" : "أيام"}`;
  return `${plan} حتى ${dateText(s.until!, "ar")}`;
}

/* ---------------- الاشتراك ---------------- */
export function SubscriptionSheet({ ctx, notify, onClose, onChanged }: { ctx: ShopContext; notify: Notify; onClose: () => void; onChanged: () => void }) {
  const tr = useTr();
  const lang = useLang();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const s = subscriptionState(ctx.planCode, ctx.periodEnd);
  async function redeem() {
    setBusy(true);
    try {
      const end = await redeemCode(supabase, ctx, code);
      notify("ok", tr(`تم التفعيل حتى ${dateText(new Date(end), "ar")}`, `Activated until ${dateText(new Date(end), "en")}`));
      setCode("");
      onChanged();
      onClose();
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }
  return (
    <Sheet title={tr("الاشتراك", "Subscription")} onClose={onClose}>
      <div className={`tile mb-3 p-4 ${s.kind === "expired" ? "!border-[var(--pome)]" : ""}`}>
        <div className="text-sm text-[var(--muted)]">{tr("الحالة", "Status")}</div>
        <div className={`mt-1 text-lg font-bold ${s.kind === "expired" ? "text-[var(--pome)]" : ""}`}>{subscriptionLine(ctx, lang)}</div>
        {s.kind === "expired" && <p className="mt-2 text-sm leading-6">{tr("بياناتك محفوظة كما هي وتستطيع رؤيتها. لتسجيل بيع أو شراء جديد أدخل كود التفعيل.", "Your data is safe and still viewable. Enter an activation code to record new sales or purchases.")}</p>}
      </div>
      {canManage(ctx) ? (
        <div className="tile p-4">
          <label htmlFor="act-code" className="mb-1 block text-sm text-[var(--muted)]">{tr("كود التفعيل من الوكيل", "Activation code from your reseller")}</label>
          <input id="act-code" className="field num tracking-widest" dir="ltr" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX" />
          <button onClick={() => void redeem()} disabled={busy || code.trim().length < 6} className="btn btn-primary mt-3 w-full !min-h-12"><KeyRound className="h-4 w-4" />{busy ? tr("جارِ التفعيل…", "Activating…") : tr("تفعيل", "Activate")}</button>
        </div>
      ) : <p className="text-sm text-[var(--muted)]">{tr("التفعيل يقوم به صاحب المحل أو المدير.", "Only the shop owner or a manager can activate.")}</p>}
    </Sheet>
  );
}

/* ---------------- الموظفون ---------------- */
export function StaffSheet({ ctx, notify, onClose }: { ctx: ShopContext; notify: Notify; onClose: () => void }) {
  const tr = useTr();
  const lang = useLang();
  const [rows, setRows] = useState<StaffMember[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"cashier" | "accountant" | "admin">("cashier");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setRows(await listStaff(supabase, ctx)); } catch (e) { notify("err", errText(e, tr)); }
  }, [ctx, notify, tr]);
  useEffect(() => { void load(); }, [load]);

  async function add() {
    setBusy(true);
    try {
      await addStaff(supabase, ctx, email, role);
      notify("ok", tr(`أُضيف ${email.trim()} بصفة ${roleName(role, "ar")}`, `Added ${email.trim()} as ${roleName(role, "en")}`));
      setEmail("");
      await load();
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }
  async function remove(m: StaffMember) {
    if (!window.confirm(tr(`إزالة ${m.email} من المحل؟`, `Remove ${m.email} from the shop?`))) return;
    try { await removeStaff(supabase, ctx, m.userId); notify("ok", tr("أُزيل الموظف", "Staff member removed")); await load(); }
    catch (e) { notify("err", errText(e, tr)); }
  }

  return (
    <Sheet title={tr("الموظفون", "Staff")} onClose={onClose}>
      <ul className="tile mb-3 divide-y divide-[var(--line)]">
        {rows.map((m) => (
          <li key={m.userId} className="flex items-center gap-3 px-4 py-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold" dir="ltr">{m.email}</span>
              <span className="text-xs text-[var(--muted)]">{roleName(m.role, lang)}{m.isMe ? tr(" (أنت)", " (you)") : ""}</span>
            </span>
            {!m.isMe && m.role !== "owner" && (
              <button onClick={() => void remove(m)} className="p-2 text-[var(--muted)]" aria-label={tr(`إزالة ${m.email}`, `Remove ${m.email}`)}><Trash2 className="h-4 w-4" /></button>
            )}
          </li>
        ))}
        {!rows.length && <li className="px-4 py-3 text-sm text-[var(--muted)]">{tr("جارِ التحميل…", "Loading…")}</li>}
      </ul>
      <div className="tile space-y-2 p-4">
        <div className="font-bold">{tr("إضافة موظف", "Add staff member")}</div>
        <p className="text-[13px] leading-6 text-[var(--muted)]">
          {tr(
            "ينزّل الموظف التطبيق وينشئ حساباً ببريده، ثم تكتب بريده هنا. الكاشير يبيع ويقبض الديون، ولا يرى الأرباح ولا يسجّل مشتريات أو مصاريف.",
            "Your staff member installs the app and signs up with their email, then you enter that email here. A cashier can sell and collect debts, but can't see profits or record purchases or expenses.",
          )}
        </p>
        <input className="field" type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="employee@gmail.com" />
        <div className="seg">
          {(["cashier", "accountant", "admin"] as const).map((r) => (
            <button key={r} aria-pressed={role === r} onClick={() => setRole(r)}>{roleName(r, lang)}</button>
          ))}
        </div>
        <button onClick={() => void add()} disabled={busy || !email.trim()} className="btn btn-primary w-full !min-h-12"><UserPlus className="h-4 w-4" />{busy ? tr("جارِ الإضافة…", "Adding…") : tr("إضافة", "Add")}</button>
      </div>
    </Sheet>
  );
}

/* ---------------- إصدار أكواد (صاحب المنصة) ---------------- */
export function CodesSheet({ notify, onClose }: { notify: Notify; onClose: () => void }) {
  const tr = useTr();
  const lang = useLang();
  const [plan, setPlan] = useState<"shop" | "mall">("shop");
  const [months, setMonths] = useState(1);
  const [count, setCount] = useState(5);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  async function issue() {
    setBusy(true);
    try {
      const c = await issueCodes(supabase, plan, months, count);
      setCodes(c);
      notify("ok", tr(`أُصدر ${c.length} كود`, `Issued ${c.length} ${c.length === 1 ? "code" : "codes"}`));
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }
  const text = codes.length
    ? tr(
      `أكواد تفعيل سما: ${planName(plan, "ar")}، ${months} ${months === 1 ? "شهر" : "أشهر"}\n`,
      `Sama activation codes: ${planName(plan, "en")}, ${months} ${months === 1 ? "month" : "months"}\n`,
    ) + codes.map(formatCode).join("\n")
    : "";
  return (
    <Sheet title={tr("إصدار أكواد للوكلاء", "Issue reseller codes")} onClose={onClose}>
      <div className="tile space-y-3 p-4">
        <div>
          <div className="mb-1 text-sm text-[var(--muted)]">{tr("الباقة", "Plan")}</div>
          <div className="seg">
            <button aria-pressed={plan === "shop"} onClick={() => setPlan("shop")}>{planName("shop", lang)}</button>
            <button aria-pressed={plan === "mall"} onClick={() => setPlan("mall")}>{planName("mall", lang)}</button>
          </div>
        </div>
        <div>
          <div className="mb-1 text-sm text-[var(--muted)]">{tr("المدة", "Duration")}</div>
          <div className="seg">
            {[1, 3, 6, 12].map((m) => <button key={m} aria-pressed={months === m} onClick={() => setMonths(m)}>{m === 1 ? tr("شهر", "1 month") : m === 12 ? tr("سنة", "1 year") : tr(`${m} أشهر`, `${m} months`)}</button>)}
          </div>
        </div>
        <div>
          <div className="mb-1 text-sm text-[var(--muted)]">{tr("عدد الأكواد", "Number of codes")}</div>
          <div className="seg">
            {[1, 5, 10, 20].map((n) => <button key={n} aria-pressed={count === n} onClick={() => setCount(n)}>{n}</button>)}
          </div>
        </div>
        <button onClick={() => void issue()} disabled={busy} className="btn btn-primary w-full !min-h-12">{busy ? tr("جارِ الإصدار…", "Issuing…") : tr("إصدار", "Issue")}</button>
      </div>
      {codes.length > 0 && (
        <div className="tile mt-3 p-4">
          <p className="mb-2 text-[13px] leading-6 text-[var(--muted)]">{tr("كل كود يُستخدم مرة واحدة. لا يُعرض مرة ثانية، فشاركه أو انسخه الآن.", "Each code works once and won't be shown again, so share or copy it now.")}</p>
          <ul className="num space-y-1 text-center text-lg font-bold tracking-wider" dir="ltr">
            {codes.map((c) => <li key={c}>{formatCode(c)}</li>)}
          </ul>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button className="btn btn-night" onClick={() => void shareText(tr("أكواد سما", "Sama codes"), text)}><Share2 className="h-4 w-4" />{tr("مشاركة", "Share")}</button>
            <button className="btn btn-soft" onClick={() => void navigator.clipboard?.writeText(text).then(() => notify("ok", tr("نُسخت الأكواد", "Codes copied")))}><Copy className="h-4 w-4" />{tr("نسخ", "Copy")}</button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
