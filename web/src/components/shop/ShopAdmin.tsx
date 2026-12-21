"use client";
import { useCallback, useEffect, useState } from "react";
import { KeyRound, RefreshCw, Share2, Trash2, UserPlus } from "lucide-react";
import { supabase } from "@/lib/supabase";
import {
  addStaff, createStaffAccount, listStaff, removeStaff, resetStaffPassword, subscriptionState,
  type ShopContext, type StaffMember, type StaffRole,
} from "@/lib/shop";
import { accountName, newPassword } from "@/lib/staff-login";
import { shareText } from "@/lib/native-share";
import { daysText, useLang, useTr, type Lang, type Tr } from "@/components/premium/i18n";
import { Sheet, type Notify } from "./ShopScreens";
import { dateText, planName, roleName } from "./ShopBits";

const errText = (e: unknown, tr?: Tr) => (e instanceof Error ? e.message : tr ? tr("حدث خطأ", "Something went wrong") : "حدث خطأ");

export function canManage(ctx: ShopContext) {
  return ctx.role === "owner" || ctx.role === "admin";
}

export function subscriptionLine(ctx: ShopContext, lang: Lang = "ar"): string {
  if (ctx.isPlatformOwner) return lang === "en" ? "Platform owner: full access, no limits" : "مالك المنصة: كل الصلاحيات بلا حدود";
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

/* ---------------- الموظفون ---------------- */
export function StaffSheet({ ctx, notify, onClose }: { ctx: ShopContext; notify: Notify; onClose: () => void }) {
  const tr = useTr();
  const lang = useLang();
  const [rows, setRows] = useState<StaffMember[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [way, setWay] = useState<"new" | "email">("new");
  const [name, setName] = useState("");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState(newPassword);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<StaffRole>("cashier");
  const [busy, setBusy] = useState(false);
  /** Shown once, right after creating or resetting: it is kept nowhere. */
  const [card, setCard] = useState<{ name: string; login: string; password: string } | null>(null);
  const [resetting, setResetting] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { setRows(await listStaff(supabase, ctx)); setLoaded(true); setFailed(false); } catch (e) { setFailed(true); notify("err", errText(e, tr)); }
  }, [ctx, notify, tr]);
  useEffect(() => { void load(); }, [load]);

  async function add() {
    setBusy(true);
    try {
      if (way === "new") {
        await createStaffAccount(supabase, ctx, { login, name, password, role });
        setCard({ name: name.trim(), login: login.trim().toLowerCase(), password });
        setName(""); setLogin(""); setPassword(newPassword());
      } else {
        await addStaff(supabase, ctx, email, role);
        notify("ok", tr(`أُضيف ${email.trim()} بصفة ${roleName(role, "ar")}`, `Added ${email.trim()} as ${roleName(role, "en")}`));
        setEmail("");
      }
      await load();
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }
  async function reset(m: StaffMember) {
    setBusy(true);
    const next = newPassword();
    try {
      await resetStaffPassword(supabase, ctx, m.userId, next);
      setCard({ name: m.name ?? "", login: accountName(m.email), password: next });
      setResetting(null);
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy(false);
  }
  async function remove(m: StaffMember) {
    const who = m.name ?? accountName(m.email);
    if (!window.confirm(tr(`إزالة ${who} من المحل؟`, `Remove ${who} from the shop?`))) return;
    try { await removeStaff(supabase, ctx, m.userId); notify("ok", tr("أُزيل الموظف", "Staff member removed")); await load(); }
    catch (e) { notify("err", errText(e, tr)); }
  }
  const cardText = card ? tr(
    `حسابك في «${ctx.orgName}» على تطبيق سما بزنس\nاسم الدخول: ${card.login}\nكلمة المرور: ${card.password}\nمن شاشة الدخول اضغط «دخول الموظف».`,
    `Your account at “${ctx.orgName}” in Sama Business\nName: ${card.login}\nPassword: ${card.password}\nOn the sign-in screen tap “Staff sign-in”.`) : "";

  return (
    <Sheet title={tr("الموظفون", "Staff")} onClose={onClose}>
      {card && (
        <div className="tile mb-3 space-y-2 border-2 !border-[var(--p-green,#18B879)] p-4" role="status">
          <div className="font-bold">{tr(`حساب ${card.name || card.login} جاهز`, `${card.name || card.login}'s account is ready`)}</div>
          <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1">
            <dt className="text-sm text-[var(--muted)]">{tr("اسم الدخول", "Name")}</dt><dd className="num select-all break-all text-lg font-bold" dir="ltr">{card.login}</dd>
            <dt className="text-sm text-[var(--muted)]">{tr("كلمة المرور", "Password")}</dt><dd className="num select-all break-all text-lg font-bold" dir="ltr">{card.password}</dd>
          </dl>
          <p className="text-[13px] leading-6 text-[var(--muted)]">{tr("تظهر كلمة المرور الآن فقط. أرسلها للموظف وحده.", "The password shows only now. Send it to this person alone.")}</p>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => void shareText(tr("حساب الموظف", "Staff account"), cardText).catch((e) => { if (!/cancel/i.test(String(e))) notify("err", tr("تعذرت المشاركة. انسخ البيانات من هنا.", "Could not share. Copy the details from here.")); })} className="btn btn-primary"><Share2 className="h-4 w-4" />{tr("إرسال", "Send")}</button>
            <button type="button" onClick={() => setCard(null)} className="btn btn-soft">{tr("تم", "Done")}</button>
          </div>
        </div>
      )}
      <ul className="tile mb-3 divide-y divide-[var(--line)]">
        {rows.map((m) => {
          const who = m.name ?? accountName(m.email);
          const canReset = m.name !== undefined && !m.isMe && m.role !== "owner" && (m.role !== "admin" || ctx.role === "owner");
          return (
            <li key={m.userId} className="px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold" dir="auto">{who}</span>
                  <span className="block truncate text-xs text-[var(--muted)]">{roleName(m.role, lang)}{m.isMe ? tr(" (أنت)", " (you)") : ""}{m.name !== undefined && <> · <span className="num" dir="ltr">{accountName(m.email)}</span></>}</span>
                </span>
                {canReset && (
                  <button onClick={() => setResetting(resetting === m.userId ? null : m.userId)} aria-expanded={resetting === m.userId} className="grid h-10 w-10 place-items-center text-[var(--muted)]" aria-label={tr(`كلمة مرور جديدة لـ ${who}`, `New password for ${who}`)}><KeyRound className="h-4 w-4" /></button>
                )}
                {!m.isMe && m.role !== "owner" && (
                  <button onClick={() => void remove(m)} className="grid h-10 w-10 place-items-center text-[var(--muted)]" aria-label={tr(`إزالة ${who}`, `Remove ${who}`)}><Trash2 className="h-4 w-4" /></button>
                )}
              </div>
              {resetting === m.userId && (
                <div className="mt-2 space-y-2 rounded-xl bg-[var(--warn-soft,#FFF4DC)] p-3 text-[13px] leading-6 text-[#6b4a00]">
                  <p>{tr("تتوقف كلمة المرور الحالية فوراً ويخرج هاتف الموظف من الحساب.", "The current password stops at once and the staff member's phone is signed out.")}</p>
                  <button type="button" disabled={busy} onClick={() => void reset(m)} className="btn btn-primary w-full">{busy ? "…" : tr("أنشئ كلمة مرور جديدة", "Make a new password")}</button>
                </div>
              )}
            </li>
          );
        })}
        {!loaded && (failed
          ? <li className="flex items-center justify-between gap-2 px-4 py-3 text-sm">{tr("تعذر تحميل الموظفين.", "Could not load the staff.")}<button type="button" className="btn btn-soft" onClick={() => void load()}>{tr("أعد المحاولة", "Try again")}</button></li>
          : <li className="px-4 py-3 text-sm text-[var(--muted)]">{tr("جارِ التحميل…", "Loading…")}</li>)}
      </ul>
      <form className="tile space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <div className="font-bold">{tr("إضافة موظف", "Add staff member")}</div>
        <div className="seg">
          <button type="button" aria-pressed={way === "new"} onClick={() => setWay("new")}>{tr("حساب جديد", "New account")}</button>
          <button type="button" aria-pressed={way === "email"} onClick={() => setWay("email")}>{tr("لديه حساب", "Has an account")}</button>
        </div>
        {way === "new" ? (
          <>
            <input className="field" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder={tr("اسم الموظف", "Staff member's name")} aria-label={tr("اسم الموظف", "Staff member's name")} />
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--muted)]">{tr("اسم الدخول بالإنجليزية (مثلاً ahmad)", "Sign-in name (e.g. ahmad)")}</span>
              <input className="field" dir="ltr" autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} maxLength={24} value={login} onChange={(e) => setLogin(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ""))} placeholder="ahmad" aria-label={tr("اسم الدخول", "Sign-in name")} />
            </label>
            <label className="block">
              <span className="mb-1 block text-sm text-[var(--muted)]">{tr("كلمة المرور", "Password")}</span>
              <span className="flex gap-2">
                <input className="field num min-w-0 flex-1" dir="ltr" autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)} aria-label={tr("كلمة المرور", "Password")} />
                <button type="button" onClick={() => setPassword(newPassword())} className="btn btn-soft !px-3" aria-label={tr("كلمة مرور جديدة", "New password")}><RefreshCw className="h-4 w-4" /></button>
              </span>
            </label>
          </>
        ) : (
          <>
            <p className="text-[13px] leading-6 text-[var(--muted)]">{tr("موظف دخل التطبيق ببريده أو بحساب جوجل: اكتب بريده هنا.", "Someone who already opened the app with an e-mail or Google: enter that e-mail here.")}</p>
            <input className="field" type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="employee@gmail.com" aria-label={tr("بريد الموظف", "Staff member's email")} />
          </>
        )}
        <div className="seg">
          {(ctx.role === "owner" ? ["cashier", "accountant", "admin"] as const : ["cashier", "accountant"] as const).map((r) => (
            <button type="button" key={r} aria-pressed={role === r} onClick={() => setRole(r)}>{roleName(r, lang)}</button>
          ))}
        </div>
        <p className="text-[12.5px] leading-5 text-[var(--muted)]">{role === "cashier" ? tr("يبيع ويقبض الديون، ولا يرى الأرباح ولا يسجّل مشتريات أو مصاريف.", "Sells and collects debts; can't see profits or record purchases or expenses.")
          : role === "accountant" ? tr("يسجّل المشتريات والمصاريف ويرى التقارير.", "Records purchases and expenses and sees reports.") : tr("كل شيء في المحل، ومعه إضافة الموظفين.", "Everything in the shop, including adding staff.")}</p>
        <button type="submit" disabled={busy || (way === "new" ? !name.trim() || login.length < 3 || password.length < 8 : !email.trim())} className="btn btn-primary w-full !min-h-12"><UserPlus className="h-4 w-4" />{busy ? tr("جارِ الإضافة…", "Adding…") : way === "new" ? tr("إنشاء الحساب", "Create the account") : tr("إضافة", "Add")}</button>
      </form>
    </Sheet>
  );
}
