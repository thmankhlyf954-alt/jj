// Screens of the main (shop) application. "home" is the Premium dashboard.
export type Tab =
  | "home"
  | "sell"
  | "buy"
  | "stock"
  | "expense"
  | "debts"
  | "contacts"
  | "settings"
  | "help";

/** Screens a cashier may open. Purchases, stock, expenses and contacts stay with owner/admin/accountant. */
export const CASHIER_TABS: readonly Tab[] = ["home", "sell", "debts", "settings", "help"];

export function tabAllowed(tab: Tab, fullAccess: boolean): boolean {
  return fullAccess || CASHIER_TABS.includes(tab);
}
