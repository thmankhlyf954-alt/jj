import { createClient } from "@supabase/supabase-js";
import { fetchWithTimeout } from "./fast-start";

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
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    // No request waits forever on a dead connection: reads give up after 45 s, writes after 120 s
    // (longer, so a slow but successful save is rarely cut). Either fails as a lost connection,
    // and money operations then keep their key so a retry is never recorded twice.
    global: { fetch: fetchWithTimeout((method) => (method === "GET" || method === "HEAD" ? 45_000 : 120_000)) },
  }
);
