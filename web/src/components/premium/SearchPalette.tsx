"use client";
// Global search palette opened from the Premium top bar ("ابحث في الأقسام...").
// Searches sections, products, customers/suppliers and recent invoices. Read-only.
import { useBackLayer } from "@/lib/use-back-layer";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ComponentType } from "react";
import {
  CornerDownLeft,
  FileText,
  Handshake,
  Headset,
  House,
  LoaderCircle,
  Package,
  Search,
  Settings,
  ShoppingCart,
  Truck,
  Users,
  Wallet,
  Warehouse,
  X,
} from "lucide-react";
import { supabase } from "@/lib/supabase";
import { formatMinor } from "@/lib/money";
import { listContacts, listProducts, loadRecent } from "@/lib/shop";
import type { RecentItem, ShopContact, ShopContext, ShopProduct } from "@/lib/shop";
import type { Notify } from "@/components/shop/ShopScreens";
import { tabAllowed } from "@/components/premium/types";
import type { Tab } from "@/components/premium/types";
import { useTr } from "@/components/premium/i18n";
import type { Tr } from "@/components/premium/i18n";

type Props = {
  open: boolean;
  onClose: () => void;
  ctx: ShopContext;
  notify: Notify;
  fullAccess: boolean;
  onNavigate: (tab: Tab) => void;
  onOpenReceipt: (invoiceId: string) => void;
  initialQuery?: string;
};

type IconT = ComponentType<{ size?: number; className?: string; "aria-hidden"?: boolean }>;

const SECTIONS: ReadonlyArray<{ tab: Tab; ar: string; en: string; icon: IconT }> = [
  { tab: "home", ar: "الرئيسية", en: "Dashboard", icon: House },
  { tab: "sell", ar: "المبيعات", en: "Sales", icon: ShoppingCart },
  { tab: "buy", ar: "المشتريات", en: "Purchases", icon: Truck },
  { tab: "stock", ar: "المخزون", en: "Inventory", icon: Warehouse },
  { tab: "expense", ar: "المصروفات", en: "Expenses", icon: Wallet },
  { tab: "debts", ar: "الديون والحقوق", en: "Debts", icon: Handshake },
  { tab: "contacts", ar: "العملاء والموردون", en: "Customers & suppliers", icon: Users },
  { tab: "settings", ar: "الإعدادات", en: "Settings", icon: Settings },
  { tab: "help", ar: "المساعدة والدعم", en: "Help & support", icon: Headset },
  { tab: "invoices", ar: "الفواتير التفصيلية", en: "Detailed invoices", icon: ShoppingCart },
  { tab: "accounting", ar: "القيود ودليل الحسابات", en: "Journal & accounts", icon: Wallet },
  { tab: "cash", ar: "الصناديق والتحويلات", en: "Cash & transfers", icon: Wallet },
  { tab: "reports", ar: "التقارير والتحليلات", en: "Reports & analytics", icon: Settings },
  { tab: "partners", ar: "كشوف الحسابات وأعمار الديون", en: "Statements & aging", icon: Users },
  { tab: "warehouse", ar: "المستودعات والتحويل", en: "Warehouses & transfers", icon: Warehouse },
  { tab: "branches", ar: "الفروع", en: "Branches", icon: House },
  { tab: "ai", ar: "المساعد الذكي والصوت", en: "AI assistant & voice", icon: Headset },
  { tab: "company", ar: "الشركة والعملات والإقفال", en: "Company, currencies & closing", icon: Settings },
];

const MAX_PER_GROUP = 6;

// ---- Normalization -------------------------------------------------------------------------------

const DIACRITICS = /[ؐ-ًؚ-ٰٟۖ-ۭـ]/g; // harakat, Quranic marks, tatweel

/** Lowercase, Western digits, no Arabic diacritics, unified alef/teh marbuta/yeh. */
function normalizeSearch(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(DIACRITICS, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/\s+/g, " ");
}

function digitsOf(s: string): string {
  return normalizeSearch(s).replace(/\D/g, "");
}

