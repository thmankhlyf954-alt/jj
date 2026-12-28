"use client";
// Sama Business — Premium Edition. One responsive app for web and the Android (Capacitor) build:
// navy sidebar on wide screens, bottom navigation with a prominent "add" button on phones.
// All money operations still go through the same tested functions in lib/shop.ts.
import { pickNumbers } from "@/lib/pick-number";
import { useBackLayer } from "@/lib/use-back-layer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, KeyRound, LogOut, Settings as SettingsIcon, Sparkles, X } from "lucide-react";
import { AUTH_KEY, OPENED_FOR_RECOVERY, isSupabaseConfigured, supabase } from "@/lib/supabase";
import { localizeErrorText } from "@/lib/rpc-errors";
import { ShopBoxesCard } from "./ShopBoxes";
import { withBasePath } from "@/lib/base-path";
import type { Receipt } from "@/lib/share";
import { clearDeviceCaches, readSavedContext, readSavedToday, sameContext, saveContext, saveToday, storedSession } from "@/lib/fast-start";
import { isNetworkError } from "@/lib/op-key";
import { checkForUpdate, type UpdateInfo } from "@/lib/app-update";
import { installErrorReporting } from "@/lib/error-report";
import { checkDevice, deviceLabel, rememberKicked, takeKicked } from "@/lib/device-session";
import { isNative, openExternal } from "@/lib/native-share";
import { forgetReminders, onReminderTap, refreshReminders } from "@/lib/debt-due";
import { nativeGoogleSignIn } from "@/lib/native-oauth";
import { loadUnread, SUPPORT_EVENT } from "@/lib/support";
import { CONFIRMED_EVENT, announceNewShop, createShop, loadContext, loadRateDate, loadReceipt, loadToday, todayISO, reconcilePendingTrades, syncOutbox, subscriptionState, switchToLira, withQueuedToday, type ShopContext, type TodayFigures } from "@/lib/shop";
import { accountName, signInEmail } from "@/lib/staff-login";
import { needsTodayRate } from "@/lib/cash-book";
import { InstallApp } from "@/components/public/InstallApp";
import { SocialLinks } from "@/components/public/SocialLinks";
import { canManage, StaffSheet, subscriptionLine } from "./ShopAdmin";
import { ScanSell } from "./ScanSell";
import { StartGuide } from "./StartGuide";
import { canCloseTill, canReturn } from "./roles";
import { OutboxBar } from "./OutboxBar";
import { OUTBOX_EVENT, outboxKey, queuedTotals, readOutbox, writeOutbox, type OutboxItem } from "@/lib/outbox";
import { FxEditor, looksLikeOldLira, OldLiraNote, useFx } from "@/components/premium/fx";
import { isOffline } from "@/lib/offline-read";
import { formatRate, normalizeRate, otherCurrency } from "@/lib/fx";
import { DebtsScreen, ExpenseScreen, ReceiptView, TradeScreen, type Notify } from "./ShopScreens";
import { dateText, planName } from "./ShopBits";
import { LangContext, LANG_KEY, daysText, dirFor, useTr, type Lang } from "@/components/premium/i18n";
import { isProTab, tabAllowed, type Tab } from "@/components/premium/types";
import type { ProSection } from "@/components/premium/pro/ProWorkspace";
import type { ComponentType } from "react";
import { entriesFor, groupOf, type NavEntry } from "@/components/premium/nav";
import { AddSheet, BottomNav, MenuButton, MoreSheet, NotificationsList, PSheet, Sidebar, Topbar, type Note, type QuickAction } from "@/components/premium/Chrome";
import { Dashboard } from "@/components/premium/Dashboard";
import type { Appearance } from "@/components/premium/SystemScreens";
import { hasHabits, rankActions, recordUse, type ActionId } from "@/components/premium/usage";
import { Icon3D, SamaLogo, type Icon3DName } from "@/components/premium/Icon3D";
import { paintStatusBar } from "@/lib/status-bar";
import "./shop.css";
import "@/components/premium/premium.css";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const APPEARANCE_KEY = "sama-appearance";

const TITLES: Record<Tab, [string, string]> = {
  home: ["لوحة التحكم", "Dashboard"], sell: ["المبيعات", "Sales"], buy: ["المخزون · فاتورة مورد", "Inventory · supplier invoice"], stock: ["المخزون", "Inventory"],
  expense: ["المصروفات", "Expenses"], debts: ["الديون والحقوق", "Debts & receivables"], contacts: ["العملاء والموردون", "Customers & suppliers"],
  settings: ["الإعدادات", "Settings"], help: ["الدعم", "Support"],
  history: ["سجل العمليات", "Activity history"], invoices: ["سجل الفواتير", "Invoice history"],
  cash: ["الصندوق", "Cash box"], reports: ["التقارير والتحليلات", "Reports & analytics"],
  partners: ["كشوف الحسابات وأعمار الديون", "Statements & aging"],
  owner: ["لوحة مالك المنصة", "Platform owner"],
};
const ORG_KEY = "sama-org";
// Screens that are not needed to open the app or to sell load on first use, so the first
// download on a weak connection is smaller. They are fetched quietly once the app is idle
// (see warmUp below), so they still open without internet later.
const loadPro = () => import("@/components/premium/pro/ProWorkspace");
const loadInventory = () => import("./ShopInventory");
const loadContacts = () => import("./ContactsScreen");
const loadStatement = () => import("./StatementSheet");
const loadDebtLink = () => import("./DebtLinkSheet");
const loadSubscriptions = () => import("./Subscriptions");
const loadDoctor = () => import("./DoctorSheet");
const loadInvoices = () => import("./InvoiceHistory");
const loadSupport = () => import("./SupportDesk");
const loadReturn = () => import("./ReturnSheet");
const loadTill = () => import("./TillSheet");
const loadCash = () => import("./CashBook");
const loadActivity = () => import("./ActivityFeed");
const loadSearch = () => import("@/components/premium/SearchPalette");
const loadReports = () => import("./FinancialReports");
const loadSettings = () => import("@/components/premium/SystemScreens");
/**
 * A screen loaded on first use. If its file cannot be fetched (no internet before it was ever
 * kept), it shows a retry button instead of taking the whole app down, and retrying loads again.
 */
function lazyScreen<P extends object>(load: () => Promise<ComponentType<P>>, sheet = false) {
  let kept: ComponentType<P> | null = null;
  return function LazyScreen(props: P) {
    const tr = useTr();
    const [Screen, setScreen] = useState<ComponentType<P> | null>(() => kept);
    const [failed, setFailed] = useState(false);
    const attempt = useCallback(() => {
      setFailed(false);
      load().then((c) => { kept = c; setScreen(() => c); }).catch(() => setFailed(true));
    }, []);
    useEffect(() => { if (!kept) attempt(); }, [attempt]);
    if (Screen) return <Screen {...props} />;
    const body = failed ? (
      <div className="flex flex-col items-center gap-3 text-center">
        <p className="text-[var(--p-muted)]">{tr("هذه الشاشة تحتاج الإنترنت لتُفتح أول مرة.", "This screen needs the internet the first time it opens.")}</p>
        <button className="btn btn-primary" onClick={attempt}>{tr("أعد المحاولة", "Try again")}</button>
      </div>
    ) : <span className="text-[var(--p-muted)]">…</span>;
    return sheet
      ? <div className="fixed inset-x-0 bottom-0 z-50 mx-auto max-w-xl rounded-t-3xl bg-[var(--p-surface,#fff)] p-6 shadow-lg">{body}</div>
      : <div className="grid min-h-[40vh] place-items-center p-6">{body}</div>;
  };
}
const ProWorkspace = lazyScreen(() => loadPro().then((m) => m.ProWorkspace));
const FinancialReports = lazyScreen(() => loadReports().then((m) => m.FinancialReports));
const InventoryScreen = lazyScreen(() => loadInventory().then((m) => m.InventoryScreen));
const ContactsScreen = lazyScreen(() => loadContacts().then((m) => m.ContactsScreen));
const DebtLinkPicker = lazyScreen(() => loadDebtLink().then((m) => m.DebtLinkPicker), true);
const StatementSheet = lazyScreen(() => loadStatement().then((m) => m.StatementSheet), true);
const PlatformScreen = lazyScreen(() => loadSubscriptions().then((m) => m.PlatformScreen));
const SubscriptionSheet = lazyScreen(() => loadSubscriptions().then((m) => m.SubscriptionSheet), true);
const DoctorSheet = lazyScreen(() => loadDoctor().then((m) => m.DoctorSheet), true);
const InvoiceHistory = lazyScreen(() => loadInvoices().then((m) => m.InvoiceHistory));
const SupportDesk = lazyScreen(() => loadSupport().then((m) => m.SupportDesk));
const SettingsScreen = lazyScreen(() => loadSettings().then((m) => m.SettingsScreen));
const ReturnSheet = lazyScreen(() => loadReturn().then((m) => m.ReturnSheet), true);
const TillSheet = lazyScreen(() => loadTill().then((m) => m.TillSheet), true);
const CashBook = lazyScreen(() => loadCash().then((m) => m.CashBook));
const ActivityFeed = lazyScreen(() => loadActivity().then((m) => m.ActivityFeed));
const SearchPalette = lazyScreen(() => loadSearch().then((m) => m.SearchPalette), true);
function warmUp() {
  const go = () => { for (const f of [loadInventory, loadSearch, loadCash, loadActivity, loadReturn, loadTill, loadReports, loadContacts, loadStatement, loadInvoices, loadSettings, loadSubscriptions, loadDoctor, loadSupport, loadPro]) void f().catch(() => undefined); };
  const w = window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void };
  if (w.requestIdleCallback) w.requestIdleCallback(go, { timeout: 3000 }); else window.setTimeout(go, 1500);
}

// CTX_KEY lives in fast-start.ts with the other device copies (all cleared on sign-out).
/** Sign out and forget the shop context saved for offline use on this device. */
const SIGN_OUT_EVENT = "sama-sign-out";
function signOutClean() {
  clearDeviceCaches();
  // The sign-in screen shows at once. With an expired token and no connection the library would first
  // try to renew it for half a minute, so that token is simply dropped.
  window.dispatchEvent(new Event(SIGN_OUT_EVENT));
  const kept = storedSession(AUTH_KEY);
  if (kept && (kept.expires_at ?? 0) * 1000 < Date.now()) { try { localStorage.removeItem(AUTH_KEY); } catch { /* the library removes it */ } }
  // This device, whatever the connection: the plain sign-out keeps the session when the server
  // cannot be reached, and the next person would open this account.
  return supabase.auth.signOut({ scope: "local" });
}
/** A «new password» link is open: the shop waits until the password is saved. */
let recovering = OPENED_FOR_RECOVERY;
const BRANCH_KEY = "sama-branch:";
// The journal/accounts, warehouses and company sections of ProWorkspace have no tab any more,
// so a link inside ProWorkspace to one of them goes nowhere (see onSection below).
// «الصندوق» (cash) is a shop screen now (CashBook); transfers between cash boxes were removed.
const PRO_SECTION: Partial<Record<Tab, ProSection>> = {
  reports: "reports", partners: "contacts", owner: "owner",
};

