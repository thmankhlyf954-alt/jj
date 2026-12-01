"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { BarChart3, Banknote, HandCoins, LogOut, Receipt, ShoppingBag, ShoppingCart } from "lucide-react";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { localizeErrorText } from "@/lib/rpc-errors";
import { withBasePath } from "@/lib/base-path";
import { createShop, loadContext, type ShopContext } from "@/lib/shop";
import { DebtsScreen, ExpenseScreen, TodayScreen, TradeScreen, type Notify } from "./ShopScreens";

type Tab = "today" | "sell" | "buy" | "expense" | "debts";
const TABS: Array<{ id: Tab; label: string; icon: typeof ShoppingCart }> = [
  { id: "today", label: "اليوم", icon: BarChart3 },
  { id: "sell", label: "بعت", icon: ShoppingCart },
  { id: "buy", label: "اشتريت", icon: ShoppingBag },
  { id: "expense", label: "صرفت", icon: Receipt },
  { id: "debts", label: "الديون", icon: HandCoins },
];
const CURRENCIES = ["USD", "SYP", "EUR", "TRY", "AED", "SAR", "IQD", "JOD", "EGP", "LBP"];
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const input = "w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-lg text-slate-900 outline-none focus:border-emerald-500";
const primary = "w-full rounded-2xl bg-slate-900 px-5 py-4 text-lg font-bold text-white disabled:opacity-50";