// ---- Data ----------------------------------------------------------------------------------------

type Data = { products: ShopProduct[]; contacts: ShopContact[]; invoices: RecentItem[] };
type LoadState = "idle" | "loading" | "done";

type Item = {
  key: string;
  group: "sections" | "products" | "contacts" | "invoices";
  title: string;
  /** Secondary line; rendered LTR when `subNum`. */
  /** Short code shown after the title (invoice number), always LTR. */
  tag?: string;
  sub?: string;
  subNum?: boolean;
  /** Trailing figure (price / total), always LTR. */
  figure?: string;
  icon: IconT;
  run: () => void;
};

function errText(r: PromiseSettledResult<unknown>): string | null {
  if (r.status === "fulfilled") return null;
  const e = r.reason as unknown;
  return e instanceof Error ? e.message : String(e);
}

function money(minor: bigint | string, ctx: ShopContext): string {
  try {
    return `${formatMinor(typeof minor === "bigint" ? minor : BigInt(minor || "0"), ctx.decimals)} ${ctx.currency}`;
  } catch {
    return "";
  }
}

// ---- Component -----------------------------------------------------------------------------------

export function SearchPalette(props: Props): React.JSX.Element | null {
  const { open, ctx, notify, fullAccess } = props;
  const [data, setData] = useState<Data>({ products: [], contacts: [], invoices: [] });
  const [load, setLoad] = useState<LoadState>("idle");
  const loadKey = useRef<string | null>(null);

  // Lazy load the first time the palette opens (and again if the shop/role changes).
  // ctx/notify are read through refs so an unstable parent callback does not restart the load.
  const ctxRef = useRef(ctx);
  const notifyRef = useRef(notify);
  useEffect(() => {
    ctxRef.current = ctx;
    notifyRef.current = notify;
  });
  const key = `${ctx.orgId}|${ctx.currency}|${ctx.decimals}|${fullAccess ? 1 : 0}`;
  useEffect(() => {
    if (!open || loadKey.current === key) return;
    loadKey.current = key;
    let alive = true;
    let finished = false;
    const c = ctxRef.current;
    const run = async () => {
      setLoad("loading");
      const [products, customers, suppliers, invoices] = await Promise.allSettled([
        listProducts(supabase, c),
        listContacts(supabase, c, "customer"),
        // Suppliers are purchase-side data; cashiers cannot use them.
        fullAccess ? listContacts(supabase, c, "supplier") : Promise.resolve([] as ShopContact[]),
        loadRecent(supabase, c, 50),
      ]);
      if (!alive) return;
      finished = true;
      const seen = new Set<string>();
      const contacts: ShopContact[] = [];
      for (const r of [customers, suppliers]) {
        if (r.status !== "fulfilled") continue;
        for (const ct of r.value) {
          if (seen.has(ct.id)) continue;
          seen.add(ct.id);
          contacts.push(ct);
        }
      }
      setData({
        products: products.status === "fulfilled" ? products.value : [],
        contacts,
        invoices: invoices.status === "fulfilled" ? invoices.value : [],
      });
      setLoad("done");
      const firstErr = [products, customers, suppliers, invoices].map(errText).find((m) => m);
      if (firstErr) {
        notifyRef.current("err", firstErr);
        loadKey.current = null; // retry on the next open
      }
    };
    void run();
    return () => {
      alive = false;
      // An interrupted load (closed early, shop switched) is retried on the next open.
      if (!finished && loadKey.current === key) loadKey.current = null;
    };
  }, [open, key, fullAccess]);

  if (!open) return null;
  return <Palette {...props} data={data} loading={load !== "done"} />;
}

function Palette(p: Props & { data: Data; loading: boolean }) {
  useBackLayer(true, p.onClose);
  return <PaletteBody {...p} />;
}

