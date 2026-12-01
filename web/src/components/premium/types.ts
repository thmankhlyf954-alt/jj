// Screens of the one Sama Business application. "home" is the Premium dashboard.
export type Tab =
  | "home"
  | "sell"
  | "buy"
  | "stock"
  | "expense"
  | "debts"
  | "contacts"
  | "settings"
  | "help"
  // Accountant screens (former /pro), hosted by ProWorkspace.
  | "invoices"
  | "accounting"
  | "cash"
  | "reports"
  | "warehouse"
  | "partners"
  | "branches"
  | "ai"
  | "company"
  | "owner";

/** Screens a cashier may open. Purchases, stock, expenses, contacts and accounting stay with owner/admin/accountant. */
export const CASHIER_TABS: readonly Tab[] = ["home", "sell", "debts", "settings", "help"];

export const PRO_TABS: readonly Tab[] = ["invoices", "accounting", "cash", "reports", "warehouse", "partners", "branches", "ai", "company", "owner"];

export function isProTab(tab: Tab): boolean {
  return PRO_TABS.includes(tab);
}

export function tabAllowed(tab: Tab, fullAccess: boolean, platformOwner = false): boolean {
  if (tab === "owner") return platformOwner;
  return fullAccess || CASHIER_TABS.includes(tab);
}