export function ShopApp() {
  const [phase, setPhase] = useState<"loading" | "login" | "recovery" | "setup" | "ready">("loading");
  const [ctx, setCtx] = useState<ShopContext | null>(null);
  const [tab, setTab] = useState<Tab>("today");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [todayKey, setTodayKey] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify: Notify = useCallback((type, text) => {
    setMsg({ type, text: type === "err" ? localizeErrorText(text) : text });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMsg(null), type === "ok" ? 3500 : 9000);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const c = await loadContext(supabase);
      if (!c) { setPhase("login"); setCtx(null); return; }
      setCtx(c);
      setPhase(c.orgId ? "ready" : "setup");
    } catch (e) { notify("err", e instanceof Error ? e.message : "تعذر التحميل"); setPhase("login"); }
  }, [notify]);

  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") setPhase("recovery");
      else if (event === "SIGNED_OUT") { setCtx(null); setPhase("login"); }
    });
    void supabase.auth.getSession().then(({ data }) => {
      if (data.session) void refresh(); else setPhase("login");
    });
    return () => sub.subscription.unsubscribe();
  }, [refresh]);

  if (!isSupabaseConfigured) {
    return <Shell><p className="text-center text-rose-700">التطبيق غير مربوط بقاعدة البيانات.</p></Shell>;
  }

  return (
    <Shell>
      {msg && (
        <div className={`fixed inset-x-3 top-3 z-50 rounded-2xl px-4 py-3 text-base font-bold shadow-lg ${msg.type === "ok" ? "bg-emerald-600 text-white" : "bg-rose-600 text-white"}`} onClick={() => setMsg(null)}>
          {msg.text}
        </div>
      )}
      {phase === "loading" && <p className="mt-20 text-center text-slate-500">جارِ التحميل…</p>}
      {phase === "login" && <Login notify={notify} onIn={() => void refresh()} />}
      {phase === "recovery" && <NewPassword notify={notify} onDone={() => void refresh()} />}
      {phase === "setup" && <Setup notify={notify} onDone={() => void refresh()} />}
      {phase === "ready" && ctx && (
        <>
          <header className="mb-4 flex items-center justify-between">
            <div>
              <div className="text-xl font-extrabold text-slate-900">{ctx.orgName}</div>
              <div className="text-sm text-slate-500">{ctx.email}</div>
            </div>
            <button onClick={() => void supabase.auth.signOut()} className="rounded-full bg-slate-100 p-3 text-slate-600" aria-label="خروج"><LogOut className="h-5 w-5" /></button>
          </header>
          <main className="pb-28">
            {tab === "today" && <TodayScreen key={todayKey} ctx={ctx} notify={notify} />}
            {tab === "sell" && <TradeScreen ctx={ctx} notify={notify} kind="sales" onDone={() => setTodayKey((k) => k + 1)} />}
            {tab === "buy" && <TradeScreen ctx={ctx} notify={notify} kind="purchase" onDone={() => setTodayKey((k) => k + 1)} />}
            {tab === "expense" && <ExpenseScreen ctx={ctx} notify={notify} onDone={() => setTodayKey((k) => k + 1)} />}
            {tab === "debts" && <DebtsScreen ctx={ctx} notify={notify} onDone={() => setTodayKey((k) => k + 1)} />}
            {(ctx.role === "owner" || ctx.role === "admin" || ctx.role === "accountant") && (
              <a href={withBasePath("/pro/", basePath)} className="mt-8 block text-center text-sm text-slate-400 underline">للمحاسب: الشاشات المتقدمة</a>
            )}
          </main>
          <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-slate-200 bg-white/95 px-2 pb-[max(env(safe-area-inset-bottom),8px)] pt-2 backdrop-blur">
            <div className="mx-auto grid max-w-xl grid-cols-5 gap-1">
              {TABS.map(({ id, label, icon: Icon }) => (
                <button key={id} onClick={() => setTab(id)} className={`flex flex-col items-center gap-1 rounded-2xl py-2 text-sm font-bold ${tab === id ? "bg-slate-900 text-white" : "text-slate-600"}`}>
                  <Icon className="h-6 w-6" />{label}
                </button>
              ))}
            </div>
          </nav>
        </>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div dir="rtl" className="min-h-screen bg-slate-50 px-4 pt-5 text-slate-900"><div className="mx-auto max-w-xl">{children}</div></div>;
}

function Login({ notify, onIn }: { notify: Notify; onIn: () => void }) {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  async function go() {
    const e = email.trim().toLowerCase();
    if (!e || password.length < 6) return notify("err", "اكتب البريد وكلمة مرور من 6 أحرف على الأقل.");
    setBusy(true);
    const { data, error } = mode === "in"
      ? await supabase.auth.signInWithPassword({ email: e, password })
      : await supabase.auth.signUp({ email: e, password, options: { emailRedirectTo: `${window.location.origin}${withBasePath("/", basePath)}` } });
    setBusy(false);
    if (error) return notify("err", /invalid login/i.test(error.message) ? "البريد أو كلمة المرور غير صحيحة." : error.message);
    if (mode === "up" && !data.session) return notify("ok", "أرسلنا لك رسالة تأكيد على البريد. افتحها ثم سجّل الدخول.");
    onIn();
  }
  async function forgot() {
    const e = email.trim().toLowerCase();
    if (!e) return notify("err", "اكتب بريدك أولاً.");
    const { error } = await supabase.auth.resetPasswordForEmail(e, { redirectTo: `${window.location.origin}${withBasePath("/", basePath)}` });
    if (error) notify("err", error.message); else notify("ok", "إن كان البريد مسجلاً ستصلك رسالة لتغيير كلمة المرور.");
  }
  return (
    <div className="mt-10 space-y-4">
      <div className="text-center">
        <div className="text-3xl font-extrabold">سما</div>
        <div className="mt-1 text-slate-500">دفتر محلك: بيع، شراء، مصاريف، ديون</div>
      </div>
      <input className={input} type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="البريد الإلكتروني" dir="ltr" />
      <input className={input} type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="كلمة المرور" dir="ltr" />
      <button onClick={() => void go()} disabled={busy} className={primary}>{busy ? "…" : mode === "in" ? "دخول" : "إنشاء حساب"}</button>
      <div className="flex justify-between text-base">
        <button onClick={() => setMode(mode === "in" ? "up" : "in")} className="text-emerald-700">{mode === "in" ? "حساب جديد" : "عندي حساب"}</button>
        {mode === "in" && <button onClick={() => void forgot()} className="text-slate-500">نسيت كلمة المرور</button>}
      </div>
    </div>
  );
}

function NewPassword({ notify, onDone }: { notify: Notify; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (password.length < 6) return notify("err", "كلمة المرور 6 أحرف على الأقل.");
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (error) return notify("err", error.message);
    notify("ok", "تم تغيير كلمة المرور ✓");
    onDone();
  }
  return (
    <div className="mt-10 space-y-4">
      <h2 className="text-2xl font-extrabold">كلمة مرور جديدة</h2>
      <input className={input} type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" />
      <button onClick={() => void save()} disabled={busy} className={primary}>حفظ</button>
    </div>
  );
}

function Setup({ notify, onDone }: { notify: Notify; onDone: () => void }) {
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [busy, setBusy] = useState(false);
  async function go() {
    if (!name.trim()) return notify("err", "اكتب اسم المحل.");
    setBusy(true);
    try { await createShop(supabase, name, currency); notify("ok", "جاهز ✓ ابدأ بأول عملية بيع."); onDone(); }
    catch (e) { notify("err", e instanceof Error ? e.message : "تعذر الإنشاء"); }
    setBusy(false);
  }
  return (
    <div className="mt-10 space-y-4">
      <h2 className="text-2xl font-extrabold">أهلاً! سؤالان فقط</h2>
      <div>
        <div className="mb-1 text-base text-slate-600">اسم المحل</div>
        <input className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="مثلاً: بقالة الأمل" />
      </div>
      <div>
        <div className="mb-1 text-base text-slate-600">العملة التي تبيع بها</div>
        <div className="grid grid-cols-5 gap-2">
          {CURRENCIES.map((c) => (
            <button key={c} onClick={() => setCurrency(c)} className={`rounded-xl py-3 font-bold ${currency === c ? "bg-slate-900 text-white" : "bg-white text-slate-700 border border-slate-200"}`}>{c}</button>
          ))}
        </div>
      </div>
      <button onClick={() => void go()} disabled={busy} className={primary}>{busy ? "…" : "ابدأ"}</button>
    </div>
  );
}