function readStore(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writeStore(key: string, v: string) {
  try { window.localStorage.setItem(key, v); } catch { /* storage may be unavailable */ }
}

function useAppearance(): [Appearance, (a: Appearance) => void, boolean] {
  const [appearance, setAppearance] = useState<Appearance>("light");
  const [systemDark, setSystemDark] = useState(false);
  useEffect(() => {
    const saved = readStore(APPEARANCE_KEY);
    if (saved === "light" || saved === "dark" || saved === "system") setAppearance(saved);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    setSystemDark(mq.matches);
    const on = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  const dark = appearance === "dark" || (appearance === "system" && systemDark);
  useEffect(() => { document.documentElement.dataset.theme = dark ? "dark" : "light"; }, [dark]);
  const choose = useCallback((a: Appearance) => { setAppearance(a); writeStore(APPEARANCE_KEY, a); }, []);
  return [appearance, choose, dark];
}

function useLanguage(): [Lang, (l: Lang) => void] {
  const [lang, setLang] = useState<Lang>("ar");
  useEffect(() => { if (readStore(LANG_KEY) === "en") setLang("en"); }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dirFor(lang);
  }, [lang]);
  const choose = useCallback((l: Lang) => { setLang(l); writeStore(LANG_KEY, l); }, []);
  return [lang, choose];
}

export function ShopApp() {
  const [lang, setLang] = useLanguage();
  return (
    <LangContext.Provider value={lang}>
      <App lang={lang} setLang={setLang} />
    </LangContext.Provider>
  );
}

function App({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  const tr = useTr();
  const [phase, setPhase] = useState<"loading" | "login" | "recovery" | "setup" | "chooseOrg" | "chooseBranch" | "ready">("loading");
  const [ctx, setCtx] = useState<ShopContext | null>(null);
  const [tab, setTab] = useState<Tab>("home");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string; at: number } | null>(null);
  const [todayKey, setTodayKey] = useState(0);
  const [today, setToday] = useState<TodayFigures | null>(null);
  const [todayBusy, setTodayBusy] = useState(false);
  const [sheet, setSheet] = useState<"subscription" | "staff" | "codes" | "add" | "more" | "notes" | "till" | "debtlink" | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchUsed, setSearchUsed] = useState(false); // stays mounted after the first use, with its loaded lists
  const openSearch = useCallback(() => { setSearchUsed(true); setSearchOpen(true); }, []);
  const [collapsed, setCollapsed] = useState(false);
  const [appearance, setAppearance, dark] = useAppearance();
  const darkTop = dark || phase === "login" || (phase === "ready" && tab === "home");
  useEffect(() => paintStatusBar(darkTop), [darkTop]);
  const [receipt, setReceipt] = useState<{ data: Receipt; fresh: boolean } | null>(null);
  const [statement, setStatement] = useState<{ id: string; name: string; phone: string | null; side: "receivable" | "payable" } | null>(null);
  const [fxOpen, setFxOpen] = useState(false);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const { fx: fxSetting } = useFx(ctx?.orgId ?? "");
  const fxOther = ctx ? otherCurrency(ctx.currency, fxSetting) : null;
  let fxLine = "";
  if (ctx && fxSetting && fxOther) {
    let rate = fxSetting.rate;
    try { rate = formatRate(rate); } catch { /* shown raw */ }
    fxLine = `1$ = ${rate}`;
  }
  // The shop types the dollar rate every day; until it does, a reminder sits in the notifications.
  const [rateDate, setRateDate] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!ctx?.orgId || ctx.currency === "USD") return;
    let live = true;
    void loadRateDate(supabase, ctx).then((d) => { if (live) setRateDate(d); });
    return () => { live = false; };
  }, [ctx, fxSetting?.rate, todayKey]);
  const [returning, setReturning] = useState<{ id: string; kind: "sales" | "purchase" } | null>(null);
  const [statementVersion, setStatementVersion] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => { if (readStore("sama-sidebar") === "collapsed") setCollapsed(true); }, []);

  const notify: Notify = useCallback((type, text) => {
    setMsg({ type, text: type === "err" ? localizeErrorText(text) : text, at: Date.now() });
    if (timer.current) clearTimeout(timer.current);
    // Success: short and quiet. Error: stays long enough to read, a short vibration draws the eye.
    if (type === "err") { try { navigator.vibrate?.([40, 60, 40]); } catch { /* optional */ } }
    timer.current = setTimeout(() => setMsg(null), type === "ok" ? 3200 : 10000);
  }, []);

  // Bumped by sign-out and by switching shop or branch: an older check still running is ignored.
  const generation = useRef(0);
  // background: the app is already open from the saved copy; only a real change is applied.
  // One account, one device (0079): signed in elsewhere → this device signs out and says why.
  // Unsent offline operations stay on the device and go out at the next sign-in here.
  const kick = useCallback(async (other: string | null) => {
    let unsent = 0;
    try {
      const { data } = await supabase.auth.getSession();
      const uid = data.session?.user.id ?? "";
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) ?? "";
        if (uid && k.startsWith("sama-outbox:") && k.endsWith(`:${uid}`)) unsent += readOutbox(k).length;
      }
    } catch { /* storage is optional */ }
    rememberKicked(other, unsent);
    generation.current++;
    clearDeviceCaches();
    // This device only: the other device keeps its own sign-in.
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    setCtx(null); setPhase("login");
  }, []);
  const deviceCheck = useCallback(async (): Promise<boolean> => {
    const d = await checkDevice(supabase, deviceLabel(isNative()));
    if (d.state === "kicked") { await kick(d.other); return false; }
    if (d.state === "ok" && d.replaced != null) {
      notify("ok", tr(`حسابك يعمل الآن على هذا الجهاز فقط${d.replaced ? `، وخرج من «${d.replaced}»` : ""}.`, `Your account now works on this device only${d.replaced ? `; signed out of "${d.replaced}"` : ""}.`));
    }
    return true;
  }, [kick, notify, tr]);

  const refresh = useCallback(async (background = false) => {
    const gen = generation.current;
    // Claim or check this device before reading the shop (an old device reads nothing anyway).
    if (!(await deviceCheck()) || gen !== generation.current) return;
    try {
      const c = await loadContext(supabase, readStore(ORG_KEY), (org) => readStore(`${BRANCH_KEY}${org}`));
      if (gen !== generation.current) return;
      if (!c) {
        // The server refused this sign-in (a failed connection throws instead): never keep the saved shop.
        clearDeviceCaches();
        void supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
        setPhase("login"); setCtx(null); return;
      }
      if (background && c.orgId && !c.needsOrgChoice && c.branchId) {
        setCtx((cur) => (sameContext(cur, c) ? cur : c));
        saveContext(c);
        return;
      }
      setCtx(c);
      if (c.needsOrgChoice) setPhase("chooseOrg");
      else if (!c.orgId) setPhase("setup");
      else if (!c.branchId && (c.branches?.length ?? 0) > 1) setPhase("chooseBranch");
      else { setPhase("ready"); saveContext(c); }
    } catch (e) {
      // Weak or no connection while already open from the saved copy: keep working.
      if (background || gen !== generation.current) return;
      const m = e instanceof Error ? e.message : "";
      if (await resumeOffline(isNetworkError(m))) return;
      notify("err", e instanceof Error ? e.message : tr("تعذر التحميل", "Could not load")); setPhase("login");
    }
    // Opened without a connection: continue with the last shop context saved on this device.
    // Only the saved shop of the user signed in on this device, never someone else's.
    async function resumeOffline(weakNetwork = false): Promise<boolean> {
      if (!weakNetwork && (typeof navigator === "undefined" || navigator.onLine !== false)) return false;
      try {
        const { data } = await supabase.auth.getSession();
        const saved = readSavedContext<ShopContext>(data.session?.user.id ?? "");
        if (!saved || gen !== generation.current) return false;
        setCtx(saved); setPhase("ready");
        notify("ok", tr("لا يوجد اتصال: يمكنك البيع، وتُرسل المبيعات عند عودة الإنترنت.", "Offline: you can sell; sales are sent when the internet is back."));
        return true;
      } catch { return false; }
    }
  }, [notify, tr, deviceCheck]);

  // Still the account's device? On return to the app, when the connection comes back, every minute.
  useEffect(() => {
    if (phase !== "ready") return;
    const again = () => { if (document.visibilityState === "visible") void deviceCheck(); };
    const t = window.setInterval(again, 60000);
    document.addEventListener("visibilitychange", again);
    window.addEventListener("online", again);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", again); window.removeEventListener("online", again); };
  }, [phase, deviceCheck]);

  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") { recovering = true; generation.current++; setPhase("recovery"); }
      else if (event === "SIGNED_OUT") signedOut();
    });
    const signedOut = () => { recovering = false; generation.current++; clearDeviceCaches(); setCtx(null); setPhase("login"); };
    window.addEventListener(SIGN_OUT_EVENT, signedOut);
    const leave = () => { sub.subscription.unsubscribe(); window.removeEventListener(SIGN_OUT_EVENT, signedOut); };
    if (recovering) {
      void supabase.auth.getSession().then(({ data }) => setPhase(data.session ? "recovery" : "login"));
      return leave;
    }
    // With a saved shop for the user signed in on this device the app
    // opens at once and the server check runs behind it; otherwise it waits for the server.
    const open = (userId: string | undefined) => {
      const saved = readSavedContext<ShopContext>(userId ?? "");
      if (saved) { setCtx(saved); setPhase("ready"); }
      return !!saved;
    };
    // The kept sign-in is read directly: an expired token must not hold the shop while it is renewed.
    void Promise.resolve(storedSession(AUTH_KEY)?.user?.id).then(async (kept) => {
      const opened = open(kept);
      const { data } = await supabase.auth.getSession();
      if (!data.session) { setCtx(null); setPhase("login"); return; }
      if (recovering) return;
      void refresh(opened || open(data.session.user.id));
    });
    return leave;
  }, [refresh]);

  // Production error log (0062): unexpected errors of a signed-in session, once each.
  useEffect(() => {
    if (phase !== "ready" || !ctx?.orgId) return;
    const org = ctx.orgId;
    return installErrorReporting((r) => supabase.rpc("log_client_error", {
      p_message: r.message, p_stack: r.stack, p_path: r.path, p_build: r.build, p_org: org,
    }), process.env.NEXT_PUBLIC_APP_BUILD || null);
  }, [phase, ctx?.orgId]);
  // Operations carry the phone's date: a clock that is days off would put them on the wrong day.
  useEffect(() => {
    if (phase !== "ready") return;
    void supabase.rpc("shop_today").then(({ data }) => {
      if (typeof data !== "string") return;
      if (Math.abs(Date.parse(todayISO()) - Date.parse(data)) >= 2 * 86_400_000) {
        notify("err", tr(`تاريخ هاتفك خاطئ: هو ${todayISO()} واليوم ${data}. صحّحه من إعدادات الهاتف قبل البيع.`, `Your phone's date is wrong: it says ${todayISO()} but today is ${data}. Correct it before selling.`));
      }
    });
  }, [phase, notify, tr]);
  // Android app: a newer signed release (checked at launch and whenever the app comes back to the front).
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  useEffect(() => {
    if (phase !== "ready" || !isNative()) return;
    let live = true;
    const check = () => { void checkForUpdate().then((u) => { if (live) setUpdate(u); }); };
    check();
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { live = false; document.removeEventListener("visibilitychange", onVisible); };
  }, [phase]);
  const todayFor = useRef("");
  const [dueNow, setDueNow] = useState({ today: 0, late: 0 });
  const loadTodayFigures = useCallback(async () => {
    if (!ctx?.orgId) return;
    const day = todayISO();
    // Last figures of today for this exact shop, branch, currency and day show at once; anything
    // shown for another one (a switch, or after midnight) is replaced, never carried over.
    const k = `${ctx.orgId}:${ctx.userId}:${ctx.branchId}:${ctx.currency}:${day}`;
    if (todayFor.current !== k) {
      todayFor.current = k;
      setToday(readSavedToday<TodayFigures>(ctx.orgId, ctx.userId, ctx.branchId, ctx.currency, day));
    }
    setTodayBusy(true);
    try {
      const fresh = await loadToday(supabase, ctx);
      if (todayFor.current !== k) return; // switched meanwhile
      setToday(fresh);
      saveToday(ctx.orgId, ctx.userId, ctx.branchId, ctx.currency, day, fresh);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      // A weak connection is not an error to shout about: the saved figures stay on screen.
      if (!isNetworkError(m)) notify("err", m);
    }
    setTodayBusy(false);
    // The debts were just read: the phone's reminders follow them (paid ones go, the amounts change).
    const due = await refreshReminders(supabase, ctx).catch(() => null);
    if (due && todayFor.current === k) setDueNow(due);
  }, [ctx, notify]);
  useEffect(() => { if (phase === "login") { setDueNow({ today: 0, late: 0 }); void forgetReminders(); } }, [phase]);
  useEffect(() => { if (phase === "ready") void loadTodayFigures(); }, [phase, loadTodayFigures, todayKey]);
  useEffect(() => pickNumbers(document), []);
  useEffect(() => { if (phase === "ready") { warmUp(); void announceNewShop(supabase); } }, [phase]);
  const changed = useCallback(() => setTodayKey((k) => k + 1), []);
  // Sales/purchases sent before a restart or a dropped connection: tell the user which committed.
  useEffect(() => {
    if (phase !== "ready" || !ctx?.orgId) return;
    void reconcilePendingTrades(supabase, ctx).then((nums) => {
      if (nums.length) { notify("ok", tr(`عمليات سُجّلت رغم انقطاع الاتصال: ${nums.join("، ")}`, `Recorded despite the lost connection: ${nums.join(", ")}`)); changed(); }
    }).catch(() => { /* offline: try next time */ });
  }, [phase, ctx, notify, tr, changed]);

  // Offline operations: send the device queue now, when the connection returns, and every minute.
  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const refreshOutbox = useCallback(() => { if (ctx) setOutbox(readOutbox(outboxKey(ctx.orgId, ctx.userId))); }, [ctx]);
  const syncing = useRef(false);
  const sync = useCallback(async () => {
    if (!ctx || syncing.current) return;
    syncing.current = true;
    try {
      // A device replaced by another one must not send: the server would refuse and the waiting
      // operations would be marked refused. They stay waiting for the next sign-in here.
      if (!(await deviceCheck())) { syncing.current = false; return; }
      const r = await syncOutbox(supabase, ctx);
      // Sending works quietly in the background: the bar empties by itself; only a refusal speaks.
      if (r.sent) changed();
      if (r.failed) notify("err", tr(`رُفضت ${r.failed} عملية محفوظة؛ افتحها من الشريط أعلى الشاشة.`, `${r.failed} saved operation(s) were refused; open them from the bar at the top.`));
    } catch { /* still offline */ }
    syncing.current = false;
    refreshOutbox();
  }, [ctx, notify, tr, changed, refreshOutbox, deviceCheck]);
  useEffect(() => {
    if (phase !== "ready" || !ctx?.orgId) return;
    void sync();
    const onLine = () => void sync();
    window.addEventListener("online", onLine);
    window.addEventListener(OUTBOX_EVENT, refreshOutbox);
    // A read found queued operations on the server: they left the queue, so today's figures reload.
    window.addEventListener(CONFIRMED_EVENT, changed);
    const t = window.setInterval(() => { if (readOutbox(outboxKey(ctx.orgId, ctx.userId)).some((s) => s.status === "pending")) void sync(); else refreshOutbox(); }, 60000);
    return () => { window.removeEventListener("online", onLine); window.removeEventListener(OUTBOX_EVENT, refreshOutbox); window.removeEventListener(CONFIRMED_EVENT, changed); window.clearInterval(t); };
  }, [phase, ctx, sync, refreshOutbox, changed]);
  const [outboxOpen, setOutboxOpen] = useState(false);
  // What waits on this device shows in the figures now, marked as waiting (never saved this way).
  const queued = useMemo(() => (ctx ? queuedTotals(outbox, ctx.currency, todayISO()) : null), [outbox, ctx]);
  const todayShown = useMemo(() => (queued ? withQueuedToday(today, queued) : today), [today, queued]);

  const openReceipt = useCallback(async (id: string, fresh = false) => {
    if (!ctx) return;
    try { setReceipt({ data: await loadReceipt(supabase, ctx, id), fresh }); }
    catch (e) { notify("err", e instanceof Error ? e.message : tr("تعذر فتح الإيصال", "Could not open the receipt")); }
  }, [ctx, notify, tr]);

  const fullAccess = !!ctx && ["owner", "admin", "accountant"].includes(ctx.role);
  const manager = !!ctx && canManage(ctx);
  const platformOwner = !!ctx?.isPlatformOwner;
  const go = useCallback((t: Tab) => {
    if (!tabAllowed(t, fullAccess, platformOwner)) return;
    if (ctx && t !== "home" && t !== "settings" && t !== "help" && t !== "owner") recordUse(ctx.orgId, ctx.userId, t as ActionId);
    setTab(t);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }, [fullAccess, platformOwner, ctx]);
  // Scan & sell opens the camera where the seller is; the item shows in a half-screen sheet.
  // Back from any section returns to the dashboard; only Back on the dashboard leaves the app.
  useBackLayer(phase === "ready" && tab !== "home", () => setTab("home"));
  useEffect(() => (phase === "ready" ? onReminderTap(() => go("debts")) : undefined), [phase, go]);
  const [scanRequest, setScanRequest] = useState(0);
  const [pendingCode, setPendingCode] = useState<string | null>(null);
  // On the sale screen the scan adds to the invoice being built there instead.
  const [scanPending, setScanPending] = useState(false);
  const consumeScan = useCallback(() => setScanPending(false), []);
  const scanSell = useCallback(() => {
    if (ctx) recordUse(ctx.orgId, ctx.userId, "scan");
    if (tab === "sell") setScanPending(true);
    else setScanRequest((n) => n + 1);
  }, [ctx, tab]);
  const sellUnknown = useCallback((code: string) => {
    setPendingCode(code);
    setTab("sell");
    window.scrollTo({ top: 0 });
  }, []);
  const consumeCode = useCallback(() => setPendingCode(null), []);
  const [invoiceKind, setInvoiceKind] = useState<"sales" | "purchases">("sales");
  const switchOrg = useCallback((id: string) => {
    generation.current++;
    writeStore(ORG_KEY, id);
    setTab("home"); setToday(null); setPhase("loading");
    void refresh();
  }, [refresh]);
  const switchBranch = useCallback((orgId: string, branchId: string) => {
    generation.current++;
    writeStore(`${BRANCH_KEY}${orgId}`, branchId);
    setTab("home"); setToday(null); setPhase("loading");
    void refresh();
  }, [refresh]);
  const signOut = useCallback(() => { generation.current++; void signOutClean(); }, []);

  // Ctrl/⌘ + K opens the global search.
  useEffect(() => {
    if (phase !== "ready") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openSearch(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, openSearch]);

  const sub = ctx && !ctx.isPlatformOwner ? subscriptionState(ctx.planCode, ctx.periodEnd) : null;
  const entries = useMemo(() => entriesFor(fullAccess, manager, platformOwner), [fullAccess, manager, platformOwner]);

  // Answers from support, and (platform owner) messages waiting for one: read on opening, on return
  // to the app, every three minutes, and right after a conversation was read.
  const [support, setSupport] = useState({ mine: 0, inbox: 0 });
  const supportOrg = phase === "ready" ? ctx?.orgId : undefined;
  useEffect(() => {
    if (!supportOrg) return;
    let live = true;
    const read = () => {
      if (document.visibilityState !== "visible") return;
      void loadUnread(supabase, supportOrg).then((u) => { if (live) setSupport((c) => (c.mine === u.mine && c.inbox === u.inbox ? c : u)); }).catch(() => undefined);
    };
    read();
    const t = window.setInterval(read, 180000);
    document.addEventListener("visibilitychange", read);
    window.addEventListener(SUPPORT_EVENT, read);
    return () => { live = false; window.clearInterval(t); document.removeEventListener("visibilitychange", read); window.removeEventListener(SUPPORT_EVENT, read); };
  }, [supportOrg]);

  const notes: Note[] = useMemo(() => {
    if (!ctx) return [];
    const list: Note[] = [];
    if (support.inbox > 0) list.push({ id: "support-inbox", tone: "red", title: tr("رسائل دعم بانتظار ردك", "Support messages waiting"), body: tr(`محادثات لم تُقرأ: ${support.inbox}`, `Unread conversations: ${support.inbox}`), action: () => go("help") });
    if (support.mine > 0) list.push({ id: "support-answer", tone: "green", title: tr("وصلك رد من الدعم الفني", "Support has answered you"), body: tr("اضغط لقراءته.", "Tap to read it."), action: () => go("help") });
    if (sub?.kind === "expired") list.push({ id: "sub-expired", tone: "red", title: tr("انتهى الاشتراك", "Subscription expired"), body: tr("بياناتك محفوظة. أدخل كود التفعيل لتسجيل عمليات جديدة.", "Your data is safe. Enter an activation code to record new transactions."), action: () => setSheet("subscription") });
    else if (sub?.kind === "trial" && (sub.daysLeft ?? 99) <= 7) list.push({ id: "sub-trial", tone: "gold", title: tr(`باقي ${daysText("ar", sub.daysLeft ?? 0)} من التجربة`, `${daysText("en", sub.daysLeft ?? 0)} left in your trial`), body: tr("فعّل اشتراكك حتى لا يتوقف التسجيل.", "Activate to keep recording without interruption."), action: () => setSheet("subscription") });
    if (today && fullAccess) for (const p of today.lowStock.slice(0, 5)) list.push({ id: `low-${p.name}`, tone: "blue", title: tr(`«${p.name}» ينفد`, `"${p.name}" is running low`), body: tr("راجع الكمية في المخزون.", "Check the quantity in Inventory."), action: () => go("stock") });
    if (today?.profit?.estimated) list.push({ id: "estimated", tone: "gold", title: tr("ربح اليوم تقديري", "Today's profit is an estimate"), body: tr("بعض الأصناف المبيعة بلا سعر شراء مسجّل.", "Some items sold have no recorded purchase cost."), action: fullAccess ? () => go("buy") : undefined });
    if (fullAccess && rateDate !== undefined && needsTodayRate(rateDate, todayISO())) list.push({ id: "rate-today", tone: "gold", title: tr("اكتب سعر صرف اليوم", "Set today's exchange rate"), body: tr("يُحفظ مع كل عملية اليوم.", "It is saved with every operation today."), action: () => setFxOpen(true) });
    if (dueNow.today) list.push({ id: "due-today", tone: "gold", title: tr("موعد تسديد اليوم", "Payments due today"), body: tr(dueNow.today === 1 ? "زبون واحد وعد أن يسدد اليوم." : `${dueNow.today} زبائن وعدوا أن يسددوا اليوم.`, `${dueNow.today} promised to pay today.`), action: () => go("debts") });
    if (dueNow.late) list.push({ id: "due-late", tone: "red", title: tr("تأخروا عن موعدهم", "Late payments"), body: tr(dueNow.late === 1 ? "زبون واحد تأخر عن موعد التسديد." : `${dueNow.late} زبائن تأخروا عن موعد التسديد.`, `${dueNow.late} are late to pay.`), action: () => go("debts") });
    if (today && today.owedToMe > 0n) list.push({ id: "receivables", tone: "green", title: tr("الديون", "Debts"), body: tr("ذكّرهم بواتساب من شاشة الديون.", "Send WhatsApp reminders from Debts."), action: () => go("debts") });
    return list;
  }, [ctx, sub, today, fullAccess, go, tr, rateDate, support, dueNow]);

  if (!isSupabaseConfigured) {
    return <Shell><p className="pt-20 text-center text-[var(--p-red)]">{tr("التطبيق غير مربوط بقاعدة البيانات.", "The app is not connected to its database.")}</p></Shell>;
  }

  // Always on top of every screen and sheet, below the phone's status bar (safe area), so it is
  // never hidden behind the clock or at the bottom of a long page. A solid colour with white text:
  // readable in light and dark mode alike (white on these shades is above 5:1 contrast).
  const toastBg = msg?.type === "ok" ? "#047857" : "#B91C1C";
  const toast = msg && (
    <div key={msg.at} role={msg.type === "err" ? "alert" : "status"} aria-live={msg.type === "err" ? "assertive" : "polite"} onClick={() => setMsg(null)}
      className="sama-toast fixed inset-x-3 z-[100] mx-auto flex max-w-xl items-start gap-3 rounded-2xl px-4 py-3 text-white shadow-2xl ring-1 ring-black/10"
      style={{ top: "max(env(safe-area-inset-top), 12px)", background: toastBg }}>
      <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-white/20">
        {msg.type === "ok" ? <CheckCircle2 className="h-5 w-5" /> : <AlertTriangle className="h-5 w-5" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-bold text-white/90">
          {msg.type === "ok" ? tr("تمت العملية", "Done") : tr("لم تتم العملية", "Not done")}
        </span>
        <span className="block break-words text-[15px] font-semibold leading-6 text-white">{msg.text}</span>
      </span>
      <X className="mt-1 h-4 w-4 shrink-0 text-white/80" aria-hidden />
    </div>
  );

  if (phase !== "ready" || !ctx) {
    return (
      <Shell>
        {toast}
        {phase === "loading" && <div className="grid min-h-screen place-items-center"><div className="flex flex-col items-center gap-4"><SamaLogo size={56} /><span className="text-[var(--p-muted)]">{tr("جارِ التحميل…", "Loading…")}</span></div></div>}
        {phase === "login" && <Login notify={notify} onIn={() => void refresh()} lang={lang} setLang={setLang} />}
        {phase === "recovery" && <AuthFrame lang={lang} setLang={setLang}><NewPassword notify={notify} onDone={() => { recovering = false; void refresh(); }} /></AuthFrame>}
        {phase === "setup" && <AuthFrame lang={lang} setLang={setLang}><Setup notify={notify} onDone={() => void refresh()} /></AuthFrame>}
        {phase === "chooseOrg" && ctx && (
          <AuthFrame lang={lang} setLang={setLang}>
            <Picker title={tr("اختر الشركة", "Choose a company")} hint={tr("لديك أكثر من شركة. اختر التي ستعمل عليها الآن، وتستطيع التبديل من صورتك في الأعلى.", "You belong to several companies. Pick one; you can switch later from your avatar.")}
              items={(ctx.orgs ?? []).map((o) => ({ id: o.id, title: o.name || "—", sub: o.currency }))} icon="branches"
              onPick={(id) => switchOrg(id)} onSignOut={() => void signOutClean()} />
          </AuthFrame>
        )}
        {phase === "chooseBranch" && ctx && (
          <AuthFrame lang={lang} setLang={setLang}>
            <Picker title={tr("اختر الفرع", "Choose a branch")} hint={tr(`«${ctx.orgName}» لها أكثر من فرع. كل بيع وشراء ودفعة يُسجَّل في الفرع وصندوقه الذي تختاره.`, `"${ctx.orgName}" has several branches. Every sale, purchase and payment is recorded in the branch and cash box you choose.`)}
              items={(ctx.branches ?? []).map((b) => ({ id: b.id, title: b.name, sub: "" }))} icon="home"
              onPick={(id) => switchBranch(ctx.orgId, id)} onSignOut={() => void signOutClean()}
              back={(ctx.orgs?.length ?? 0) > 1 ? () => { writeStore(ORG_KEY, ""); setPhase("loading"); void refresh(); } : undefined} />
          </AuthFrame>
        )}
      </Shell>
    );
  }

  const outboxBar = outbox.length > 0 && (
    <OutboxBar ctx={ctx} items={outbox} open={outboxOpen} onToggle={() => setOutboxOpen((v) => !v)} onSync={() => void sync()}
      onChange={(change) => {
        // Applied to the stored queue as it is now (another tab or a sync may have changed it).
        const box = outboxKey(ctx.orgId, ctx.userId);
        const next = change(readOutbox(box));
        writeOutbox(box, next); refreshOutbox(); if (next.some((x) => x.status === "pending")) void sync();
      }} />
  );

  // Every shop works in lira. A shop opened in dollars moves over once, at the rate its owner confirms.
  // (A shop in any other currency keeps working as it is: the server converts dollars only.)
  if (ctx.currency === "USD") {
    return (
      <Shell>
        {toast}
        <AuthFrame lang={lang} setLang={setLang}>
          {outboxBar}
          <LiraSwitch ctx={ctx} pending={outbox.length} online={!isOffline()} notify={notify} onDone={() => { setPhase("loading"); void refresh(); }} onSignOut={() => void signOutClean()} />
        </AuthFrame>
      </Shell>
    );
  }

  const userName = (ctx.email.split("@")[0] || ctx.orgName || "Sama").replace(/[._-]+/g, " ");
  const branchName = (ctx.branches?.length ?? 0) > 1 ? ctx.branches?.find((b) => b.id === ctx.branchId)?.name ?? "" : "";
  const planTitle = planName(ctx.planCode, lang);
  const planLine = subscriptionLine(ctx, lang);
  // Screens of one section (SECTION_GROUPS) share its menu entry, title and a tab switch.
  const group = groupOf(tab);
  const groupTabs = group ? group.tabs.filter((t) => tabAllowed(t.tab, fullAccess, platformOwner)) : [];
  const lead = group?.tabs[0].tab ?? tab;
  const activeEntry = lead;
  const pickEntry = (e: NavEntry) => {
    if (e.tab) go(e.tab);
    else if (e.id === "staff") setSheet("staff");
  };
  const actions: QuickAction[] = ([
    { id: "scan", ar: "بيع بالكاميرا", en: "Scan & sell", hintAr: "امسح الباركود وبِع فوراً", hintEn: "Scan a barcode and sell", icon: "scan", tile: "navy", run: scanSell },
    { id: "sell", ar: "بيع", en: "Sell", hintAr: "فاتورة مبيعات وإيصال", hintEn: "Sales invoice & receipt", icon: "sales", tile: "green", run: () => go("sell") },
    fullAccess && { id: "buy", ar: "المخزون", en: "Inventory", hintAr: "استلام بضاعة وأصناف", hintEn: "Receive goods, items", icon: "purchases", tile: "blue", run: () => go("stock") },
    fullAccess && { id: "expense", ar: "مصروف", en: "Expense", hintAr: "إيجار، كهرباء، رواتب", hintEn: "Rent, utilities, wages", icon: "expenses", tile: "orange", run: () => go("expense") },
    canCloseTill(ctx) && { id: "till", ar: "إغلاق الصندوق", en: "Close the till", hintAr: "عدّ النقد ومطابقته", hintEn: "Count and match the cash", icon: "cashbox", tile: "navy", run: () => { recordUse(ctx.orgId, ctx.userId, "till"); setSheet("till"); } },
    { id: "debts", ar: "قبض أو دفع دَين", en: "Settle a debt", hintAr: "من زبون أو لمورد", hintEn: "From a customer or to a supplier", icon: "debts", tile: "gold", run: () => go("debts") },
    fullAccess && { id: "stock", ar: "صنف أو جرد", en: "Item or count", hintAr: "إضافة صنف وتعديل الكمية", hintEn: "Add items, adjust stock", icon: "inventory", tile: "sky", run: () => go("stock") },
    fullAccess && { id: "contact", ar: "زبون أو مورد", en: "Customer or supplier", hintAr: "إضافة اسم وهاتف", hintEn: "Add a name and phone", icon: "customers", tile: "purple", run: () => go("contacts") },
  ] as Array<QuickAction | false>).filter((a): a is QuickAction => !!a);
  const extra: QuickAction[] = fullAccess ? [
    { id: "invoices", ar: "سجل الفواتير", en: "Invoice history", hintAr: "الداخلة والخارجة", hintEn: "Incoming and outgoing", icon: "invoice", tile: "blue", run: () => go("invoices") },
    { id: "cash", ar: "الصندوق", en: "Cash box", hintAr: "اليوم والعام", hintEn: "Today and overall", icon: "cashbox", tile: "navy", run: () => go("cash") },
    { id: "reports", ar: "التقارير", en: "Reports", hintAr: "ميزان وقوائم مالية", hintEn: "Trial balance & statements", icon: "reports", tile: "purple", run: () => go("reports") },
    { id: "history", ar: "سجل العمليات", en: "Activity history", hintAr: "كل ما سُجّل بالترتيب", hintEn: "Everything recorded, in order", icon: "revenue", tile: "green", run: () => go("history") },
  ] : [];
  const catalog = new Map<string, QuickAction>([...actions, ...extra].map((a) => [a.id === "contact" ? "contacts" : a.id, a]));
  const ranked = rankActions(ctx.orgId, ctx.userId, [...catalog.keys()] as ActionId[]);
  const shortcuts = ranked.slice(0, 4).map((id) => catalog.get(id)!).filter(Boolean);
  const learned = hasHabits(ctx.orgId, ctx.userId);

  const profileMenu = (close: () => void) => (
    <>
      <MenuButton icon={<Icon3D name="subscription" size={26} />} onClick={() => { close(); setSheet("subscription"); }}>
        <span className="min-w-0 flex-1"><span className="block">{tr("الاشتراك", "Subscription")}</span><span className={`block truncate text-xs font-medium ${sub?.kind === "expired" ? "text-[var(--p-red)]" : "text-[var(--p-muted)]"}`}>{planLine}</span></span>
      </MenuButton>
      {manager && <MenuButton icon={<Icon3D name="employees" size={26} />} onClick={() => { close(); setSheet("staff"); }}>{tr("الموظفون", "Staff")}</MenuButton>}
      {ctx.isPlatformOwner && <MenuButton icon={<KeyRound className="h-5 w-5 text-[var(--p-gold)]" />} onClick={() => { close(); go("owner"); }}>{tr("إدارة الاشتراكات", "Manage subscriptions")}</MenuButton>}
      {(ctx.branches?.length ?? 0) > 1 && (
        <div className="my-1 border-y border-[var(--p-line)] py-1">
          <div className="px-3 py-1 text-[12px] font-bold text-[var(--p-muted)]">{tr("تبديل الفرع", "Switch branch")}</div>
          {ctx.branches!.map((b) => (
            <MenuButton key={b.id} icon={<Icon3D name="home" size={22} />} onClick={() => { close(); if (b.id !== ctx.branchId) switchBranch(ctx.orgId, b.id); }}>
              <span className="min-w-0 flex-1 truncate">{b.name}</span>
              {b.id === ctx.branchId && <span className="text-xs text-[var(--p-royal)]">✓</span>}
            </MenuButton>
          ))}
        </div>
      )}
      {(ctx.orgs?.length ?? 0) > 1 && (
        <div className="my-1 border-y border-[var(--p-line)] py-1">
          <div className="px-3 py-1 text-[12px] font-bold text-[var(--p-muted)]">{tr("تبديل الشركة", "Switch company")}</div>
          {ctx.orgs!.map((o) => (
            <MenuButton key={o.id} icon={<Sparkles className={`h-5 w-5 ${o.id === ctx.orgId ? "text-[var(--p-royal)]" : "text-[var(--p-muted)]"}`} />} onClick={() => { close(); if (o.id !== ctx.orgId) switchOrg(o.id); }}>
              <span className="min-w-0 flex-1 truncate">{o.name} <span className="num text-sm font-bold text-[var(--p-muted)]">{o.currency}</span></span>
              {o.id === ctx.orgId && <span className="text-xs text-[var(--p-royal)]">✓</span>}
            </MenuButton>
          ))}
        </div>
      )}
      <MenuButton icon={<SettingsIcon className="h-5 w-5 text-[var(--p-muted)]" />} onClick={() => { close(); go("settings"); }}>{tr("الإعدادات", "Settings")}</MenuButton>
      <MenuButton icon={<LogOut className="h-5 w-5" />} danger onClick={() => { close(); signOut(); }}>{tr("تسجيل الخروج", "Sign out")}</MenuButton>
    </>
  );

  const screenWidth = tab === "home" || (isProTab(tab) && tab !== "reports") ? "" : tab === "stock" || tab === "buy" || tab === "contacts" ? "mx-auto max-w-5xl" : tab === "settings" || tab === "help" ? "" : "mx-auto max-w-3xl";

  return (
    <Shell>
      {toast}
      <div className="p-shell">
        <Sidebar entries={entries} activeId={activeEntry} onSelect={pickEntry} collapsed={collapsed}
          onToggle={() => setCollapsed((c) => { writeStore("sama-sidebar", c ? "open" : "collapsed"); return !c; })}
          planTitle={planTitle} planLine={planLine} onPlan={() => setSheet("subscription")} />
        <div className="p-main">
          <Topbar brand={tab === "home"} onNotes={() => setSheet("notes")} title={group ? tr(...group.title) : tr(...TITLES[tab])} subtitle={`${ctx.orgName}${branchName ? ` · ${branchName}` : ""}${tab === "home" ? ` · ${dateText(new Date(), lang)}` : ""}`}
            onSearch={() => openSearch()} notes={notes} userName={userName} orgName={ctx.orgName} email={accountName(ctx.email)}
            currency={ctx.currency} onCurrency={fullAccess ? () => setFxOpen(true) : undefined}
            lang={lang} onLang={() => setLang(lang === "ar" ? "en" : "ar")} dark={dark} onTheme={() => setAppearance(dark ? "light" : "dark")}
            profileMenu={profileMenu} />

          <main className="p-content">
            {update && (
              <div className="mb-4 flex items-center gap-3 rounded-2xl border border-[var(--p-royal)] bg-[var(--p-royal-soft,#EAF1FF)] p-3">
                <span className="min-w-0 flex-1 text-[14px] leading-6">
                  <b>{tr("نسخة أحدث من التطبيق متاحة", "A newer version of the app is available")}</b>
                  <span className="num mx-1.5" dir="ltr">1.0.{update.latest}</span>
                  <span className="block text-[12.5px] text-[var(--p-muted)]">{tr("نزّلها وثبّتها فوق الحالية؛ بياناتك محفوظة على الخادم.", "Download and install it over this one; your data stays on the server.")}</span>
                </span>
                <button className="btn btn-primary shrink-0" onClick={() => openExternal(update.url)}>{tr("تحديث", "Update")}</button>
              </div>
            )}
            {outboxBar}
            {sub?.kind === "expired" && (
              <div className="mb-4 rounded-2xl border border-[var(--p-red)] bg-[var(--p-red-soft)] p-3 text-[14px] leading-6">
                <b>{tr("انتهى الاشتراك.", "Subscription expired.")}</b> {tr("بياناتك محفوظة وتستطيع رؤيتها، ولتسجيل عمليات جديدة", "Your data is safe and visible. To record new transactions")} {manager ? tr("أدخل كود التفعيل.", "enter an activation code.") : tr("اطلب من صاحب المحل تفعيل الاشتراك.", "ask the shop owner to activate.")}
                {manager && <button onClick={() => setSheet("subscription")} className="btn btn-pome mt-2 w-full">{tr("إدخال كود التفعيل", "Enter activation code")}</button>}
              </div>
            )}
            {sub?.kind === "trial" && (sub.daysLeft ?? 99) <= 3 && (
              <button onClick={() => setSheet("subscription")} className="mb-4 w-full rounded-2xl bg-[var(--p-gold-soft)] px-3 py-2 text-start text-[14px]">
                {tr(`باقي ${daysText("ar", sub.daysLeft ?? 0)} من التجربة المجانية. اضغط لإدخال كود التفعيل.`, `${daysText("en", sub.daysLeft ?? 0)} left in your free trial. Tap to enter an activation code.`)}
              </button>
            )}

            {tab !== "home" && (
              <div className={`mb-3 flex items-center gap-3 lg:hidden ${screenWidth}`}>
                <Icon3D name={entries.find((e) => e.tab === lead)?.icon ?? "home"} size={36} />
                <h1 className="text-[20px] font-bold">{group ? tr(...group.title) : tr(...TITLES[tab])}</h1>
              </div>
            )}

            <div className={screenWidth}>
              {groupTabs.length > 1 && (
                <div className="p-seg mb-3 !flex w-full overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label={group ? tr(...group.title) : ""}>
                  {groupTabs.map((t) => (
                    <button key={t.tab} role="tab" className="flex-1 shrink-0 !min-h-11 !text-[14.5px]" aria-selected={tab === t.tab} onClick={() => go(t.tab)}>{tr(t.ar, t.en)}</button>
                  ))}
                </div>
              )}
              {tab === "home" && <Dashboard shortcuts={shortcuts} learned={learned} ctx={ctx} today={todayShown} todayBusy={todayBusy} onRefreshToday={() => void loadTodayFigures()}
                fullAccess={fullAccess} go={go} openReceipt={(id) => void openReceipt(id)} userName={userName} reloadKey={todayKey}
                guide={fullAccess ? <StartGuide key={ctx.orgId} orgId={ctx.orgId} reloadKey={todayKey} go={(s) => go(s === "item" ? "stock" : "sell")} /> : undefined}
                sections={entries.filter((e) => e.id !== "home")} onSection={pickEntry} onDebtLink={ctx.role === "viewer" ? undefined : () => setSheet("debtlink")}
                boxes={fullAccess ? (card) => <ShopBoxesCard ctx={ctx} go={go} reloadKey={todayKey} lead={card} /> : undefined} />}
              {tab === "stock" && <InventoryScreen reloadKey={todayKey} ctx={ctx} notify={notify} onDone={changed} openReceipt={(id) => void openReceipt(id)} onInvoice={() => go("buy")} />}
              {tab === "buy" && (
                <div className="space-y-2">
                  {/* Part of the inventory section, not a separate one: back goes to the items. */}
                  <button type="button" onClick={() => go("stock")} className="btn btn-soft mt-3 !min-h-10 text-sm">{tr("← المخزون", "← Inventory")}</button>
                  <TradeScreen key={ctx.branchId} ctx={ctx} notify={notify} kind="purchase" onDone={changed} openReceipt={(id, f) => void openReceipt(id, f)} />
                </div>
              )}
              {tab === "sell" && <TradeScreen key={ctx.branchId} autoScan={scanPending} onAutoScanned={consumeScan} initialCode={pendingCode} onInitialCode={consumeCode} ctx={ctx} notify={notify} kind="sales" onDone={changed} openReceipt={(id, f) => void openReceipt(id, f)} />}
              {tab === "expense" && <ExpenseScreen ctx={ctx} notify={notify} onDone={changed} />}
              {tab === "debts" && <DebtsScreen ctx={ctx} notify={notify} onDone={changed} onStatement={(b) => setStatement({ id: b.contactId, name: b.name, phone: b.phone, side: b.side })} />}
              {tab === "contacts" && <ContactsScreen ctx={ctx} notify={notify} onDone={changed} />}
              {tab === "settings" && <SettingsScreen appearance={appearance} setAppearance={setAppearance} lang={lang} setLang={setLang} planLine={planLine}
                onSubscription={() => setSheet("subscription")} onStaff={manager ? () => setSheet("staff") : null} onCodes={ctx.isPlatformOwner ? () => go("owner") : null}
                onFx={fullAccess ? () => setFxOpen(true) : null} fxLine={fxLine} onDoctor={() => setDoctorOpen(true)} onSignOut={signOut} email={accountName(ctx.email)} orgName={ctx.orgName} currency={ctx.currency} />}
              {tab === "help" && <SupportDesk ctx={ctx} notify={notify} />}
              {tab === "owner" && ctx.isPlatformOwner && <PlatformScreen notify={notify} />}
              {tab === "cash" && <CashBook ctx={ctx} queued={queued} pending={outbox} onRate={fullAccess ? () => setFxOpen(true) : null} onTill={canCloseTill(ctx) ? () => setSheet("till") : null} reloadKey={todayKey} />}
              {tab === "history" && <ActivityFeed ctx={ctx} pending={outbox} canCancelOps={manager} notify={notify} onChanged={changed} />}
              {tab === "invoices" && <InvoiceHistory reloadKey={todayKey} ctx={ctx} kind={invoiceKind} onKind={setInvoiceKind} openReceipt={(id) => void openReceipt(id)} />}
              {tab === "reports" && <FinancialReports ctx={ctx} notify={notify} />}
              {isProTab(tab) && tab !== "reports" && PRO_SECTION[tab] && (
                <ProWorkspace onChanged={changed} section={PRO_SECTION[tab]!} orgId={ctx.orgId} lang={lang}
                  onSection={(s) => {
                    const back = (Object.entries(PRO_SECTION) as Array<[Tab, ProSection]>).find(([, v]) => v === s)?.[0];
                    if (s === "sales" || s === "purchases") { setInvoiceKind(s); go("invoices"); }
                    else if (back) go(back);
                  }} />
              )}
            </div>
          </main>
        </div>
      </div>

      <BottomNav onHome={() => go("home")} onDebts={() => go("debts")} onStock={fullAccess ? () => go("stock") : undefined} onSearch={() => openSearch()}
        active={tab === "home" ? "home" : tab === "debts" || tab === "contacts" || tab === "partners" ? "debts" : tab === "stock" || tab === "buy" ? "stock" : sheet === "more" ? "more" : "other"}
        onAdd={() => { recordUse(ctx.orgId, ctx.userId, "scan"); scanSell(); }} onMore={() => setSheet("more")} />

      <ScanSell ctx={ctx} request={scanRequest} notify={notify} onDone={changed} openReceipt={(id) => void openReceipt(id)} onUnknown={sellUnknown} />
      {searchUsed && <SearchPalette open={searchOpen} onClose={() => setSearchOpen(false)} ctx={ctx} notify={notify} fullAccess={fullAccess}
        onNavigate={go} onOpenReceipt={(id) => void openReceipt(id)} />}
      {sheet === "debtlink" && <DebtLinkPicker ctx={ctx} notify={notify} onClose={() => setSheet(null)} />}
      {sheet === "add" && <AddSheet actions={actions} onClose={() => setSheet(null)} />}
      {sheet === "notes" && <PSheet title={tr("الإشعارات وسجل العمليات", "Notifications & history")} onClose={() => setSheet(null)}><NotesAndHistory ctx={ctx} notes={notes} onPick={() => setSheet(null)} /></PSheet>}
      {sheet === "more" && (
        <MoreSheet entries={entries} onPick={pickEntry} onClose={() => setSheet(null)}
          onSearch={() => { setSheet(null); openSearch(); }} onSignOut={() => { setSheet(null); signOut(); }}
          strip={[
            { id: "lang", icon: <Icon3D name="language" size={26} />, title: lang === "ar" ? "English" : "العربية", run: () => setLang(lang === "ar" ? "en" : "ar") },
            { id: "plan", icon: <Icon3D name="subscription" size={26} />, title: tr("الاشتراك", "Subscription"), hint: planLine, run: () => setSheet("subscription") },
            ...(ctx.isPlatformOwner ? [{ id: "codes", icon: <KeyRound className="h-[22px] w-[22px] text-[var(--p-gold)]" />, title: tr("إدارة الاشتراكات", "Manage subscriptions"), run: () => go("owner") }] : []),
          ]} />
      )}
      {sheet === "subscription" && <SubscriptionSheet ctx={ctx} notify={notify} onClose={() => setSheet(null)} onChanged={() => void refresh()} />}
      {sheet === "staff" && <StaffSheet ctx={ctx} notify={notify} onClose={() => setSheet(null)} />}
      {sheet === "till" && <TillSheet ctx={ctx} notify={notify} onClose={() => setSheet(null)} onDone={changed} />}
      {statement && <StatementSheet ctx={ctx} notify={notify} contact={statement} onClose={() => setStatement(null)} version={statementVersion}
        onReturn={canReturn(ctx, statement.side === "receivable" ? "sales" : "purchase") ? (id) => setReturning({ id, kind: statement.side === "receivable" ? "sales" : "purchase" }) : undefined} />}
      {fxOpen && <FxEditor ctx={ctx} onClose={() => setFxOpen(false)} />}
      {doctorOpen && <DoctorSheet ctx={ctx} notify={notify} onClose={() => setDoctorOpen(false)} onRepaired={changed} />}
      {receipt && <ReceiptView ctx={ctx} notify={notify} receipt={receipt.data} fresh={receipt.fresh} onClose={() => setReceipt(null)}
        onReturn={canReturn(ctx, receipt.data.kind) ? () => setReturning({ id: receipt.data.id, kind: receipt.data.kind }) : undefined} />}
      {returning && <ReturnSheet ctx={ctx} notify={notify} invoiceId={returning.id} kind={returning.kind} onClose={() => setReturning(null)}
        onDone={() => { setReturning(null); setReceipt(null); setStatementVersion((v) => v + 1); changed(); }} />}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const tr = useTr();
  return <div dir={tr("rtl", "ltr")} className="sama premium">{children}</div>;
}

/* ---------------- Sign-in, password recovery, first setup ---------------- */
function AuthFrame({ children, lang, setLang }: { children: React.ReactNode; lang: Lang; setLang: (l: Lang) => void }) {
  const tr = useTr();
  const features: Array<{ icon: Icon3DName; ar: string; en: string }> = [
    { icon: "cashbox", ar: "أمان عالٍ وحماية كاملة لبياناتك", en: "Bank-grade security for your data" },
    { icon: "revenue", ar: "مزامنة سحابية بين جميع الأجهزة", en: "Cloud sync across all your devices" },
    { icon: "reports", ar: "تقارير وأرباح لحظية دقيقة", en: "Exact, real-time profit and reports" },
    { icon: "support", ar: "دعم فني ومساعدة مباشرة", en: "Direct support when you need it" },
  ];
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_1fr]">
      <section className="p-auth-hero flex flex-col justify-between gap-8 px-6 pb-10 pt-[max(env(safe-area-inset-top),28px)] lg:px-14 lg:py-12">
        <div className="flex items-center justify-between">
          <SamaLogo size={48} withText textTone="light" />
          <button type="button" onClick={() => setLang(lang === "ar" ? "en" : "ar")} className="rounded-xl bg-white/10 px-3 py-2 text-[13px] font-semibold text-white hover:bg-white/15">{lang === "ar" ? "English" : "العربية"}</button>
        </div>
        <div className="max-w-xl">
          <h1 className="text-[30px] font-bold leading-tight lg:text-[44px]">{tr("محاسبة ذكية… لنجاح أكبر", "Smart accounting for bigger success")}</h1>
          <p className="mt-3 text-[15px] leading-7 text-white/75 lg:text-[17px]">{tr("إدارة مالية احترافية بسهولة: بيع وشراء ومخزون وديون وأرباح لحظية، للشركات والمتاجر والأفراد.", "Professional finance made simple: sales, purchases, stock, debts and live profit for companies, shops and individuals.")}</p>
        </div>
        <ul className="hidden grid-cols-2 gap-3 lg:grid">
          {features.map((f) => (
            <li key={f.ar} className="p-glass flex items-center gap-3 p-3">
              <Icon3D name={f.icon} size={40} />
              <span className="text-[14px] font-semibold leading-6">{tr(f.ar, f.en)}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="-mt-6 flex items-start justify-center rounded-t-[28px] bg-[var(--p-bg)] px-5 pb-12 pt-8 lg:mt-0 lg:items-center lg:rounded-none lg:px-10">
        <div className="w-full max-w-md">{children}</div>
      </section>
    </div>
  );
}

function Login({ notify, onIn, lang, setLang }: { notify: Notify; onIn: () => void; lang: Lang; setLang: (l: Lang) => void }) {
  const tr = useTr();
  // Signed out because the account was opened on another device (0079).
  const [kicked] = useState(() => takeKicked());
  const [mode, setMode] = useState<"in" | "up">("in");
  // The last e-mail used on this device is filled in again; the session itself stays signed in until «تسجيل الخروج».
  const [email, setEmail] = useState(() => { try { return localStorage.getItem("sama-last-email") ?? ""; } catch { return ""; } });
  const [remember, setRemember] = useState(true);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  // Google is the main way in, on the web and in the Android app (one tap, no password). The e-mail
  // form stays one link away for staff accounts and anyone who prefers it. An existing e-mail
  // account and Google with the same confirmed Gmail are one account.
  const [withEmail, setWithEmail] = useState(false);
  // Shown when the account exists but its email is not confirmed yet: lets the user ask again.
  const [unconfirmed, setUnconfirmed] = useState("");
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (resendAt <= now) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [resendAt, now]);
  const wait = Math.max(0, Math.ceil((resendAt - now) / 1000));
  const authError = (message: string, code?: string) => {
    if (/invalid login/i.test(message)) return tr("الاسم أو البريد أو كلمة المرور غير صحيحة.", "Wrong name, email or password.");
    if (code === "over_email_send_rate_limit" || /email rate limit|rate limit exceeded|for security purposes/i.test(message)) {
      return tr("أُرسلت رسائل كثيرة في وقت قصير. انتظر دقيقة ثم أعد المحاولة.", "Too many emails in a short time. Wait a minute and try again.");
    }
    if (/user already registered/i.test(message)) return tr("هذا البريد مسجّل من قبل. سجّل الدخول، أو اضغط «نسيت كلمة المرور؟».", "This email is already registered. Sign in, or tap “Forgot password?”.");
    if (/error sending|smtp|confirmation email/i.test(message)) return tr("تعذر إرسال رسالة البريد الآن. أعد المحاولة بعد قليل.", "Couldn't send the email right now. Try again shortly.");
    return message;
  };
  const redirectTo = () => `${window.location.origin}${withBasePath("/", basePath)}`;
  async function resend() {
    const e = unconfirmed || signInEmail(email);
    if (!e || wait > 0) return;
    setBusy(true);
    const { error } = await supabase.auth.resend({ type: "signup", email: e, options: { emailRedirectTo: redirectTo() } });
    setBusy(false);
    const at = Date.now() + 60_000;
    setResendAt(at); setNow(Date.now());
    if (error) return notify("err", authError(error.message, (error as { code?: string }).code));
    notify("ok", tr(`أعدنا إرسال رسالة التفعيل إلى ${e}. افتح البريد (وانظر في «الرسائل غير المرغوب فيها» أيضاً).`, `We sent the confirmation email again to ${e}. Check your inbox (and spam).`));
  }
  async function go() {
    // A staff name (no «@») signs in to the account the shop owner made for it.
    const e = mode === "in" ? signInEmail(email) : email.trim().toLowerCase();
    if (mode === "up" && !e.includes("@")) return notify("err", tr("الحساب الجديد يحتاج بريداً إلكترونياً. الموظف ينشئ حسابه صاحب المحل.", "A new account needs an e-mail. Staff accounts are made by the shop owner."));
    if (!e || password.length < 6) return notify("err", tr("اكتب البريد وكلمة مرور من 6 أحرف على الأقل.", "Enter your email and a password of at least 6 characters."));
    setBusy(true);
    const { data, error } = mode === "in"
      ? await supabase.auth.signInWithPassword({ email: e, password }).then((r) => {
        try { if (!r.error && remember) localStorage.setItem("sama-last-email", accountName(e)); else if (!remember) localStorage.removeItem("sama-last-email"); } catch { /* storage blocked */ }
        return r;
      })
      : await supabase.auth.signUp({ email: e, password, options: { emailRedirectTo: redirectTo() } });
    setBusy(false);
    if (error) {
      const code = (error as { code?: string }).code;
      if (code === "email_not_confirmed" || /email not confirmed/i.test(error.message)) {
        setUnconfirmed(e);
        return notify("err", tr("لم يُفعَّل هذا الحساب بعد. افتح رسالة التفعيل في بريدك، أو اضغط «أعد إرسال رسالة التفعيل».", "This account isn't confirmed yet. Open the confirmation email, or tap “Resend confirmation email”."));
      }
      return notify("err", authError(error.message, code));
    }
    if (mode === "up" && !data.session) {
      setUnconfirmed(e);
      setResendAt(Date.now() + 60_000); setNow(Date.now());
      return notify("ok", tr("أرسلنا لك رسالة تفعيل على البريد. افتحها ثم سجّل الدخول. لم تصل؟ انظر في «الرسائل غير المرغوب فيها».", "We sent you a confirmation email. Open it, then sign in. Not there? Check spam."));
    }
    onIn();
  }
  async function googleIn() {
    setBusy(true);
    if (isNative()) {
      const r = await nativeGoogleSignIn(supabase);
      setBusy(false);
      if (r.ok) return onIn();
      if (r.cancelled) return;
      return notify("err", /provider is not enabled|unsupported provider/i.test(r.message)
        ? tr("الدخول بحساب جوجل غير مفعّل بعد. ادخل بالبريد وكلمة المرور.", "Google sign-in is not enabled yet. Use e-mail and password.")
        : tr("تعذر الدخول بحساب جوجل. أعد المحاولة، أو ادخل بالبريد وكلمة المرور.", "Google sign-in failed. Try again, or use e-mail and password."));
    }
    const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: redirectTo(), queryParams: { prompt: "select_account" } } });
    if (error) {
      setBusy(false);
      notify("err", /provider is not enabled|unsupported provider/i.test(error.message)
        ? tr("الدخول بحساب جوجل غير مفعّل بعد. ادخل بالبريد وكلمة المرور.", "Google sign-in is not enabled yet. Use e-mail and password.")
        : authError(error.message, (error as { code?: string }).code));
    }
    // On success the browser goes to Google and comes back signed in.
  }
  async function forgot() {
    const e = email.trim().toLowerCase();
    if (e && !e.includes("@")) return notify("err", tr("حساب الموظف يغيّر كلمة مروره صاحب المحل من «الموظفون».", "The shop owner sets a new password for a staff account, under Staff."));
    if (!e) return notify("err", tr("اكتب بريدك أولاً.", "Enter your email first."));
    const { error } = await supabase.auth.resetPasswordForEmail(e, { redirectTo: redirectTo() });
    if (error) notify("err", authError(error.message, (error as { code?: string }).code)); else notify("ok", tr("إن كان البريد مسجلاً ستصلك رسالة لتغيير كلمة المرور.", "If this email is registered you'll receive a reset link."));
  }
  return (
    <AuthFrame lang={lang} setLang={setLang}>
      <form className="p-card space-y-4 p-6 lg:p-8" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div>
          <h2 className="text-[24px] font-bold">{mode === "in" ? tr("مرحباً بعودتك", "Welcome back") : tr("أنشئ حسابك", "Create your account")}</h2>
          <p className="mt-1 text-[14px] text-[var(--p-muted)]">{mode === "in" ? tr("سجّل الدخول لمتابعة أعمالك.", "Sign in to continue.") : tr("ابدأ تجربتك المجانية الكاملة الآن.", "Start your full free trial now.")}</p>
        </div>
        {kicked && (
          <p role="alert" className="rounded-xl bg-[var(--p-gold-soft,#FFF4E5)] p-3 text-[13.5px] leading-6">
            {tr(`سُجّل الدخول بحسابك على جهاز آخر${kicked.other ? ` («${kicked.other}»)` : ""}، فخرج هذا الجهاز. الحساب يعمل على جهاز واحد فقط.`,
              `Your account was opened on another device${kicked.other ? ` ("${kicked.other}")` : ""}, so this one signed out. An account works on one device at a time.`)}
            {kicked.unsent > 0 && <span className="mt-1 block font-bold">{tr(`على هذا الجهاز ${kicked.unsent} عملية لم تُرسل بعد: سجّل الدخول هنا لإرسالها.`, `${kicked.unsent} operation(s) on this device are not sent yet: sign in here to send them.`)}</span>}
          </p>
        )}
        <>
            <button type="button" onClick={() => void googleIn()} disabled={busy}
              className="flex w-full items-center justify-center gap-3 rounded-2xl border border-[#747775] px-4 !min-h-14 text-[16px] font-bold text-[#1f1f1f] shadow-sm transition hover:shadow-md disabled:opacity-60" style={{ background: "#FFFFFF" }}>
              {/* Inline white: dark mode remaps bg-white to navy, which hid the dark label (black on navy). */}
              <svg width="22" height="22" viewBox="0 0 48 48" aria-hidden><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
              {busy ? "…" : tr("الدخول بحساب جوجل", "Continue with Google")}
            </button>
            <p className="text-center text-[12.5px] leading-5 text-[var(--p-muted)]">{tr("نقرة واحدة، دون كلمة مرور. أول دخول ينشئ حسابك ويبدأ تجربتك المجانية.", "One tap, no password. The first time creates your account and starts your free trial.")}</p>
            {!withEmail && (
              <button type="button" onClick={() => setWithEmail(true)} className="w-full text-center text-[13.5px] font-semibold text-[var(--p-royal)]">{tr("دخول الموظف، أو بالبريد وكلمة المرور", "Staff sign-in, or e-mail and password")}</button>
            )}
        </>
        {withEmail && (<>
        <div className="flex items-center gap-3 text-[12px] text-[var(--p-muted)]"><span className="h-px flex-1 bg-[var(--p-line)]" />{tr("أو بالبريد", "or with e-mail")}<span className="h-px flex-1 bg-[var(--p-line)]" /></div>
        <div className="p-seg w-full" role="group">
          <button type="button" className="flex-1" aria-pressed={mode === "in"} onClick={() => setMode("in")}>{tr("تسجيل الدخول", "Sign in")}</button>
          <button type="button" className="flex-1" aria-pressed={mode === "up"} onClick={() => setMode("up")}>{tr("حساب جديد", "New account")}</button>
        </div>
        <label className="block">
          <span className="mb-1 block text-[13px] font-semibold text-[var(--p-muted)]">{mode === "in" ? tr("البريد أو اسم دخول الموظف", "Email or staff name") : tr("البريد الإلكتروني", "Email")}</span>
          <input className="field !min-h-12" type={mode === "in" ? "text" : "email"} inputMode="email" autoCapitalize="none" autoCorrect="off" spellCheck={false} name="email" id="login-email" autoComplete="username email" value={email} onChange={(e) => { setEmail(e.target.value); setUnconfirmed(""); }} placeholder={mode === "in" ? "ahmad" : "name@example.com"} dir="ltr" />
        </label>
        <label className="block">
          <span className="mb-1 block text-[13px] font-semibold text-[var(--p-muted)]">{tr("كلمة المرور", "Password")}</span>
          <input className="field !min-h-12" type="password" name="password" id="login-password" autoComplete={mode === "in" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" dir="ltr" />
          {mode === "in" && (
            <label className="mt-2 flex items-center gap-2 text-[13px] text-[var(--p-muted)]">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              {tr("تذكّر بريدي على هذا الجهاز (وكلمة المرور تحفظها «جوجل» إن أردت)", "Remember my e-mail on this device (Google can save the password)")}
            </label>
          )}
        </label>
        <button type="submit" disabled={busy} className="btn btn-primary w-full !min-h-12 text-base">{busy ? "…" : mode === "in" ? tr("دخول", "Sign in") : tr("إنشاء حساب", "Create account")}</button>
        {unconfirmed && (
          <div className="rounded-2xl bg-[var(--p-surface,#F3F5FA)] p-3 text-center">
            <p className="text-[13px] text-[var(--p-muted)]">{tr("لم تصلك رسالة التفعيل على", "Didn't get the confirmation email at")}<span className="mx-1.5 break-all font-semibold" dir="ltr">{unconfirmed}</span></p>
            <button type="button" onClick={() => void resend()} disabled={busy || wait > 0} className="btn btn-soft mt-2 w-full">
              {wait > 0 ? <>{tr("أعد الإرسال بعد", "Resend in")}<span className="num mx-1.5" dir="ltr">{wait}</span>{tr("ثانية", "s")}</> : tr("أعد إرسال رسالة التفعيل", "Resend confirmation email")}
            </button>
          </div>
        )}
        {mode === "in" && <button type="button" onClick={() => void forgot()} className="w-full text-center text-[14px] font-semibold text-[var(--p-royal)]">{tr("نسيت كلمة المرور؟", "Forgot password?")}</button>}
        </>)}
      </form>
      <InstallApp className="mt-4" />
      <SocialLinks className="mt-4" />
    </AuthFrame>
  );
}

