"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { BarChart3, Boxes, HandCoins, LogOut, Menu, Package, ShoppingCart, X } from "lucide-react";
import { formatRate } from "@/lib/fx";
import { isSupabaseConfigured, supabase } from "@/lib/supabase";
import { localizeErrorText } from "@/lib/rpc-errors";
import { withBasePath } from "@/lib/base-path";
import { arabicDate, curShort } from "@/lib/share";
import type { Receipt } from "@/lib/share";
import { createShop, loadContext, loadRate, loadReceipt, recordOpeningCash, setExchangeRate, subscriptionState, type ShopContext } from "@/lib/shop";
import { parseMinor } from "@/lib/money";
import { canManage, CodesSheet, RateSheet, RenameSheet, StaffSheet, SubscriptionSheet, subscriptionLine } from "./ShopAdmin";
import { InventoryScreen } from "./ShopInventory";
import { DebtsScreen, ExpenseScreen, ReceiptView, TodayScreen, TradeScreen, type Notify } from "./ShopScreens";
import "./shop.css";

type Tab = "today" | "stock" | "buy" | "sell" | "expense" | "debts";
const TITLES: Record<Tab, string> = { today: "اليوم", stock: "المخزون", buy: "شراء", sell: "بيع", expense: "مصروف", debts: "الديون" };
const CURRENCIES = ["USD", "SYP", "IQD", "EUR", "TRY", "AED", "SAR", "JOD", "EGP", "LBP"];
const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
export const THEMES = [
  { id: "clean", name: "أبيض نظيف" },
  { id: "royal", name: "ملكي: كحلي وذهبي" },
  { id: "sky", name: "سماوي" },
] as const;
export type ThemeId = (typeof THEMES)[number]["id"];
const DEFAULT_THEME: ThemeId = "clean";

function useTheme(): [ThemeId, (t: ThemeId) => void] {
  const [theme, setTheme] = useState<ThemeId>(DEFAULT_THEME);
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get("theme");
      const saved = q ?? window.localStorage.getItem("sama-theme");
      if (saved && THEMES.some((t) => t.id === saved)) setTheme(saved as ThemeId);
    } catch { /* storage may be unavailable */ }
  }, []);
  const choose = useCallback((t: ThemeId) => {
    setTheme(t);
    try { window.localStorage.setItem("sama-theme", t); } catch { /* ignore */ }
  }, []);
  return [theme, choose];
}

