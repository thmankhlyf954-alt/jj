// Screens of the one Sama Business application. "home" is the Premium dashboard.
// The journal & chart of accounts, warehouses & transfers, and company/currencies/closing screens
// were taken out of the app on purpose (simpler for shops): the ledger still runs underneath every
// sale, purchase and payment, but it has no screen of its own. «سجل العمليات» (history) replaces it.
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
  // Every past operation, newest first (cashiers see their own only, enforced by the server).
  | "history"
  // Sales and purchase invoices only, as a simple list.
  | "invoices"
  // «الصندوق»: today's box and the general box (CashBook). No transfers between boxes.
  | "cash"
  // Accountant screens (former /pro), hosted by ProWorkspace.
  | "reports"
  | "partners"
  | "owner";

/** Screens a cashier may open. Purchases, stock, expenses, contacts and accounting stay with owner/admin/accountant. */
export const CASHIER_TABS: readonly Tab[] = ["home", "sell", "debts", "history", "settings", "help"];

export const PRO_TABS: readonly Tab[] = ["reports", "partners"];

export function isProTab(tab: Tab): boolean {
  return PRO_TABS.includes(tab);
}

export function tabAllowed(tab: Tab, fullAccess: boolean, platformOwner = false): boolean {
  if (tab === "owner") return platformOwner;
  return fullAccess || CASHIER_TABS.includes(tab);
}
