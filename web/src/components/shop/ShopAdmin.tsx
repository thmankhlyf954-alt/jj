"use client";
import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Share2, Trash2, UserPlus } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { arabicDate, clock, curShort } from "@/lib/share";
import { formatRate } from "@/lib/fx";
import { shareText } from "@/lib/native-share";
import {
  addStaff, formatCode, issueCodes, listRates, listStaff, PLAN_NAMES, redeemCode, removeStaff, renameShop, ROLE_NAMES, setExchangeRate,
  subscriptionState, type ShopContext, type StaffMember,
} from "@/lib/shop";
import { Sheet, type Notify } from "./ShopScreens";

const errText = (e: unknown) => (e instanceof Error ? e.message : "حدث خطأ");

export function canManage(ctx: ShopContext) {
  return ctx.role === "owner" || ctx.role === "admin";
}

export function subscriptionLine(ctx: ShopContext): string {
  const s = subscriptionState(ctx.planCode, ctx.periodEnd);
  if (s.kind === "unlimited") return "مفعّل بلا تاريخ انتهاء";
  if (s.kind === "expired") return "انتهى الاشتراك";
  if (s.kind === "trial") return `تجربة مجانية: باقي ${s.daysLeft} ${s.daysLeft === 1 ? "يوم" : "أيام"}`;
  return `${PLAN_NAMES[ctx.planCode] ?? ctx.planCode} حتى ${arabicDate(s.until!)}`;
}

