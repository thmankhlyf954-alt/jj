// Creates a staff sign-in for a shop, or sets a new password on one the shop created. The rules are
// in the database (0087) and are asked with the caller's own session; the service role is used only
// after they said yes. Passwords are never logged, stored or returned.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { bearer, parseStaffRequest, staffEmail } from "./helpers.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const token = bearer(request.headers.get("Authorization"));
    if (!token) return json({ error: "Missing Authorization token" }, 401);
    const parsed = parseStaffRequest(await request.json().catch(() => null));
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const req = parsed.req;

    const url = Deno.env.get("SUPABASE_URL") ?? "";
    const own = createClient(url, Deno.env.get("SUPABASE_ANON_KEY") ?? "", {
      global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
    });
    const { data: who, error: whoError } = await own.auth.getUser(token);
    if (whoError || !who?.user) return json({ error: "Unauthorized" }, 401);
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", { auth: { persistSession: false } });

    if (req.action === "reset") {
      const check = await own.rpc("staff_reset_check", { p_org: req.orgId, p_user: req.userId });
      if (check.error || check.data !== true) return json({ error: check.error?.message ?? "forbidden" }, 403);
      const set = await admin.auth.admin.updateUserById(req.userId, { password: req.password });
      if (set.error) return json({ error: set.error.message }, 400);
      const end = await admin.rpc("finish_staff_reset", { p_org: req.orgId, p_actor: who.user.id, p_user: req.userId });
      if (end.error) { console.error("finish_staff_reset failed", end.error.message); return json({ error: "password changed but the old phone is still signed in" }, 500); }
      return json({ ok: true });
    }

    const check = await own.rpc("staff_account_check", { p_org: req.orgId, p_login: req.login, p_role: req.role });
    if (check.error || check.data !== true) return json({ error: check.error?.message ?? "forbidden" }, 403);
    const made = await admin.auth.admin.createUser({
      email: staffEmail(req.login), password: req.password, email_confirm: true, user_metadata: { full_name: req.name, staff: true },
    });
    if (made.error || !made.data.user) {
      const taken = /already|registered|exists/i.test(made.error?.message ?? "");
      return json({ error: taken ? "staff login is taken" : made.error?.message ?? "could not create the account" }, taken ? 409 : 400);
    }
    const reg = await admin.rpc("register_staff_account", {
      p_org: req.orgId, p_actor: who.user.id, p_user: made.data.user.id, p_login: req.login, p_name: req.name, p_role: req.role,
    });
    if (reg.error) {
      // No half-made account: a sign-in without a shop is removed again.
      const undo = await admin.auth.admin.deleteUser(made.data.user.id);
      if (undo.error) console.error("staff account left without a shop", made.data.user.id);
      return json({ error: reg.error.message }, 403);
    }
    return json({ ok: true, user_id: made.data.user.id, login: req.login });
  } catch (e) {
    console.error("staff-accounts failed", e instanceof Error ? e.message : String(e));
    return json({ error: "could not complete the request" }, 500);
  }
});
