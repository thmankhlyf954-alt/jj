// Staff accounts made by the shop owner sign in with a name instead of an e-mail (0087).
// The server gives them an address that can never receive mail; the app never shows it.
const STAFF_SUFFIX = "@staff.sama.invalid"; // same as STAFF_DOMAIN in supabase/functions/staff-accounts

/** What was typed in the sign-in form as the address to sign in with. */
export function signInEmail(typed: string): string {
  const t = typed.trim().toLowerCase();
  return t && !t.includes("@") ? `${t}${STAFF_SUFFIX}` : t;
}
/** The sign-in name of a staff account, or null for a person's own e-mail. */
export function staffLoginOf(email: string): string | null {
  const e = email.trim().toLowerCase();
  return e.endsWith(STAFF_SUFFIX) ? e.slice(0, -STAFF_SUFFIX.length) : null;
}
export const accountName = (email: string): string => staffLoginOf(email) ?? email;

/** An easy-to-read random password: no 0/o, 1/l/i. */
export function newPassword(): string {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  const out: string[] = [];
  while (out.length < 8) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) if (b < 248 && out.length < 8) out.push(abc[b % abc.length]);
  }
  return `${out.slice(0, 4).join("")}-${out.slice(4).join("")}`;
}
