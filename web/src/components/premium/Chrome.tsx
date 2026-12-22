"use client";
// Premium chrome: navy sidebar (desktop), top bar, notifications, profile menu,
// bottom navigation with the prominent "add" button (phones), and the add / more sheets.
import { useBackLayer } from "@/lib/use-back-layer";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bell, ChevronsLeft, ChevronsRight, Home, Moon, ScanLine, Search, Sun, X } from "lucide-react";
import { Icon3D, SamaLogo, type Icon3DName, type Icon3DTone } from "./Icon3D";
import { useLang, useTr } from "./i18n";
import type { NavEntry } from "./nav";

export type Note = { id: string; tone: "red" | "gold" | "blue" | "green"; title: string; body?: string; action?: () => void };

function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, close]);
  return ref;
}

/* ---------------- Sidebar ---------------- */
export function Sidebar({ entries, activeId, onSelect, collapsed, onToggle, planTitle, planLine, onPlan }: {
  entries: NavEntry[]; activeId: string; onSelect: (e: NavEntry) => void;
  collapsed: boolean; onToggle: () => void; planTitle: string; planLine: string; onPlan: () => void;
}) {
  const tr = useTr();
  const lang = useLang();
  const group = (g: NavEntry["group"]) => entries.filter((e) => e.group === g);
  const item = (e: NavEntry) => (
    <button key={e.id} type="button" onClick={() => onSelect(e)} aria-current={activeId === e.id ? "page" : undefined}
      className="p-side-item" title={collapsed ? tr(e.ar, e.en) : undefined}>
      <Icon3D name={e.icon} size={28} />
      <span className="p-side-label">{tr(e.ar, e.en)}</span>
    </button>
  );
  const CollapseIcon = (lang === "ar") === collapsed ? ChevronsLeft : ChevronsRight;
  return (
    <aside className={`p-sidebar ${collapsed ? "is-collapsed" : ""}`} aria-label={tr("القائمة الجانبية", "Sidebar")}>
      <div className="p-brand">{collapsed ? <SamaLogo size={40} /> : <SamaLogo size={42} withText textTone="light" />}</div>
      <nav className="p-side-nav" aria-label={tr("التنقل الرئيسي", "Main navigation")}>
        {group("main").map(item)}
        {group("accounts").length > 0 && <div className="p-side-section">{tr("المحاسبة", "Accounting")}</div>}
        {group("accounts").map(item)}
        {group("manage").length > 0 && <div className="p-side-section">{tr("الإدارة", "Management")}</div>}
        {group("manage").map(item)}
        <div className="p-side-section">{tr("النظام", "System")}</div>
        {group("system").map(item)}
      </nav>
      <button type="button" className="p-plan" onClick={onPlan} title={planLine}>
        {collapsed ? <span className="grid place-items-center"><Icon3D name="crown" size={28} /></span> : (
          <span className="flex items-center gap-3">
            <Icon3D name="crown" size={34} />
            <span className="min-w-0">
              <span className="block truncate text-[14px] font-bold">{planTitle}</span>
              <span className="block truncate text-[12px] text-white/65">{planLine}</span>
            </span>
          </span>
        )}
      </button>
      <button type="button" className="p-collapse" onClick={onToggle} aria-label={collapsed ? tr("توسيع القائمة", "Expand menu") : tr("طي القائمة", "Collapse menu")}>
        <CollapseIcon className="h-4 w-4" />
        <span className="p-hide-collapsed">{tr("طي القائمة", "Collapse")}</span>
      </button>
    </aside>
  );
}

/* ---------------- Notifications ---------------- */
const TONE_ICON: Record<Note["tone"], { icon: Icon3DName; tile: Icon3DTone }> = {
  red: { icon: "bell", tile: "red" },
  gold: { icon: "crown", tile: "gold" },
  blue: { icon: "inventory", tile: "blue" },
  green: { icon: "revenue", tile: "green" },
};