function Picker({ title, hint, items, icon, onPick, onSignOut, back }: {
  title: string; hint: string; items: Array<{ id: string; title: string; sub: string }>; icon: Icon3DName;
  onPick: (id: string) => void; onSignOut: () => void; back?: () => void;
}) {
  const tr = useTr();
  return (
    <div className="space-y-3">
      <h2 className="text-2xl font-bold">{title}</h2>
      <p className="text-[14px] leading-6 text-[var(--p-muted)]">{hint}</p>
      <div className="space-y-2">
        {items.map((it) => (
          <button key={it.id} type="button" onClick={() => onPick(it.id)} className="p-card flex w-full items-center gap-4 p-4 text-start transition hover:border-[var(--p-royal)]">
            <Icon3D name={icon} tile="blue" size={44} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[16px] font-bold">{it.title}</span>
              {it.sub && <span className="num text-[13px] text-[var(--p-muted)]">{it.sub}</span>}
            </span>
          </button>
        ))}
      </div>
      {back && <button type="button" onClick={back} className="w-full py-2 text-sm font-semibold text-[var(--p-royal)]">{tr("اختيار شركة أخرى", "Choose another company")}</button>}
      <button type="button" onClick={onSignOut} className="w-full py-2 text-sm text-[var(--p-muted)]">{tr("تسجيل الخروج", "Sign out")}</button>
    </div>
  );
}

