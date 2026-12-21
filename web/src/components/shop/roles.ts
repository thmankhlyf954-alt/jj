// Who sees which button. Hiding is only for comfort: the server checks every operation itself.
import type { ShopContext } from "@/lib/shop";

/** Sales returns: up to the cashier. Purchase returns (money back from a supplier): owner, admin, accountant. */
export function canReturn(ctx: ShopContext, kind: "sales" | "purchase" = "sales"): boolean {
  return (kind === "purchase" ? ["owner", "admin", "accountant"] : ["owner", "admin", "accountant", "cashier"]).includes(ctx.role);
}

export function canCloseTill(ctx: ShopContext): boolean {
  return !!ctx.cashboxId && ["owner", "admin", "accountant", "cashier"].includes(ctx.role);
}
