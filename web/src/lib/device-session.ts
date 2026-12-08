// One account, one device (0079). Signing in on a device claims the account for that sign-in
// session; the device that was using it before is then refused by the server and signs out with
// a clear message. The session is the `session_id` claim of the Supabase access token.
import type { SupabaseClient } from "@supabase/supabase-js";

const KEY = "sama-device:";
// When storage is unavailable, the claim is remembered for this run, so the device never keeps
// claiming the account over and over.
const claimedHere = new Map<string, string>();
export const KICKED_KEY = "sama-kicked";

type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const store = (): KV | null => { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } };

/** The sign-in session in an access token, or null. */
export function sessionIdOf(token: string | null | undefined): string | null {
  try {
    const part = (token ?? "").split(".")[1];
    if (!part) return null;
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=")));
    return typeof json.session_id === "string" && json.session_id ? json.session_id : null;
  } catch { return null; }
}

/** A short name for this device, shown on the device it replaces. */
export function deviceLabel(native: boolean, ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): string {
  if (native) return /tablet|ipad/i.test(ua) ? "تابلت (التطبيق)" : "هاتف (التطبيق)";
  const os = /android/i.test(ua) ? "Android" : /iphone|ipad/i.test(ua) ? "iPhone" : /windows/i.test(ua) ? "Windows" : /mac os/i.test(ua) ? "Mac" : "";
  return os ? `متصفح على ${os}` : "متصفح";
}

export type DeviceCheck =
  | { state: "ok"; replaced?: string | null }
  | { state: "kicked"; other: string | null }
  | { state: "unknown" };

/**
 * Claims the account when this sign-in session is new on this device, otherwise asks whether it
 * is still the account's device. Never throws: without a connection (or on a server before 0079)
 * the answer is "unknown" and the app keeps working.
 */
export async function checkDevice(sb: SupabaseClient, label: string, kv: KV | null = store()): Promise<DeviceCheck> {
  try {
    const { data } = await sb.auth.getSession();
    const s = data.session;
    const sid = sessionIdOf(s?.access_token);
    if (!s || !sid) return { state: "unknown" };
    const key = `${KEY}${s.user.id}`;
    let stored: string | null = claimedHere.get(key) ?? null;
    try { stored = kv?.getItem(key) ?? stored; } catch { /* storage is optional */ }
    if (stored !== sid) {
      const { data: r, error } = await sb.rpc("claim_session", { p_label: label });
      // An older sign-in cannot take the account back: it must sign in again.
      if (error && /another device/i.test(error.message ?? "")) return { state: "kicked", other: null };
      if (error) return { state: "unknown" };
      claimedHere.set(key, sid);
      try { kv?.setItem(key, sid); } catch { /* storage is optional */ }
      const res = (r ?? {}) as { replaced?: boolean; previous_label?: string | null };
      return { state: "ok", replaced: res.replaced ? res.previous_label ?? "" : null };
    }
    const { data: st, error } = await sb.rpc("session_status");
    if (error || !st) return { state: "unknown" };
    const v = st as { current?: boolean; other_label?: string | null };
    return v.current === false ? { state: "kicked", other: v.other_label ?? null } : { state: "ok" };
  } catch { return { state: "unknown" }; }
}

/** Kept for the sign-in screen: why this device was signed out. */
export function rememberKicked(other: string | null, unsent: number, kv: KV | null = store()): void {
  try { kv?.setItem(KICKED_KEY, JSON.stringify({ other, unsent, at: Date.now() })); } catch { /* optional */ }
}

export function takeKicked(kv: KV | null = store()): { other: string | null; unsent: number } | null {
  try {
    const raw = kv?.getItem(KICKED_KEY);
    if (!raw) return null;
    kv?.removeItem(KICKED_KEY);
    const v = JSON.parse(raw) as { other?: unknown; unsent?: unknown };
    return { other: typeof v.other === "string" ? v.other : null, unsent: typeof v.unsent === "number" ? v.unsent : 0 };
  } catch { return null; }
}