export function ShopApp() {
  const [phase, setPhase] = useState<"loading" | "login" | "recovery" | "setup" | "ready">("loading");
  const [ctx, setCtx] = useState<ShopContext | null>(null);
  const [tab, setTab] = useState<Tab>("today");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [todayKey, setTodayKey] = useState(0);
  const [menu, setMenu] = useState(false);
  const [sheet, setSheet] = useState<"subscription" | "staff" | "codes" | "rate" | "rename" | null>(null);
  const [theme, setTheme] = useTheme();
  const [receipt, setReceipt] = useState<{ data: Receipt; fresh: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notify: Notify = useCallback((type, text) => {
    setMsg({ type, text: type === "err" ? localizeErrorText(text) : text });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMsg(null), type === "ok" ? 3000 : 9000);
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

  const openReceipt = useCallback(async (id: string, fresh = false) => {
    if (!ctx) return;
    try { setReceipt({ data: await loadReceipt(supabase, ctx, id), fresh }); }
    catch (e) { notify("err", e instanceof Error ? e.message : "تعذر فتح الإيصال"); }
  }, [ctx, notify]);
  const changed = useCallback(() => setTodayKey((k) => k + 1), []);
  const setFx = useCallback((fx: ShopContext["fx"]) => {
    setCtx((c) => (c ? { ...c, fx } : c));
    setTodayKey((k) => k + 1);
  }, []);

  // Selling and buying always start from the shop rate as it is now, even if another device changed it.
  const fxRate = ctx?.fx?.rate ?? null;
  const hasFx = !!ctx?.fx;
  useEffect(() => {
    if (!ctx || !hasFx || (tab !== "sell" && tab !== "buy")) return;
    let live = true;
    void loadRate(supabase, ctx).then((fx) => {
      if (!live || !fx || fx.rate === fxRate) return;
      setFx(fx);
      notify("ok", `سعر الدولار الآن ${fx.rate ? formatRate(fx.rate) : "غير محدد"}`);
    }).catch(() => { /* the sale itself re-checks the rate */ });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, hasFx]);

  if (!isSupabaseConfigured) {
    return <Shell theme={theme}><p className="pt-20 text-center text-[var(--pome)]">التطبيق غير مربوط بقاعدة البيانات.</p></Shell>;
  }

  const canSeePro = !!ctx && ["owner", "admin", "accountant"].includes(ctx.role);
  // Cashiers sell and collect debts; purchases and expenses stay with the owner and accountant.
  const fullAccess = canSeePro;
  const sub = ctx ? subscriptionState(ctx.planCode, ctx.periodEnd) : null;
  const navItem = (id: Tab, label: string, Icon: typeof BarChart3) => (
    <button key={id} onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined} className="flex flex-col items-center gap-0.5 py-1.5 text-[12px] font-semibold">
      <Icon className="h-[22px] w-[22px]" />{label}<span className="dot" />
    </button>
  );

  return (
    <Shell theme={theme}>
      {msg && (
        <div role="status" onClick={() => setMsg(null)}
          className={`fixed inset-x-3 top-3 z-[60] mx-auto max-w-xl rounded-2xl px-4 py-3 text-[15px] font-semibold shadow-lg ${msg.type === "ok" ? "bg-[var(--mint)] text-white" : "bg-[var(--pome)] text-white"}`}>
          {msg.text}
        </div>
      )}
      {phase === "loading" && <p className="pt-24 text-center text-[var(--muted)]">جارِ التحميل…</p>}
      {phase === "login" && <Login notify={notify} onIn={() => void refresh()} />}
      {phase === "recovery" && <NewPassword notify={notify} onDone={() => void refresh()} />}
      {phase === "setup" && <Setup notify={notify} onDone={() => void refresh()} />}
      {phase === "ready" && ctx && (
        <>
          <header className="counter -mx-4 flex items-center justify-between px-4 pb-3 pt-[max(env(safe-area-inset-top),14px)]">
            <div className="min-w-0">
              <div className="truncate text-lg font-bold">{tab === "today" ? ctx.orgName : TITLES[tab]}</div>
              <div className="text-xs text-[var(--on-bar-muted)]">{tab === "today" ? arabicDate(new Date()) : ctx.orgName}</div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {ctx.fx && (
                <button onClick={() => setSheet("rate")} className={`num rounded-xl px-3 py-2 text-sm font-bold ${ctx.fx.rate ? "bg-[var(--bar-btn)]" : "bg-[var(--warn-soft)] text-[#6b4a00]"}`}
                  aria-label="سعر الدولار">
                  {ctx.fx.rate ? `1$ = ${formatRate(ctx.fx.rate)}` : "حدّد سعر الدولار"}
                </button>
              )}
              <button onClick={() => setMenu(true)} className="rounded-xl bg-[var(--bar-btn)] p-2.5" aria-label="القائمة"><Menu className="h-5 w-5" /></button>
            </div>
          </header>

          {sub?.kind === "expired" && (
            <div className="mt-3 rounded-2xl border border-[var(--pome)] bg-[var(--pome-soft)] p-3 text-[14px] leading-6 text-[#8f2a2a]">
              <b>انتهى الاشتراك.</b> بياناتك محفوظة وتستطيع رؤيتها، ولتسجيل عمليات جديدة {canManage(ctx) ? "أدخل كود التفعيل." : "اطلب من صاحب المحل تفعيل الاشتراك."}
              {canManage(ctx) && <button onClick={() => setSheet("subscription")} className="btn btn-pome mt-2 w-full">إدخال كود التفعيل</button>}
            </div>
          )}
          {sub?.kind === "trial" && (sub.daysLeft ?? 99) <= 3 && (
            <button onClick={() => setSheet("subscription")} className="mt-3 w-full rounded-2xl bg-[var(--warn-soft)] px-3 py-2 text-start text-[14px] text-[#6b4a00]">
              باقي {sub.daysLeft} {sub.daysLeft === 1 ? "يوم" : "أيام"} من التجربة المجانية. اضغط لإدخال كود التفعيل.
            </button>
          )}

          <main className="pb-32">
            {tab === "today" && <TodayScreen key={todayKey} ctx={ctx} notify={notify} openReceipt={(id) => void openReceipt(id)} go={setTab} quick={fullAccess ? setTab : undefined} />}
            {tab === "stock" && <InventoryScreen ctx={ctx} notify={notify} onDone={changed} />}
            {tab === "sell" && <TradeScreen ctx={ctx} notify={notify} kind="sales" onDone={changed} onRate={setFx} openReceipt={(id, f) => void openReceipt(id, f)} />}
            {tab === "buy" && <TradeScreen ctx={ctx} notify={notify} kind="purchase" onDone={changed} onRate={setFx} openReceipt={(id, f) => void openReceipt(id, f)} />}
            {tab === "expense" && <ExpenseScreen ctx={ctx} notify={notify} onDone={changed} />}
            {tab === "debts" && <DebtsScreen ctx={ctx} notify={notify} onDone={changed} openReceipt={(id) => void openReceipt(id)} />}
          </main>

          <nav className="nav fixed inset-x-0 bottom-0 z-40 pb-[max(env(safe-area-inset-bottom),6px)]" aria-label="التنقل">
            <div className={`mx-auto grid max-w-xl items-end px-2 ${fullAccess ? "grid-cols-5" : "grid-cols-3"}`}>
              {navItem("today", "اليوم", BarChart3)}
              {fullAccess && navItem("stock", "المخزون", Boxes)}
              <div className="flex justify-center">
                <button onClick={() => setTab("sell")} aria-current={tab === "sell" ? "page" : undefined} aria-label="بيع" className="fab grid place-items-center">
                  <ShoppingCart className="h-7 w-7" />
                </button>
              </div>
              {fullAccess && navItem("buy", "شراء", Package)}
              {navItem("debts", "الديون", HandCoins)}
            </div>
          </nav>

          {sheet === "subscription" && <SubscriptionSheet ctx={ctx} notify={notify} onClose={() => setSheet(null)} onChanged={() => void refresh()} />}
          {sheet === "staff" && <StaffSheet ctx={ctx} notify={notify} onClose={() => setSheet(null)} />}
          {sheet === "codes" && <CodesSheet notify={notify} onClose={() => setSheet(null)} />}
          {sheet === "rate" && ctx.fx && (
            <RateSheet ctx={ctx} notify={notify} onClose={() => setSheet(null)}
              onSaved={(rate, at) => { setSheet(null); setFx({ ...ctx.fx!, rate, at }); }} />
          )}
          {sheet === "rename" && <RenameSheet ctx={ctx} notify={notify} onClose={() => setSheet(null)} onSaved={() => { setSheet(null); void refresh(); }} />}
          {receipt && <ReceiptView ctx={ctx} notify={notify} receipt={receipt.data} fresh={receipt.fresh} onClose={() => setReceipt(null)} />}

          {menu && (
            <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="القائمة">
              <button className="sheet-backdrop absolute inset-0" aria-label="إغلاق" onClick={() => setMenu(false)} />
              <div className="absolute inset-x-3 top-3 mx-auto max-w-xl rounded-2xl bg-white p-2 shadow-xl">
                <div className="flex items-center justify-between px-3 py-2">
                  <div className="min-w-0"><div className="truncate font-bold">{ctx.orgName}</div><div className="truncate text-xs text-[var(--muted)]">{ctx.email}</div></div>
                  <button onClick={() => setMenu(false)} className="p-2" aria-label="إغلاق"><X className="h-5 w-5" /></button>
                </div>
                <button onClick={() => { setMenu(false); setSheet("subscription"); }} className="block w-full rounded-xl px-3 py-3 text-start hover:bg-[var(--page)]">
                  <span className="block font-semibold">الاشتراك</span>
                  <span className={`text-xs ${sub?.kind === "expired" ? "text-[var(--pome)]" : "text-[var(--muted)]"}`}>{subscriptionLine(ctx)}</span>
                </button>
                {ctx.fx && (
                  <button onClick={() => { setMenu(false); setSheet("rate"); }} className="block w-full rounded-xl px-3 py-3 text-start hover:bg-[var(--page)]">
                    <span className="block font-semibold">سعر الدولار</span>
                    <span className="num text-xs text-[var(--muted)]">{ctx.fx.rate ? `1$ = ${formatRate(ctx.fx.rate)} ${curShort(ctx.currency)}` : "لم يُحدَّد بعد"}</span>
                  </button>
                )}
                {ctx.role === "owner" && <button onClick={() => { setMenu(false); setSheet("rename"); }} className="block w-full rounded-xl px-3 py-3 text-start font-semibold hover:bg-[var(--page)]">اسم المحل</button>}
                {canManage(ctx) && <button onClick={() => { setMenu(false); setSheet("staff"); }} className="block w-full rounded-xl px-3 py-3 text-start font-semibold hover:bg-[var(--page)]">الموظفون</button>}
                {ctx.isPlatformOwner && <button onClick={() => { setMenu(false); setSheet("codes"); }} className="block w-full rounded-xl px-3 py-3 text-start font-semibold hover:bg-[var(--page)]">إصدار أكواد للوكلاء</button>}
                <div className="px-3 pb-1 pt-2 text-xs text-[var(--muted)]">المظهر</div>
                <div className="seg mx-3 mb-2">
                  {THEMES.map((t) => <button key={t.id} aria-pressed={theme === t.id} onClick={() => setTheme(t.id)}>{t.name.split(":")[0]}</button>)}
                </div>
                {canSeePro && (
                  <a href={withBasePath("/pro/", basePath)} className="block rounded-xl px-3 py-3 hover:bg-[var(--page)]">
                    <span className="block font-semibold">البرنامج الكامل</span>
                    <span className="text-xs text-[var(--muted)]">كل الشاشات والتقارير القديمة، على نفس الدفاتر</span>
                  </a>
                )}
                <button onClick={() => { setMenu(false); void supabase.auth.signOut(); }} className="flex w-full items-center gap-2 rounded-xl px-3 py-3 font-semibold text-[var(--pome)] hover:bg-[var(--page)]"><LogOut className="h-4 w-4" />تسجيل الخروج</button>
              </div>
            </div>
          )}
        </>
      )}
    </Shell>
  );
}

function Shell({ children, theme }: { children: React.ReactNode; theme: ThemeId }) {
  return <div dir="rtl" className={`sama theme-${theme} px-4`}><div className="mx-auto max-w-xl">{children}</div></div>;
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
    <div className="space-y-4 pb-10">
      <div className="counter -mx-4 rounded-b-[28px] px-6 pb-10 pt-16 text-center">
        <div className="text-5xl font-bold tracking-tight">سما</div>
        <div className="mt-3 text-[15px] leading-7 text-[var(--on-bar-muted)]">دفتر محلك الذكي: بيع وشراء ومصاريف وديون، وحساب ربحك كل يوم.</div>
      </div>
      <input className="field" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="البريد الإلكتروني" dir="ltr" />
      <input className="field" type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="كلمة المرور" dir="ltr" />
      <button onClick={() => void go()} disabled={busy} className="btn btn-primary w-full !min-h-12 text-base">{busy ? "…" : mode === "in" ? "دخول" : "إنشاء حساب"}</button>
      <div className="flex justify-between text-base">
        <button onClick={() => setMode(mode === "in" ? "up" : "in")} className="font-semibold text-[var(--night)]">{mode === "in" ? "حساب جديد" : "عندي حساب"}</button>
        {mode === "in" && <button onClick={() => void forgot()} className="text-[var(--muted)]">نسيت كلمة المرور</button>}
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
    <div className="space-y-4">
      <h2 className="pt-10 text-2xl font-bold">كلمة مرور جديدة</h2>
      <input className="field" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" />
      <button onClick={() => void save()} disabled={busy} className="btn btn-primary w-full !min-h-12 text-base">حفظ</button>
    </div>
  );
}