function NewPassword({ notify, onDone }: { notify: Notify; onDone: () => void }) {
  const tr = useTr();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    if (password.length < 6) return notify("err", tr("كلمة المرور 6 أحرف على الأقل.", "Password must be at least 6 characters."));
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (error) return notify("err", error.message);
    notify("ok", tr("تم تغيير كلمة المرور ✓", "Password changed ✓"));
    onDone();
  }
  return (
    <div className="p-card space-y-4 p-6">
      <h2 className="text-2xl font-bold">{tr("كلمة مرور جديدة", "New password")}</h2>
      <input className="field !min-h-12" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" />
      <button onClick={() => void save()} disabled={busy} className="btn btn-primary w-full !min-h-12 text-base">{tr("حفظ", "Save")}</button>
    </div>
  );
}

/** Shown instead of the app in a dollar shop: one question (the rate), then the shop is in lira. */
function LiraSwitch({ ctx, pending, online, notify, onDone, onSignOut }: {
  ctx: ShopContext; pending: number; online: boolean; notify: Notify; onDone: () => void; onSignOut: () => void;
}) {
  const tr = useTr();
  const [rate, setRate] = useState("");
  const [busy, setBusy] = useState(false);
  let valid = false;
  try { valid = !!rate.trim() && !!normalizeRate(rate); } catch { valid = false; }
  const old = looksLikeOldLira("SYP", rate);
  async function go() {
    setBusy(true);
    try {
      await switchToLira(supabase, ctx.orgId, rate);
      notify("ok", tr("صار المحل بالليرة السورية.", "The shop now works in Syrian pounds."));
      onDone();
    } catch (e) { notify("err", localizeErrorText(e instanceof Error ? e.message : String(e))); }
    setBusy(false);
  }
  return (
    <div className="p-card space-y-4 p-6">
      <h2 className="text-2xl font-bold">{tr("المحل يعمل الآن بالليرة السورية", "The shop now works in Syrian pounds")}</h2>
      <p className="text-sm leading-6 text-[var(--p-muted)]">
        {tr(`«${ctx.orgName}» مفتوح بعملة ${ctx.currency}. تتحوّل الأسعار والصندوق والبضاعة والديون إلى الليرة بسعر الصرف الذي تكتبه، وتبقى فواتيرك القديمة كما هي.`,
          `“${ctx.orgName}” was opened in ${ctx.currency}. Prices, cash, goods and debts move to pounds at the rate you enter; your old invoices stay as they are.`)}
      </p>
      {ctx.role !== "owner" ? (
        <p className="rounded-xl bg-[var(--warn-soft,#FFF4DC)] px-3 py-2 text-sm leading-6 text-[#6b4a00]">{tr("اطلب من صاحب المحل أن يفتح التطبيق مرة ويكتب سعر الصرف.", "Ask the shop owner to open the app once and enter the rate.")}</p>
      ) : pending > 0 ? (
        <p className="rounded-xl bg-[var(--warn-soft,#FFF4DC)] px-3 py-2 text-sm leading-6 text-[#6b4a00]">{tr(`على هذا الجهاز ${pending} عملية لم تُسجَّل بعد. أرسلها أو احذفها من الشريط أعلاه، ثم حوّل المحل.`, `${pending} operations on this device are not recorded yet. Send or delete them from the bar above, then move the shop.`)}</p>
      ) : (
        <>
          <label className="block">
            <span className="mb-1 block text-sm text-[var(--p-muted)]">{tr("كم ليرة جديدة يساوي الدولار اليوم؟", "How many new pounds is one dollar today?")}</span>
            <input className="field num" dir="ltr" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="153" aria-label={tr("سعر الصرف", "Exchange rate")} />
          </label>
          {old && <OldLiraNote />}
          <p className="text-[13px] leading-6 text-[var(--p-muted)]">{tr("إن كان موظفوك يبيعون على هواتف أخرى، فليفتحوا التطبيق مع الإنترنت أولاً حتى تُرسل عملياتهم. بعد التحويل لا تُقبل عملية بالدولار.", "If your staff sell on other phones, have them open the app online first so their operations are sent. After the move no dollar operation is accepted.")}</p>
          {!online && <p className="text-sm text-[var(--pome)]">{tr("يلزم اتصال بالإنترنت لهذه الخطوة.", "This step needs an internet connection.")}</p>}
          <button type="button" onClick={() => void go()} disabled={busy || !valid || old || !online} className="btn btn-primary w-full !min-h-12 text-base">{busy ? "…" : tr("حوّل المحل إلى الليرة", "Move the shop to pounds")}</button>
        </>
      )}
      {(ctx.orgs?.length ?? 0) > 1 && <button type="button" onClick={() => { writeStore(ORG_KEY, ""); onDone(); }} className="w-full py-2 text-sm text-[var(--p-muted)]">{tr("محل آخر", "Another shop")}</button>}
      <button type="button" onClick={onSignOut} className="w-full py-2 text-sm text-[var(--p-muted)]">{tr("تسجيل الخروج", "Sign out")}</button>
    </div>
  );
}

