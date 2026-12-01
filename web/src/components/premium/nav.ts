import type { Icon3DName } from "./Icon3D";
import type { Tab } from "./types";

/** A sidebar / "more" entry: either an in-app screen or a link into the advanced accountant screens. */
export type NavEntry = {
  id: string;
  ar: string;
  en: string;
  icon: Icon3DName;
  tab?: Tab;
  /** Section id of /pro/?section=… (accountant screens). */
  pro?: string;
  /** Needs owner/admin/accountant. */
  full?: boolean;
  /** Needs owner/admin. */
  manage?: boolean;
  group: "main" | "manage" | "system";
};

export const NAV_ENTRIES: NavEntry[] = [
  { id: "home", ar: "الرئيسية", en: "Dashboard", icon: "home", tab: "home", group: "main" },
  { id: "sell", ar: "المبيعات", en: "Sales", icon: "sales", tab: "sell", group: "main" },
  { id: "buy", ar: "المشتريات", en: "Purchases", icon: "purchases", tab: "buy", full: true, group: "main" },
  { id: "stock", ar: "المخزون", en: "Inventory", icon: "inventory", tab: "stock", full: true, group: "main" },
  { id: "contacts", ar: "العملاء والموردون", en: "Customers & suppliers", icon: "customers", tab: "contacts", full: true, group: "main" },
  { id: "debts", ar: "الديون والحقوق", en: "Debts & receivables", icon: "debts", tab: "debts", group: "main" },
  { id: "expense", ar: "المصروفات", en: "Expenses", icon: "expenses", tab: "expense", full: true, group: "main" },
  { id: "cash", ar: "الصناديق والحسابات", en: "Cash & accounts", icon: "cashbox", pro: "cash", full: true, group: "manage" },
  { id: "reports", ar: "التقارير والتحليلات", en: "Reports & analytics", icon: "reports", pro: "reports", full: true, group: "manage" },
  { id: "branches", ar: "الفروع", en: "Branches", icon: "branches", pro: "branches", full: true, group: "manage" },
  { id: "staff", ar: "الموظفون", en: "Employees", icon: "employees", manage: true, group: "manage" },
  { id: "settings", ar: "الإعدادات", en: "Settings", icon: "settings", tab: "settings", group: "system" },
  { id: "help", ar: "المساعدة والدعم", en: "Help & support", icon: "support", tab: "help", group: "system" },
];

export function entriesFor(fullAccess: boolean, canManage: boolean): NavEntry[] {
  return NAV_ENTRIES.filter((e) => (!e.full || fullAccess) && (!e.manage || canManage));
}
