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

export const NAV_ENTRIES: NavEntry[] = [
  { id: "home", ar: "الرئيسية", en: "Dashboard", icon: "home", tab: "home", group: "main" },
  { id: "sell", ar: "المبيعات", en: "Sales", icon: "sales", tab: "sell", group: "main" },
  // One section for stock and buying: the "buy" screen opens inside it (see ShopApp, StockTabs).
  { id: "stock", ar: "المخزون والمشتريات", en: "Inventory & purchases", icon: "inventory", tab: "stock", full: true, group: "main" },
  { id: "contacts", ar: "العملاء والموردون", en: "Customers & suppliers", icon: "customers", tab: "contacts", full: true, group: "main" },
  { id: "debts", ar: "الديون والحقوق", en: "Debts & receivables", icon: "debts", tab: "debts", group: "main" },
  { id: "expense", ar: "المصروفات", en: "Expenses", icon: "expenses", tab: "expense", full: true, group: "main" },
  { id: "invoices", ar: "الفواتير التفصيلية", en: "Detailed invoices", icon: "invoice", tab: "invoices", full: true, group: "accounts" },
  { id: "accounting", ar: "القيود ودليل الحسابات", en: "Journal & accounts", icon: "revenue", tab: "accounting", full: true, group: "accounts" },
  { id: "cash", ar: "الصناديق والتحويلات", en: "Cash & transfers", icon: "cashbox", tab: "cash", full: true, group: "accounts" },
  { id: "reports", ar: "التقارير والتحليلات", en: "Reports & analytics", icon: "reports", tab: "reports", full: true, group: "accounts" },
  { id: "partners", ar: "كشوف الحسابات", en: "Statements & aging", icon: "subscription", tab: "partners", full: true, group: "accounts" },
  { id: "warehouse", ar: "المستودعات والتحويل", en: "Warehouses & transfers", icon: "suppliers", tab: "warehouse", full: true, group: "accounts" },
  { id: "ai", ar: "المساعد الذكي والصوت", en: "AI assistant & voice", icon: "scan", tab: "ai", full: true, group: "accounts" },
  { id: "branches", ar: "الفروع", en: "Branches", icon: "branches", tab: "branches", full: true, group: "manage" },
  { id: "staff", ar: "الموظفون", en: "Employees", icon: "employees", manage: true, group: "manage" },
  { id: "company", ar: "الشركة والعملات والإقفال", en: "Company, currencies & closing", icon: "settings", tab: "company", full: true, group: "manage" },
  { id: "owner", ar: "لوحة مالك المنصة", en: "Platform owner", icon: "crown", tab: "owner", platform: true, group: "manage" },
  { id: "settings", ar: "الإعدادات", en: "Settings", icon: "settings", tab: "settings", group: "system" },
  { id: "help", ar: "المساعدة والدعم", en: "Help & support", icon: "support", tab: "help", group: "system" },
];

export function entriesFor(fullAccess: boolean, canManage: boolean, platformOwner = false): NavEntry[] {
  return NAV_ENTRIES.filter((e) => (!e.full || fullAccess) && (!e.manage || canManage) && (!e.platform || platformOwner));
}