function PaletteBody({
  onClose,
  ctx,
  fullAccess,
  onNavigate,
  onOpenReceipt,
  initialQuery,
  data,
  loading,
}: Props & { data: Data; loading: boolean }): React.JSX.Element {
  const tr = useTr();
  const uid = useId();
  const [query, setQuery] = useState(initialQuery ?? "");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const q = normalizeSearch(query.replace(/^#/, ""));
  const qDigits = q.replace(/\D/g, "");

  const groups = useMemo(
    () => buildGroups({ q, qDigits, tr, ctx, fullAccess, data, onNavigate, onOpenReceipt, onClose }),
    [q, qDigits, tr, ctx, fullAccess, data, onNavigate, onOpenReceipt, onClose],
  );
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const current = Math.min(active, Math.max(0, flat.length - 1));
  const optionId = (i: number) => `${uid}-opt-${i}`;

  // Focus input on mount; lock page scroll while open.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Escape closes even when focus has drifted outside the input.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Keep the highlighted option visible.
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${current}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const onInputKey = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (flat.length) setActive((current + 1) % flat.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (flat.length) setActive((current - 1 + flat.length) % flat.length);
      } else if (e.key === "Home" && e.ctrlKey) {
        e.preventDefault();
        setActive(0);
      } else if (e.key === "End" && e.ctrlKey) {
        e.preventDefault();
        setActive(Math.max(0, flat.length - 1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        flat[current]?.run();
      }
    },
    [flat, current],
  );

  const hasQuery = q.length > 0;
  const empty = hasQuery && flat.length === 0 && !loading;
  let index = -1;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-stretch justify-center sm:items-start sm:px-4 sm:pt-[10vh]"
      role="dialog"
      aria-modal="true"
      aria-label={tr("البحث في البرنامج", "Search")}
    >
      <div className="absolute inset-0 bg-[#0F1B33]/40 backdrop-blur-[2px]" aria-hidden="true" onMouseDown={onClose} />

      <div className="relative flex h-full w-full flex-col overflow-hidden bg-[var(--p-surface,#fff)] text-[var(--p-text,#0F1B33)] shadow-2xl sm:h-auto sm:max-h-[75vh] sm:max-w-2xl sm:rounded-2xl sm:border sm:border-[var(--p-line,#E4EAF3)]">
        {/* Search field */}
        <div className="flex items-center gap-3 border-b border-[var(--p-line,#E4EAF3)] px-4 py-3 sm:px-5">
          <Search size={20} className="shrink-0 text-[var(--p-muted,#6B7A90)]" aria-hidden />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onInputKey}
            placeholder={tr("ابحث في الأقسام والأصناف والعملاء والفواتير...", "Search sections, products, customers, invoices...")}
            className="min-w-0 flex-1 bg-transparent py-1.5 text-base outline-none placeholder:text-[var(--p-muted,#6B7A90)] [&::-webkit-search-cancel-button]:hidden"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${uid}-list`}
            aria-autocomplete="list"
            aria-activedescendant={flat.length ? optionId(current) : undefined}
            aria-label={tr("بحث", "Search")}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="go"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setActive(0);
                inputRef.current?.focus();
              }}
              className="hidden rounded-lg px-2 py-1 text-xs text-[var(--p-muted,#6B7A90)] hover:bg-[var(--p-royal-soft,#E8F1FD)] sm:block"
            >
              {tr("مسح", "Clear")}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={tr("إغلاق", "Close")}
            className="grid size-9 shrink-0 place-items-center rounded-xl text-[var(--p-muted,#6B7A90)] hover:bg-[var(--p-royal-soft,#E8F1FD)] hover:text-[var(--p-royal,#1769E0)]"
          >
            <X size={18} aria-hidden />
          </button>
        </div>

        {/* Results */}
        <div ref={listRef} id={`${uid}-list`} role="listbox" aria-label={tr("النتائج", "Results")} className="flex-1 overflow-y-auto overscroll-contain px-2 py-2 sm:px-3">
          {groups.map((g) => (
            <div key={g.id} role="group" aria-labelledby={`${uid}-g-${g.id}`} className="mb-1">
              <div id={`${uid}-g-${g.id}`} className="px-3 pb-1 pt-2 text-xs font-semibold text-[var(--p-muted,#6B7A90)]">
                {g.label}
              </div>
              {g.items.map((it) => {
                index += 1;
                const i = index;
                const on = i === current;
                const Icon = it.icon;
                return (
                  <div
                    key={it.key}
                    id={optionId(i)}
                    data-index={i}
                    role="option"
                    aria-selected={on}
                    onMouseMove={() => {
                      if (!on) setActive(i);
                    }}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => it.run()}
                    className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 ${
                      on ? "bg-[var(--p-royal-soft,#E8F1FD)] text-[var(--p-royal,#1769E0)]" : ""
                    }`}
                  >
                    <span
                      className={`grid size-9 shrink-0 place-items-center rounded-xl ${
                        on ? "bg-[var(--p-surface,#fff)]" : "bg-[var(--p-royal-soft,#E8F1FD)] text-[var(--p-royal,#1769E0)]"
                      }`}
                    >
                      <Icon size={18} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">
                        {it.title}
                        {it.tag && (
                          <>
                            {" "}
                            <span className="num" dir="ltr">
                              {it.tag}
                            </span>
                          </>
                        )}
                      </span>
                      {it.sub && (
                        <span
                          className={`block truncate text-xs ${on ? "opacity-80" : "text-[var(--p-muted,#6B7A90)]"}`}
                        >
                          {it.subNum ? (
                            <span className="num" dir="ltr">
                              {it.sub}
                            </span>
                          ) : (
                            it.sub
                          )}
                        </span>
                      )}
                    </span>
                    {it.figure && (
                      <span className="num shrink-0 text-sm font-semibold" dir="ltr">
                        {it.figure}
                      </span>
                    )}
                    {on && <CornerDownLeft size={16} className="hidden shrink-0 opacity-70 sm:block rtl:-scale-x-100" aria-hidden />}
                  </div>
                );
              })}
            </div>
          ))}

          {loading && (
            <div className="flex items-center gap-2 px-3 py-3 text-xs text-[var(--p-muted,#6B7A90)]" role="status">
              <LoaderCircle size={14} className="animate-spin" aria-hidden />
              {tr("جارٍ تحميل البيانات...", "Loading data...")}
            </div>
          )}

          {empty && (
            <div className="px-3 py-10 text-center text-sm text-[var(--p-muted,#6B7A90)]" role="status">
              {tr("لا توجد نتائج مطابقة", "No matching results")}
              <span className="mt-1 block text-xs">
                “{query.trim()}”
              </span>
            </div>
          )}
        </div>

        {/* Footer hints */}
        <div className="hidden items-center gap-4 border-t border-[var(--p-line,#E4EAF3)] px-5 py-2.5 text-xs text-[var(--p-muted,#6B7A90)] sm:flex">
          <Hint keys={["↑", "↓"]} label={tr("للتنقل", "to navigate")} />
          <span aria-hidden>·</span>
          <Hint keys={["Enter"]} label={tr("للفتح", "to open")} />
          <span aria-hidden>·</span>
          <Hint keys={["Esc"]} label={tr("للإغلاق", "to close")} />
        </div>
      </div>
    </div>
  );
}