function Setup({ notify, onDone }: { notify: Notify; onDone: () => void }) {
  const tr = useTr();
  const [mode, setMode] = useState<"choose" | "owner" | "staff">("choose");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  useEffect(() => { void supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? "")); }, []);
  async function go() {
    if (!name.trim()) return notify("err", tr("اكتب اسم المحل.", "Enter the shop name."));
    setBusy(true);
    try {
      await createShop(supabase, name);
      notify("ok", tr("جاهز. ابدأ بأول عملية بيع.", "Ready. Start with your first sale."));
      onDone();
    }
    catch (e) { notify("err", e instanceof Error ? e.message : tr("تعذر الإنشاء", "Could not create the shop")); onDone(); }
    setBusy(false);
  }
  if (mode === "choose") return (
    <div className="space-y-3">
      <h2 className="text-2xl font-bold">{tr("أهلاً بك", "Welcome")}</h2>
      <button onClick={() => setMode("owner")} className="p-card flex w-full items-center gap-4 p-4 text-start">
        <Icon3D name="home" tile="blue" size={52} />
        <span><span className="block text-lg font-bold">{tr("أنا صاحب المحل", "I own the business")}</span>
          <span className="text-sm text-[var(--p-muted)]">{tr("أنشئ محلك الآن، ومعه تجربة مجانية كاملة.", "Create your shop now with a full free trial.")}</span></span>
      </button>
      <button onClick={() => setMode("staff")} className="p-card flex w-full items-center gap-4 p-4 text-start">
        <Icon3D name="employees" tile="purple" size={52} />
        <span><span className="block text-lg font-bold">{tr("أنا موظف في محل", "I'm a staff member")}</span>
          <span className="text-sm text-[var(--p-muted)]">{tr("صاحب المحل ينشئ لك حساباً أو يضيفك ببريدك.", "The owner makes your account or adds your email.")}</span></span>
      </button>
      <button onClick={() => void signOutClean()} className="w-full py-3 text-sm text-[var(--p-muted)]">{tr("تسجيل الخروج", "Sign out")}</button>
    </div>
  );
  if (mode === "staff") return (
    <div className="space-y-4">
      <h2 className="text-2xl font-bold">{tr("أعطِ بريدك لصاحب المحل", "Give your email to the owner")}</h2>
      <div className="p-card p-4 text-center">
        <div className="num text-lg font-bold" dir="ltr">{email}</div>
        <p className="mt-2 text-sm leading-6 text-[var(--p-muted)]">{tr("يكتبه من القائمة، ثم «الموظفون». بعدها اضغط «تحديث» هنا.", "They add it under Menu → Staff. Then tap Refresh here.")}</p>
      </div>
      <button onClick={onDone} className="btn btn-primary w-full !min-h-12">{tr("تحديث", "Refresh")}</button>
      <button onClick={() => setMode("choose")} className="w-full py-2 text-sm text-[var(--p-muted)]">{tr("رجوع", "Back")}</button>
    </div>
  );
  return (
    <div className="p-card space-y-4 p-6">
      <h2 className="text-2xl font-bold">{tr("ما اسم محلك؟", "What is your shop called?")}</h2>
      <div>
        <div className="mb-1 text-sm text-[var(--p-muted)]">{tr("اسم المحل", "Shop name")}</div>
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={tr("مثلاً: بقالة الأمل", "e.g. Hope Grocery")} />
      </div>
      <p className="text-sm leading-6 text-[var(--p-muted)]">{tr("المحل بالليرة السورية الجديدة، وتظهر قيمة كل مبلغ بالدولار تحته بعد أن تكتب سعر الصرف.", "The shop works in new Syrian pounds; the dollar value of each amount shows under it once you enter the rate.")}</p>
      <button onClick={() => void go()} disabled={busy} className="btn btn-primary w-full !min-h-12 text-base">{busy ? "…" : tr("ابدأ", "Start")}</button>
      <button onClick={() => setMode("choose")} className="w-full py-2 text-sm text-[var(--p-muted)]">{tr("رجوع", "Back")}</button>
    </div>
  );
}

/** Alerts first (low stock, subscription), then every past operation of the shop. */
function NotesAndHistory({ ctx, notes, onPick }: { ctx: ShopContext; notes: Note[]; onPick: () => void }) {
  const tr = useTr();
  const [tab, setTab] = useState<"history" | "alerts">(notes.some((n) => n.id.startsWith("support-")) ? "alerts" : "history"); // an answer from support is seen at once
  return (
    <div>
      <div className="seg mb-3">
        <button aria-pressed={tab === "history"} onClick={() => setTab("history")}>{tr("سجل العمليات", "History")}</button>
        <button aria-pressed={tab === "alerts"} onClick={() => setTab("alerts")}>{tr(`التنبيهات${notes.length ? ` (${notes.length})` : ""}`, `Alerts${notes.length ? ` (${notes.length})` : ""}`)}</button>
      </div>
      {tab === "alerts" ? <NotificationsList notes={notes} onPick={onPick} /> : <ActivityFeed ctx={ctx} />}
    </div>
  );
}
