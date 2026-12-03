"use client";
import { useCallback, useEffect, useState } from "react";
import { Trash2, UserPlus } from "lucide-react";
import { supabase } from "@/lib/supabase";
import {
  addStaff, listStaff, removeStaff, subscriptionState,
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
