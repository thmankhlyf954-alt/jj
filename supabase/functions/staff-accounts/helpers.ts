// Pure helpers of the staff-accounts function (tested in tests/staff_accounts.test.ts).

/** Staff sign in with a name, not an e-mail. ".invalid" can never receive mail, so no message about the account can reach a stranger. */
export const STAFF_DOMAIN = "staff.sama.invalid";
export const staffEmail = (login: string): string => `${login}@${STAFF_DOMAIN}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOGIN = /^[a-z][a-z0-9._-]{2,23}$/;
export type StaffRequest =
  | { action: "create"; orgId: string; login: string; name: string; role: "cashier" | "accountant" | "admin"; password: string }
  | { action: "reset"; orgId: string; userId: string; password: string };

/** At least 8 characters, not one repeated character, and not the sign-in name itself. */
export function passwordProblem(password: unknown, login = ""): string | null {
  if (typeof password !== "string" || password.length < 8 || password.length > 72) return "password must have 8 to 72 characters";
  if (/^(.)\1+$/.test(password) || /^(0123456789?|1234567890?|12345678)$/.test(password) || (login && password.toLowerCase().includes(login))) return "password is too easy";
  return null;
}

export function parseStaffRequest(body: unknown): { ok: true; req: StaffRequest } | { ok: false; error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const orgId = typeof b.org_id === "string" && UUID.test(b.org_id) ? b.org_id : "";
  if (!orgId) return { ok: false, error: "invalid shop" };
  if (b.action === "reset") {
    if (typeof b.user_id !== "string" || !UUID.test(b.user_id)) return { ok: false, error: "invalid staff member" };
    const p = passwordProblem(b.password);
    return p ? { ok: false, error: p } : { ok: true, req: { action: "reset", orgId, userId: b.user_id, password: b.password as string } };
  }
  if (b.action !== "create") return { ok: false, error: "unknown action" };
  const login = typeof b.login === "string" ? b.login.trim().toLowerCase() : "";
  if (!LOGIN.test(login)) return { ok: false, error: "invalid staff login" };
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (name.length < 1 || name.length > 80) return { ok: false, error: "invalid staff name" };
  if (b.role !== "cashier" && b.role !== "accountant" && b.role !== "admin") return { ok: false, error: "invalid staff role" };
  const p = passwordProblem(b.password, login);
  if (p) return { ok: false, error: p };
  return { ok: true, req: { action: "create", orgId, login, name, role: b.role, password: b.password as string } };
}

export function bearer(header: string | null): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header ?? "");
  return m ? m[1] : null;
}
