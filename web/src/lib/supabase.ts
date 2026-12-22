import { Capacitor } from "@capacitor/core";
import { createClient } from "@supabase/supabase-js";
import { fetchWithTimeout, gatewayErrorsAsLost } from "./fast-start";

function normalizeOrigin(raw: string): string {
  const v = raw.trim();
  if (!v) return "";
  try { return new URL(v).origin; }
  catch { return v.replace(/\/rest\/v1.*$/i, "").replace(/\/+$/, ""); }
}

const supabaseUrl = normalizeOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
const supabaseKey = (
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  ""
).trim();

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseKey);

export const supabase = createClient(
  supabaseUrl || "https://placeholder.supabase.co",
  supabaseKey || "placeholder-key",
  {
    // The Android app signs in with Google through a deep link that carries a one-time code (PKCE);
    // the web keeps its current flow unchanged.
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, ...(Capacitor.isNativePlatform() ? { flowType: "pkce" as const } : {}) },
    // No request waits forever on a dead connection: reads give up after 45 s, writes after 120 s
    // (longer, so a slow but successful save is rarely cut). Either fails as a lost connection,
    // and money operations then keep their key so a retry is never recorded twice.
    global: { fetch: gatewayErrorsAsLost(fetchWithTimeout((method) => (method === "GET" || method === "HEAD" ? 45_000 : 120_000))) },
  }
);