export function NotificationsList({ notes, onPick }: { notes: Note[]; onPick: () => void }) {
  const tr = useTr();
  if (!notes.length) return (
    <div className="grid place-items-center gap-2 px-4 py-8 text-center">
      <Icon3D name="bell" size={48} />
      <p className="text-sm font-semibold">{tr("لا إشعارات جديدة", "You're all caught up")}</p>
      <p className="text-xs text-[var(--p-muted)]">{tr("سننبهك عند نفاد صنف أو قرب انتهاء الاشتراك.", "We'll alert you about low stock and your subscription.")}</p>
    </div>
  );
  return (
    <ul className="space-y-1">
      {notes.map((n) => (
        <li key={n.id}>
          <button type="button" className="p-menu-item !items-start" onClick={() => { n.action?.(); onPick(); }} disabled={!n.action}>
            <Icon3D name={TONE_ICON[n.tone].icon} tile={TONE_ICON[n.tone].tile} size={36} />
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-bold leading-6">{n.title}</span>
              {n.body && <span className="block text-[12.5px] font-medium leading-5 text-[var(--p-muted)]">{n.body}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/* ---------------- Top bar ---------------- */
export function Topbar({ title, subtitle, onSearch, notes, userName, orgName, email, currency, onCurrency, lang, onLang, dark, onTheme, profileMenu }: {
  title: string; subtitle: string; onSearch: () => void; notes: Note[];
  userName: string; orgName: string; email: string; currency: string; onCurrency?: () => void;
  lang: "ar" | "en"; onLang: () => void; dark: boolean; onTheme: () => void;
  profileMenu: (close: () => void) => ReactNode;
}) {
  const tr = useTr();
  const [bellOpen, setBellOpen] = useState(false);
  const [profOpen, setProfOpen] = useState(false);
  const bellRef = useOutside(bellOpen, () => setBellOpen(false));
  const profRef = useOutside(profOpen, () => setProfOpen(false));
  const initial = (userName.trim()[0] ?? "S").toUpperCase();
  return (
    <header className="p-topbar">
      {/* Phone: a large logo and the theme button; the menu is «المزيد» in the bottom bar. */}
      <div className="flex flex-1 items-center justify-between gap-3 lg:hidden">
        <SamaLogo size={46} withText oneLine textTone={dark ? "light" : "dark"} />
        <div className="flex items-center gap-2">
          <button type="button" className="p-icon-btn !h-11 !w-11" onClick={onTheme} aria-label={dark ? tr("الوضع الفاتح", "Light mode") : tr("الوضع الليلي", "Dark mode")}>
            {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Desktop */}
      <div className="hidden min-w-0 flex-1 items-center gap-4 lg:flex">
        <div className="min-w-0 shrink-0">
          <h1 className="truncate text-[20px] font-bold leading-7">{title}</h1>
          <p className="truncate text-[12.5px] text-[var(--p-muted)]">{subtitle}</p>
        </div>
        <button type="button" className="p-search mx-auto" onClick={onSearch} aria-label={tr("بحث شامل", "Search everything")}>
          <Search className="h-[18px] w-[18px]" />
          <span className="truncate">{tr("ابحث في الأقسام والأصناف والعملاء والفواتير…", "Search sections, items, customers, invoices…")}</span>
          <kbd dir="ltr">Ctrl K</kbd>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {onCurrency ? (
            <button type="button" className="p-pill" onClick={onCurrency} title={tr("عملة المحل", "Shop currency")}><span className="num">{currency}</span></button>
          ) : <span className="p-pill" title={tr("عملة المحل", "Shop currency")}><span className="num">{currency}</span></span>}
          <button type="button" className="p-pill" onClick={onLang} aria-label={tr("تغيير اللغة", "Change language")}>
            <Icon3D name="language" size={22} />{lang === "ar" ? "English" : "العربية"}
          </button>
          <button type="button" className="p-icon-btn" onClick={onTheme} aria-label={dark ? tr("الوضع الفاتح", "Light mode") : tr("الوضع الليلي", "Dark mode")}>
            {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
          <div className="relative" ref={bellRef}>
            <button type="button" className="p-icon-btn" onClick={() => setBellOpen((v) => !v)} aria-expanded={bellOpen} aria-label={tr("الإشعارات", "Notifications")}>
              <Bell className="h-5 w-5" />
              {notes.length > 0 && <span className="p-badge">{notes.length}</span>}
            </button>
            {bellOpen && (
              <div className="p-pop" role="dialog" aria-label={tr("الإشعارات", "Notifications")}>
                <div className="px-3 pb-2 pt-1 text-[13px] font-bold text-[var(--p-muted)]">{tr("الإشعارات", "Notifications")}</div>
                <NotificationsList notes={notes} onPick={() => setBellOpen(false)} />
              </div>
            )}
          </div>
          <div className="relative" ref={profRef}>
            <button type="button" className="p-profile" onClick={() => setProfOpen((v) => !v)} aria-expanded={profOpen} aria-haspopup="menu">
              <span className="hidden min-w-0 text-end xl:block">
                <span className="block text-[12px] text-[var(--p-muted)]">{tr("أهلاً وسهلاً", "Welcome")}</span>
                <span className="block max-w-[160px] truncate text-[14px] font-bold">{orgName || userName}</span>
              </span>
              <span className="p-avatar h-11 w-11 text-[17px]">{initial}</span>
            </button>
            {profOpen && (
              <div className="p-pop" role="menu">
                <div className="flex items-center gap-3 px-3 pb-3 pt-2">
                  <span className="p-avatar h-11 w-11 text-[17px]">{initial}</span>
                  <span className="min-w-0">
                    <span className="block truncate font-bold">{orgName}</span>
                    <span className="block truncate text-xs text-[var(--p-muted)]" dir="ltr">{email}</span>
                  </span>
                </div>
                <div className="border-t border-[var(--p-line)] pt-1">{profileMenu(() => setProfOpen(false))}</div>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}

/* ---------------- Bottom navigation (phones) ---------------- */
export function BottomNav({ active, onHome, onSearch, onAdd, onNotes, onMore, noteCount }: {
  active: "home" | "more" | "other"; onHome: () => void; onSearch: () => void; onAdd: () => void; onNotes: () => void; onMore: () => void; noteCount: number;
}) {
  const tr = useTr();
  return (
    <nav className="p-bottomnav" aria-label={tr("التنقل", "Navigation")}>
      <div className="p-bn-grid">
        <button type="button" className="p-bn-item" onClick={onHome} aria-current={active === "home" ? "page" : undefined}><Home className="h-[22px] w-[22px]" />{tr("الرئيسية", "Home")}</button>
        <button type="button" className="p-bn-item" onClick={onSearch}><Search className="h-[22px] w-[22px]" />{tr("البحث", "Search")}</button>
        <div className="flex flex-col items-center">
          <button type="button" className="p-fab" onClick={onAdd} aria-label={tr("بيع بالكاميرا", "Scan & sell")}><ScanLine className="h-8 w-8" strokeWidth={2.4} /></button>
          <button type="button" className="p-fab-label" onClick={onAdd} tabIndex={-1} aria-hidden="true">{tr("بيع بالكاميرا", "Scan & sell")}</button>
        </div>
        <button type="button" className="p-bn-item" onClick={onNotes}>
          <span className="relative"><Bell className="h-[22px] w-[22px]" />{noteCount > 0 && <span className="p-badge !-top-2 !h-[18px] !min-w-[18px] !text-[10px]">{noteCount}</span>}</span>
          {tr("الإشعارات", "Alerts")}
        </button>
        <button type="button" className="p-bn-item" onClick={onMore} aria-current={active === "more" ? "page" : undefined}>
          <span className="flex h-[22px] items-center gap-[3px]"><i className="h-[5px] w-[5px] rounded-full bg-current" /><i className="h-[5px] w-[5px] rounded-full bg-current" /><i className="h-[5px] w-[5px] rounded-full bg-current" /></span>
          {tr("المزيد", "More")}
        </button>
      </div>
    </nav>
  );
}

/* ---------------- Sheets ---------------- */
export function PSheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const tr = useTr();
  useBackLayer(true, onClose); // the phone's Back button closes the sheet
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end lg:items-center lg:justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" className="p-sheet-backdrop absolute inset-0" aria-label={tr("إغلاق", "Close")} onClick={onClose} />
      <div className={`p-sheet relative w-full px-4 pb-[max(env(safe-area-inset-bottom),18px)] pt-3 ${wide ? "lg:max-w-2xl" : "lg:max-w-lg"}`}>
        <div className="mb-2 flex justify-center lg:hidden"><span className="h-1 w-10 rounded-full bg-[var(--p-line)]" /></div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold">{title}</h2>
          <button type="button" onClick={onClose} className="p-icon-btn !h-9 !w-9 !rounded-xl" aria-label={tr("إغلاق", "Close")}><X className="h-5 w-5" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export type QuickAction = { id: string; ar: string; en: string; hintAr: string; hintEn: string; icon: Icon3DName; tile: Icon3DTone; run: () => void };

export function AddSheet({ actions, onClose }: { actions: QuickAction[]; onClose: () => void }) {
  const tr = useTr();
  return (
    <PSheet title={tr("إضافة عملية", "Add a transaction")} onClose={onClose}>
      <div className="grid grid-cols-2 gap-3 pb-2">
        {actions.map((a) => (
          <button key={a.id} type="button" className="p-tile !items-start !justify-start !gap-2 !p-4 text-start" onClick={() => { onClose(); a.run(); }}>
            <Icon3D name={a.icon} tile={a.tile} size={46} />
            <span className="text-[15px] font-bold">{tr(a.ar, a.en)}</span>
            <span className="text-[12px] font-medium text-[var(--p-muted)]">{tr(a.hintAr, a.hintEn)}</span>
          </button>
        ))}
      </div>
    </PSheet>
  );
}

/** Every section as a picture tile, three to a row; what is left over fills its own rows, so there is
 *  never an empty place (one over: the last four stand two by two). */
export function SectionGrid({ entries, onPick }: { entries: NavEntry[]; onPick: (e: NavEntry) => void }) {
  const tr = useTr();
  const n = entries.length, wide = n % 3 === 2 ? 2 : n % 3 === 1 && n > 1 ? 4 : 0;
  return (
    <div className="grid grid-cols-6 gap-1.5">
      {entries.map((e, i) => (
        <button key={e.id} type="button" className={`p-tile !min-h-[82px] !text-[13px] ${i >= n - wide ? "col-span-3" : "col-span-2"}`} onClick={() => onPick(e)}>
          <Icon3D name={e.icon} size={38} />
          <span className="leading-tight">{tr(e.ar, e.en)}</span>
        </button>
      ))}
    </div>
  );
}

export function MoreSheet({ entries, onPick, onClose, footer }: { entries: NavEntry[]; onPick: (e: NavEntry) => void; onClose: () => void; footer: ReactNode }) {
  const tr = useTr();
  return (
    <PSheet title={tr("كل الأقسام", "All sections")} onClose={onClose}>
      <SectionGrid entries={entries} onPick={(e) => { onClose(); onPick(e); }} />
      <div className="mt-4 space-y-1">{footer}</div>
    </PSheet>
  );
}

export function MenuButton({ icon, children, onClick, danger }: { icon: ReactNode; children: ReactNode; onClick: () => void; danger?: boolean }) {
  return <button type="button" role="menuitem" className={`p-menu-item ${danger ? "is-danger" : ""}`} onClick={onClick}>{icon}{children}</button>;
}