function Hint({ keys, label }: { keys: string[]; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {keys.map((k) => (
        <kbd
          key={k}
          dir="ltr"
          className="rounded-md border border-[var(--p-line,#E4EAF3)] bg-[var(--p-bg,#F5F8FC)] px-1.5 py-0.5 font-sans text-[11px] leading-none text-[var(--p-text,#0F1B33)]"
        >
          {k}
        </kbd>
      ))}
      <span>{label}</span>
    </span>
  );
}

// ---- Matching ------------------------------------------------------------------------------------

type Group = { id: Item["group"]; label: string; items: Item[] };

function buildGroups(a: {
  q: string;
  qDigits: string;
  tr: Tr;
  ctx: ShopContext;
  fullAccess: boolean;
  data: Data;
  onNavigate: (tab: Tab) => void;
  onOpenReceipt: (id: string) => void;
  onClose: () => void;
}): Group[] {
  const { q, qDigits, tr, ctx, fullAccess, data, onNavigate, onOpenReceipt, onClose } = a;
  const go = (tab: Tab) => () => {
    onNavigate(tab);
    onClose();
  };
  const groups: Group[] = [];

  // 1) Sections — always available; empty query shows them as quick links.
  const sections = SECTIONS.filter((s) => tabAllowed(s.tab, fullAccess))
    .filter((s) => !q || normalizeSearch(s.ar).includes(q) || normalizeSearch(s.en).includes(q))
    .map<Item>((s) => ({ key: `s-${s.tab}`, group: "sections", title: tr(s.ar, s.en), icon: s.icon, run: go(s.tab) }));
  if (sections.length) {
    groups.push({
      id: "sections",
      label: q ? tr("الأقسام", "Sections") : tr("انتقال سريع", "Quick links"),
      items: q ? sections.slice(0, MAX_PER_GROUP) : sections,
    });
  }
  if (!q) return groups;

  // 2) Products — name or SKU.
  const products: Item[] = [];
  for (const p of data.products) {
    if (products.length >= MAX_PER_GROUP) break;
    const sku = normalizeSearch(p.sku ?? "");
    if (!(normalizeSearch(p.name).includes(q) || (sku && sku.includes(q)))) continue;
    products.push({
      key: `p-${p.id}`,
      group: "products",
      title: p.name,
      sub: p.sku || undefined,
      subNum: true,
      figure: money(p.price_minor, ctx),
      icon: Package,
      run: go(fullAccess ? "stock" : "sell"),
    });
  }
  if (products.length) groups.push({ id: "products", label: tr("الأصناف", "Products"), items: products });

  // 3) Customers & suppliers — name or phone digits.
  const contacts: Item[] = [];
  for (const c of data.contacts) {
    if (contacts.length >= MAX_PER_GROUP) break;
    const byName = normalizeSearch(c.name).includes(q);
    const byPhone = qDigits.length >= 3 && !!c.phone && digitsOf(c.phone).includes(qDigits);
    if (!byName && !byPhone) continue;
    const kind = c.kind === "supplier" ? tr("مورد", "Supplier") : c.kind === "both" ? tr("عميل ومورد", "Customer & supplier") : tr("عميل", "Customer");
    contacts.push({
      key: `c-${c.id}`,
      group: "contacts",
      title: c.name,
      sub: c.phone ? c.phone : kind,
      subNum: !!c.phone,
      icon: Users,
      run: go(fullAccess ? "contacts" : "debts"),
    });
  }
  if (contacts.length) groups.push({ id: "contacts", label: tr("العملاء والموردون", "Customers & suppliers"), items: contacts });

  // 4) Invoices — number or party.
  const invoices: Item[] = [];
  for (const inv of data.invoices) {
    if (invoices.length >= MAX_PER_GROUP) break;
    const num = normalizeSearch(inv.number ?? "");
    const byNum = !!num && num.includes(q);
    const byParty = !!inv.party && normalizeSearch(inv.party).includes(q);
    if (!byNum && !byParty) continue;
    const kind = inv.kind === "purchase" ? tr("فاتورة مشتريات", "Purchase invoice") : tr("فاتورة مبيعات", "Sales invoice");
    invoices.push({
      key: `i-${inv.id}`,
      group: "invoices",
      title: kind,
      tag: `#${inv.number}`,
      sub: inv.party ?? tr("بدون اسم", "Walk-in"),
      figure: money(inv.total, ctx),
      icon: inv.kind === "purchase" ? Truck : FileText,
      run: () => {
        onOpenReceipt(inv.id);
        onClose();
      },
    });
  }
  if (invoices.length) groups.push({ id: "invoices", label: tr("الفواتير", "Invoices"), items: invoices });

  return groups;
}