/* ---------------- الاشتراك ---------------- */
export function SubscriptionSheet({ ctx, notify, onClose, onChanged }: { ctx: ShopContext; notify: Notify; onClose: () => void; onChanged: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const s = subscriptionState(ctx.planCode, ctx.periodEnd);
  async function redeem() {
    setBusy(true);
    try {
      const end = await redeemCode(supabase, ctx, code);
      notify("ok", `تم التفعيل حتى ${arabicDate(new Date(end))}`);
      setCode("");
      onChanged();
      onClose();
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }
  return (
    <Sheet title="الاشتراك" onClose={onClose}>
      <div className={`tile mb-3 p-4 ${s.kind === "expired" ? "!border-[var(--pome)]" : ""}`}>
        <div className="text-sm text-[var(--muted)]">الحالة</div>
        <div className={`mt-1 text-lg font-bold ${s.kind === "expired" ? "text-[var(--pome)]" : ""}`}>{subscriptionLine(ctx)}</div>
        {s.kind === "expired" && <p className="mt-2 text-sm leading-6">بياناتك محفوظة كما هي وتستطيع رؤيتها. لتسجيل بيع أو شراء جديد أدخل كود التفعيل.</p>}
      </div>
      {canManage(ctx) ? (
        <div className="tile p-4">
          <label htmlFor="act-code" className="mb-1 block text-sm text-[var(--muted)]">كود التفعيل من الوكيل</label>
          <input id="act-code" className="field num tracking-widest" dir="ltr" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX" />
          <button onClick={() => void redeem()} disabled={busy || code.trim().length < 6} className="btn btn-primary mt-3 w-full !min-h-12"><KeyRound className="h-4 w-4" />{busy ? "جارِ التفعيل…" : "تفعيل"}</button>
        </div>
      ) : <p className="text-sm text-[var(--muted)]">التفعيل يقوم به صاحب المحل أو المدير.</p>}
    </Sheet>
  );
}

/* ---------------- الموظفون ---------------- */
export function StaffSheet({ ctx, notify, onClose }: { ctx: ShopContext; notify: Notify; onClose: () => void }) {
  const [rows, setRows] = useState<StaffMember[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"cashier" | "accountant" | "admin">("cashier");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setRows(await listStaff(supabase, ctx)); } catch (e) { notify("err", errText(e)); }
  }, [ctx, notify]);
  useEffect(() => { void load(); }, [load]);

  async function add() {
    setBusy(true);
    try {
      await addStaff(supabase, ctx, email, role);
      notify("ok", `أُضيف ${email.trim()} بصفة ${ROLE_NAMES[role]}`);
      setEmail("");
      await load();
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }
  async function remove(m: StaffMember) {
    if (!window.confirm(`إزالة ${m.email} من المحل؟`)) return;
    try { await removeStaff(supabase, ctx, m.userId); notify("ok", "أُزيل الموظف"); await load(); }
    catch (e) { notify("err", errText(e)); }
  }

  return (
    <Sheet title="الموظفون" onClose={onClose}>
      <ul className="tile mb-3 divide-y divide-[var(--line)]">
        {rows.map((m) => (
          <li key={m.userId} className="flex items-center gap-3 px-4 py-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold" dir="ltr">{m.email}</span>
              <span className="text-xs text-[var(--muted)]">{ROLE_NAMES[m.role] ?? m.role}{m.isMe ? " (أنت)" : ""}</span>
            </span>
            {!m.isMe && m.role !== "owner" && (
              <button onClick={() => void remove(m)} className="p-2 text-[var(--muted)]" aria-label={`إزالة ${m.email}`}><Trash2 className="h-4 w-4" /></button>
            )}
          </li>
        ))}
        {!rows.length && <li className="px-4 py-3 text-sm text-[var(--muted)]">جارِ التحميل…</li>}
      </ul>
      <div className="tile space-y-2 p-4">
        <div className="font-bold">إضافة موظف</div>
        <p className="text-[13px] leading-6 text-[var(--muted)]">
          ينزّل الموظف التطبيق وينشئ حساباً ببريده، ثم تكتب بريده هنا. الكاشير يبيع ويقبض الديون، ولا يرى الأرباح ولا يسجّل مشتريات أو مصاريف.
        </p>
        <input className="field" type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="employee@gmail.com" />
        <div className="seg">
          {(["cashier", "accountant", "admin"] as const).map((r) => (
            <button key={r} aria-pressed={role === r} onClick={() => setRole(r)}>{ROLE_NAMES[r]}</button>
          ))}
        </div>
        <button onClick={() => void add()} disabled={busy || !email.trim()} className="btn btn-primary w-full !min-h-12"><UserPlus className="h-4 w-4" />{busy ? "جارِ الإضافة…" : "إضافة"}</button>
      </div>
    </Sheet>
  );
}

/* ---------------- إصدار أكواد (صاحب المنصة) ---------------- */
export function CodesSheet({ notify, onClose }: { notify: Notify; onClose: () => void }) {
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
      notify("ok", `أُصدر ${c.length} كود`);
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }
  const text = codes.length
    ? `أكواد تفعيل سما: ${PLAN_NAMES[plan]}، ${months} ${months === 1 ? "شهر" : "أشهر"}\n` + codes.map(formatCode).join("\n")
    : "";
  return (
    <Sheet title="إصدار أكواد للوكلاء" onClose={onClose}>
      <div className="tile space-y-3 p-4">
        <div>
          <div className="mb-1 text-sm text-[var(--muted)]">الباقة</div>
          <div className="seg">
            <button aria-pressed={plan === "shop"} onClick={() => setPlan("shop")}>{PLAN_NAMES.shop}</button>
            <button aria-pressed={plan === "mall"} onClick={() => setPlan("mall")}>{PLAN_NAMES.mall}</button>
          </div>
        </div>
        <div>
          <div className="mb-1 text-sm text-[var(--muted)]">المدة</div>
          <div className="seg">
            {[1, 3, 6, 12].map((m) => <button key={m} aria-pressed={months === m} onClick={() => setMonths(m)}>{m === 1 ? "شهر" : m === 12 ? "سنة" : `${m} أشهر`}</button>)}
          </div>
        </div>
        <div>
          <div className="mb-1 text-sm text-[var(--muted)]">عدد الأكواد</div>
          <div className="seg">
            {[1, 5, 10, 20].map((n) => <button key={n} aria-pressed={count === n} onClick={() => setCount(n)}>{n}</button>)}
          </div>
        </div>
        <button onClick={() => void issue()} disabled={busy} className="btn btn-primary w-full !min-h-12">{busy ? "جارِ الإصدار…" : "إصدار"}</button>
      </div>
      {codes.length > 0 && (
        <div className="tile mt-3 p-4">
          <p className="mb-2 text-[13px] leading-6 text-[var(--muted)]">كل كود يُستخدم مرة واحدة. لا يُعرض مرة ثانية، فشاركه أو انسخه الآن.</p>
          <ul className="num space-y-1 text-center text-lg font-bold tracking-wider" dir="ltr">
            {codes.map((c) => <li key={c}>{formatCode(c)}</li>)}
          </ul>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button className="btn btn-night" onClick={() => void shareText("أكواد سما", text)}><Share2 className="h-4 w-4" />مشاركة</button>
            <button className="btn btn-soft" onClick={() => void navigator.clipboard?.writeText(text).then(() => notify("ok", "نُسخت الأكواد"))}><Copy className="h-4 w-4" />نسخ</button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

/* ---------------- سعر الدولار ---------------- */
/** One rate for the whole shop. Every invoice keeps the rate it was made with, so a new rate never changes old invoices. */
export function RateSheet({ ctx, notify, onClose, onSaved }: { ctx: ShopContext; notify: Notify; onClose: () => void; onSaved: (rate: string, at: string) => void }) {
  const [rate, setRate] = useState(ctx.fx?.rate ? formatRate(ctx.fx.rate).replace(/,/g, "") : "");
  const [history, setHistory] = useState<Array<{ rate: string; at: string }>>([]);
  const [busy, setBusy] = useState(false);
  const canSet = ["owner", "admin", "accountant"].includes(ctx.role);
  useEffect(() => {
    void listRates(supabase, ctx).then(setHistory).catch((e) => notify("err", errText(e)));
  }, [ctx, notify]);
  async function save() {
    setBusy(true);
    try {
      const r = await setExchangeRate(supabase, ctx, rate);
      notify("ok", `سعر الدولار الآن ${formatRate(r.rate)} ${curShort(ctx.currency)}`);
      onSaved(r.rate, r.effective_at);
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }
  return (
    <Sheet title="سعر الدولار" onClose={onClose}>
      <div className="space-y-3 pb-2">
        {canSet ? (
          <div className="tile p-4">
            <label htmlFor="fx-rate" className="mb-2 block text-sm text-[var(--muted)]">كم {curShort(ctx.currency)} يساوي الدولار الواحد اليوم؟</label>
            <div className="flex items-center gap-2">
              <span className="num text-lg font-bold">1$ =</span>
              <input id="fx-rate" className="field num flex-1 !text-xl font-bold" inputMode="decimal" dir="ltr" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="12000" />
              <span className="font-semibold">{curShort(ctx.currency)}</span>
            </div>
            <button onClick={() => void save()} disabled={busy || !rate.trim()} className="btn btn-primary mt-3 w-full !min-h-12 text-base">{busy ? "جارِ الحفظ…" : "حفظ السعر"}</button>
          </div>
        ) : (
          <div className="tile p-4 text-center">
            <div className="num text-2xl font-bold">{ctx.fx?.rate ? `1$ = ${formatRate(ctx.fx.rate)} ${curShort(ctx.currency)}` : "لم يُحدَّد بعد"}</div>
            <p className="mt-1 text-sm text-[var(--muted)]">يغيّره صاحب المحل أو المحاسب.</p>
          </div>
        )}
        <p className="text-[13px] leading-6 text-[var(--muted)]">
          السعر واحد لكل المحل وكل الأجهزة. الأصناف المسعّرة بالدولار تُحسب به عند البيع والشراء، وكل فاتورة تحفظ السعر الذي صدرت به، فتغيير السعر لا يغيّر الفواتير السابقة ولا الدفاتر.
        </p>
        {history.length > 0 && (
          <section className="tile px-4 py-2">
            <h3 className="py-1 text-sm font-bold">آخر الأسعار</h3>
            <ul className="divide-y divide-[var(--line)]">
              {history.map((h, i) => {
                const d = new Date(h.at);
                return (
                  <li key={i} className="flex justify-between py-2 text-sm">
                    <span>{arabicDate(d)} <span className="num">{clock(d)}</span></span>
                    <span className="num font-semibold">{formatRate(h.rate)}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </Sheet>
  );
}

/* ---------------- اسم المحل ---------------- */
export function RenameSheet({ ctx, notify, onClose, onSaved }: { ctx: ShopContext; notify: Notify; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(ctx.orgName);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await renameShop(supabase, ctx, name);
      notify("ok", `اسم المحل الآن «${name.trim()}»`);
      onSaved();
    } catch (e) { notify("err", errText(e)); }
    setBusy(false);
  }
  return (
    <Sheet title="اسم المحل" onClose={onClose}>
      <div className="space-y-3 pb-2">
        <input className="field !text-lg" value={name} onChange={(e) => setName(e.target.value)} aria-label="اسم المحل" />
        <p className="text-[13px] text-[var(--muted)]">يظهر في أعلى الشاشة وعلى كل إيصال.</p>
        <button onClick={() => void save()} disabled={busy || name.trim().length < 2 || name.trim() === ctx.orgName} className="btn btn-primary w-full !min-h-12 text-base">{busy ? "جارِ الحفظ…" : "حفظ الاسم"}</button>
      </div>
    </Sheet>
  );
}
