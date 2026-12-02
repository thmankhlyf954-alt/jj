import type { Icon3DName } from "./Icon3D";
import type { Tab } from "./types";

/** A sidebar / "more" entry. Every entry opens a screen inside the one application. */
export type NavEntry = {
  id: string;
  ar: string;
  en: string;
  icon: Icon3DName;
  tab?: Tab;
  /** Needs owner/admin/accountant. */
  full?: boolean;
  /** Needs owner/admin. */
  manage?: boolean;
  /** Platform owner only. */
  platform?: boolean;
  group: "main" | "accounts" | "manage" | "system";
};

// Sections that do the same work are one entry; their screens open as tabs inside it
// (see SECTION_GROUPS): sales + invoice history, inventory + buying + warehouses/transfers,
// customers + debts + statements, settings + company.
export const NAV_ENTRIES: NavEntry[] = [
  { id: "home", ar: "الرئيسية", en: "Dashboard", icon: "home", tab: "home", group: "main" },
  { id: "sell", ar: "المبيعات والفواتير", en: "Sales & invoices", icon: "sales", tab: "sell", group: "main" },
  // One section for stock and buying: the "buy" screen opens inside it (see ShopApp, StockTabs).
  { id: "stock", ar: "المخزون والمشتريات", en: "Inventory & purchases", icon: "inventory", tab: "stock", full: true, group: "main" },
  { id: "debts", ar: "العملاء والديون", en: "Customers & debts", icon: "debts", tab: "debts", group: "main" },
  { id: "expense", ar: "المصروفات", en: "Expenses", icon: "expenses", tab: "expense", full: true, group: "main" },
  { id: "accounting", ar: "القيود ودليل الحسابات", en: "Journal & accounts", icon: "revenue", tab: "accounting", full: true, group: "accounts" },
  { id: "cash", ar: "الصناديق والتحويلات", en: "Cash & transfers", icon: "cashbox", tab: "cash", full: true, group: "accounts" },
  { id: "reports", ar: "التقارير والتحليلات", en: "Reports & analytics", icon: "reports", tab: "reports", full: true, group: "accounts" },
  { id: "ai", ar: "المساعد الذكي والصوت", en: "AI assistant & voice", icon: "scan", tab: "ai", full: true, group: "accounts" },
  { id: "branches", ar: "الفروع", en: "Branches", icon: "branches", tab: "branches", full: true, group: "manage" },
  { id: "staff", ar: "الموظفون", en: "Employees", icon: "employees", manage: true, group: "manage" },
  { id: "owner", ar: "لوحة مالك المنصة", en: "Platform owner", icon: "crown", tab: "owner", platform: true, group: "manage" },
  { id: "settings", ar: "الإعدادات", en: "Settings", icon: "settings", tab: "settings", group: "system" },
  { id: "help", ar: "المساعدة والدعم", en: "Help & support", icon: "support", tab: "help", group: "system" },
];

export function entriesFor(fullAccess: boolean, canManage: boolean, platformOwner = false): NavEntry[] {
  return NAV_ENTRIES.filter((e) => (!e.full || fullAccess) && (!e.manage || canManage) && (!e.platform || platformOwner));
}

/** Screens shown together as tabs of one section; the first tab is the section's menu entry. */
export const SECTION_GROUPS: Array<{ title: [string, string]; tabs: Array<{ tab: Tab; ar: string; en: string }> }> = [
  { title: ["المبيعات والفواتير", "Sales & invoices"], tabs: [
    { tab: "sell", ar: "بيع", en: "Sell" },
    { tab: "invoices", ar: "سجل الفواتير", en: "Invoice history" },
  ] },
  { title: ["المخزون والمشتريات", "Inventory & purchases"], tabs: [
    { tab: "stock", ar: "الأصناف والكميات", en: "Items" },
    { tab: "buy", ar: "شراء بضاعة", en: "Buy stock" },
    { tab: "warehouse", ar: "المستودعات والتحويل", en: "Warehouses" },
  ] },
  { title: ["العملاء والديون", "Customers & debts"], tabs: [
    { tab: "debts", ar: "الديون والتذكير", en: "Debts" },
    { tab: "contacts", ar: "الأسماء", en: "Contacts" },
    { tab: "partners", ar: "كشوف وأعمار الديون", en: "Statements" },
  ] },
  { title: ["الإعدادات", "Settings"], tabs: [
    { tab: "settings", ar: "التطبيق", en: "App" },
    { tab: "company", ar: "الشركة والعملات والإقفال", en: "Company" },
  ] },
];

export function groupOf(tab: Tab) {
  return SECTION_GROUPS.find((g) => g.tabs.some((t) => t.tab === tab)) ?? null;
}
