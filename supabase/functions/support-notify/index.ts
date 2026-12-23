// Tells the platform owner's phone that a user wrote to support (0095).
//   key       the public key a browser needs to accept alerts (public by design)
//   register  a phone, with the one-time code the owner's app made; answers with a first test alert
//   notify    the signed-in user's messages that were not announced yet
//   new_shop  the shop the signed-in user just made (0098)
// Publish it with JWT verification off (supabase/config.jsonc): the alerts page has no session, and
// notify and new_shop check the signed-in user themselves.
// The database decides everything; this function only encrypts and sends.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { newShopAlert, parseRequest } from "./helpers.ts";
import { type Alert, type Device, newKeyPair, sendAlert } from "./push.ts";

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
    const req = parseRequest(await request.json().catch(() => null));
    if (!req) return json({ error: "bad request" }, 400);
    const url = Deno.env.get("SUPABASE_URL") ?? "";
    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", { auth: { persistSession: false } });

    // The key pair is made once and stays in the database.
    const keyPair = async (): Promise<{ public: string; private: string }> => {
      const have = await admin.rpc("support_push_key_pair");
      if (have.error) throw new Error(have.error.message);
      if (have.data) return have.data;
      const k = await newKeyPair();
      const made = await admin.rpc("support_push_key_pair", { p_public: k.publicKey, p_private: k.privateKey });
      if (made.error || !made.data) throw new Error(made.error?.message ?? "no key");
      return made.data;
    };
    const send = async (devices: Device[], alert: Alert) => {
      const keys = await keyPair();
      const results = await Promise.all(devices.map(async (d) => {
        let r = await sendAlert(d, alert, keys, url);
        if (r === "failed") { await new Promise((ok) => setTimeout(ok, 1500)); r = await sendAlert(d, alert, keys, url); }
        if (r === "gone") await admin.rpc("support_alert_drop", { p_endpoint: d.endpoint });
        return r;
      }));
      return results.filter((r) => r === "sent").length;
    };

    if (req.action === "key") return json({ key: (await keyPair()).public });

    if (req.action === "register") {
      const { data, error } = await admin.rpc("support_alert_register", {
        p_code: req.code, p_endpoint: req.device.endpoint, p_p256dh: req.device.p256dh, p_auth: req.device.auth,
      });
      if (error) { console.error("register", error.message); return json({ error: "device refused" }, 400); }
      if (data !== true) return json({ error: "code expired" }, 403);
      return json({ ok: true, sent: await send([req.device], { title: "سما: الإشعارات تعمل", body: "ستصلك هنا رسائل الدعم والمحلات الجديدة.", tag: "sama-support-test" }) });
    }

    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];
    if (!token) return json({ error: "Unauthorized" }, 401);
    const { data: who, error: whoError } = await admin.auth.getUser(token);
    if (whoError || !who?.user) return json({ error: "Unauthorized" }, 401);
    if (req.action === "new_shop") {
      const shop = await admin.rpc("new_shop_push_job", { p_user: who.user.id, p_org: req.orgId });
      if (shop.error) throw new Error(shop.error.message);
      if (!shop.data) return json({ ok: true });
      const s = shop.data as { ids: string[]; org: string; count: number; shop: string; email: string | null; devices: Device[] };
      const sent = await send(s.devices, newShopAlert(s)).catch((e) => { console.error("new_shop", e instanceof Error ? e.message : String(e)); return 0; });
      if (sent === 0) {
        const undo = await admin.rpc("new_shop_push_failed", { p_orgs: s.ids });
        if (undo.error) console.error("new_shop_push_failed", undo.error.message);
        return json({ ok: false }); // the app asks again when it next opens
      }
      return json({ ok: true });
    }
    const job = await admin.rpc("support_push_job", { p_user: who.user.id, p_org: req.orgId });
    if (job.error) throw new Error(job.error.message);
    if (!job.data) return json({ ok: true, sent: 0 });
    const j = job.data as { thread: string; count: number; ids: number[]; text: string; shop: string; devices: Device[] };
    const sent = await send(j.devices, { title: `دعم: ${j.shop}`, body: j.count > 1 ? `(${j.count}) ${j.text}` : j.text, tag: `sama-support-${j.thread}` });
    if (sent === 0 && j.devices.length > 0) {
      const undo = await admin.rpc("support_push_failed", { p_ids: j.ids });
      if (undo.error) console.error("support_push_failed", undo.error.message);
    }
    return json({ ok: true, sent });
  } catch (e) {
    console.error("support-notify failed", e instanceof Error ? e.message : String(e));
    return json({ error: "could not complete the request" }, 500);
  }
});