/** The local currency guessed from the device time zone; the owner can change it on the same screen. */
function guessCurrency(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const byZone: Record<string, string> = {
      "Asia/Damascus": "SYP", "Asia/Baghdad": "IQD", "Asia/Beirut": "LBP", "Asia/Amman": "JOD", "Europe/Istanbul": "TRY",
      "Asia/Riyadh": "SAR", "Asia/Dubai": "AED", "Africa/Cairo": "EGP",
    };
    return byZone[tz] ?? "USD";
  } catch { return "USD"; }
}

function Setup({ notify, onDone }: { notify: Notify; onDone: () => void }) {
  const [mode, setMode] = useState<"choose" | "owner" | "staff">("choose");
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState(guessCurrency);
  const [cash, setCash] = useState("");
  const [rate, setRate] = useState("");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  useEffect(() => { void supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? "")); }, []);
  async function go() {
    if (!name.trim()) return notify("err", "اكتب اسم المحل.");
    setBusy(true);
    try {
      await createShop(supabase, name, currency);
      if (cash.trim() || (currency !== "USD" && rate.trim())) {
        const c = await loadContext(supabase);
        if (c && cash.trim()) await recordOpeningCash(supabase, c, parseMinor(cash, c.decimals));
        if (c && currency !== "USD" && rate.trim()) await setExchangeRate(supabase, c, rate);
      }
      notify("ok", "جاهز. ابدأ بأول عملية بيع.");
      onDone();
    }
    catch (e) { notify("err", e instanceof Error ? e.message : "تعذر الإنشاء"); onDone(); }
    setBusy(false);
  }
  if (mode === "choose") return (
    <div className="space-y-3 pt-10">
      <h2 className="text-2xl font-bold">أهلاً بك</h2>
      <button onClick={() => setMode("owner")} className="tile block w-full p-4 text-start">
        <span className="block text-lg font-bold">أنا صاحب المحل</span>
        <span className="text-sm text-[var(--muted)]">أنشئ محلك الآن، ومعه تجربة مجانية كاملة.</span>
      </button>
      <button onClick={() => setMode("staff")} className="tile block w-full p-4 text-start">
        <span className="block text-lg font-bold">أنا موظف في محل</span>
        <span className="text-sm text-[var(--muted)]">صاحب المحل يضيفك ببريدك.</span>
      </button>
      <button onClick={() => void supabase.auth.signOut()} className="w-full py-3 text-sm text-[var(--muted)]">تسجيل الخروج</button>
    </div>
  );
  if (mode === "staff") return (
    <div className="space-y-4 pt-10">
      <h2 className="text-2xl font-bold">أعطِ بريدك لصاحب المحل</h2>
      <div className="tile p-4 text-center">
        <div className="num text-lg font-bold" dir="ltr">{email}</div>
        <p className="mt-2 text-sm leading-6 text-[var(--muted)]">يكتبه من القائمة، ثم «الموظفون». بعدها اضغط «تحديث» هنا.</p>
      </div>
      <button onClick={onDone} className="btn btn-primary w-full !min-h-12">تحديث</button>
      <button onClick={() => setMode("choose")} className="w-full py-2 text-sm text-[var(--muted)]">رجوع</button>
    </div>
  );
  return (
    <div className="space-y-4">
      <h2 className="pt-10 text-2xl font-bold">أسئلة قليلة فقط</h2>
      <div>
        <div className="mb-1 text-sm text-[var(--muted)]">اسم المحل</div>
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="مثلاً: بقالة الأمل" />
      </div>
      <div>
        <div className="mb-1 text-sm text-[var(--muted)]">العملة التي تبيع بها</div>
        <div className="grid grid-cols-5 gap-2">
          {CURRENCIES.map((c) => (
            <button key={c} onClick={() => setCurrency(c)} aria-pressed={currency === c} className={`btn !px-0 num ${currency === c ? "btn-night" : "btn-soft"}`}>{c}</button>
          ))}
        </div>
      </div>
      <div>
        <div className="mb-1 text-sm text-[var(--muted)]">كم في الصندوق الآن؟ ({curShort(currency)})</div>
        <input className="field num" inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} placeholder="0" />
        <p className="mt-1 text-xs leading-5 text-[var(--muted)]">النقد الموجود في درج المحل اليوم، حتى تكون أرقام الصندوق صحيحة من البداية.</p>
      </div>
      {currency !== "USD" && (
        <div>
          <div className="mb-1 text-sm text-[var(--muted)]">سعر الدولار اليوم (اختياري)</div>
          <div className="flex items-center gap-2">
            <span className="num font-bold">1$ =</span>
            <input className="field num flex-1" inputMode="decimal" dir="ltr" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="مثلاً 12000" />
            <span className="font-semibold">{curShort(currency)}</span>
          </div>
          <p className="mt-1 text-xs leading-5 text-[var(--muted)]">لتسعير بعض الأصناف بالدولار. تغيّره متى شئت من الأعلى.</p>
        </div>
      )}
      <button onClick={() => void go()} disabled={busy} className="btn btn-primary w-full !min-h-12 text-base">{busy ? "…" : "ابدأ"}</button>
      <button onClick={() => setMode("choose")} className="w-full py-2 text-sm text-[var(--muted)]">رجوع</button>
    </div>
  );
}
