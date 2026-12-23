import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { test } from "node:test";
import { newShopAlert, parseRequest } from "../supabase/functions/support-notify/helpers.ts";
import { b64u, newKeyPair, sendAlert, unb64u } from "../supabase/functions/support-notify/push.ts";

const hk = (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array | string, n: number) => Buffer.from(hkdfSync("sha256", ikm, salt, typeof info === "string" ? Buffer.from(info) : info, n));

test("an alert reaches the browser: signed by the server key, readable only with the browser's own key", async () => {
  const browser = createECDH("prime256v1"); browser.generateKeys();
  const auth = randomBytes(16);
  const device = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: b64u(browser.getPublicKey()), auth: b64u(auth) };
  const k = await newKeyPair();
  let sent: { url: string; init: RequestInit } | null = null;
  const alert = { title: "دعم: محل الشام", body: "التطبيق لا يفتح 🙏", tag: "t" };
  const r = await sendAlert(device, alert, { public: k.publicKey, private: k.privateKey }, "https://x.supabase.co",
    (async (url: string, init: RequestInit) => { sent = { url, init }; return new Response(null, { status: 201 }); }) as typeof fetch);
  assert.equal(r, "sent");
  const { init } = sent!;
  const h = init.headers as Record<string, string>;
  assert.equal(h["Content-Encoding"], "aes128gcm");

  // Open it as a browser does (RFC 8291).
  const body = Buffer.from(init.body as Uint8Array);
  const salt = body.subarray(0, 16), server = body.subarray(21, 21 + body[20]), sealed = body.subarray(21 + body[20]);
  const ikm = hk(auth, browser.computeSecret(server), Buffer.concat([Buffer.from("WebPush: info\0"), browser.getPublicKey(), server]), 32);
  const d = createDecipheriv("aes-128-gcm", hk(salt, ikm, "Content-Encoding: aes128gcm\0", 16), hk(salt, ikm, "Content-Encoding: nonce\0", 12));
  d.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2);
  assert.deepEqual(JSON.parse(plain.subarray(0, -1).toString()), alert);

  const [, jwt, key] = /^vapid t=(\S+), k=(\S+)$/.exec(h.Authorization)!;
  assert.equal(key, k.publicKey);
  const [a, b, sig] = jwt.split(".");
  assert.equal(JSON.parse(Buffer.from(unb64u(b)).toString()).aud, "https://fcm.googleapis.com");
  const jwk = JSON.parse(k.privateKey); delete jwk.d; delete jwk.key_ops;
  assert.ok(verify("sha256", Buffer.from(`${a}.${b}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, unb64u(sig)));
});

test("a browser that withdrew its permission is forgotten; another failure is not", async () => {
  const browser = createECDH("prime256v1"); browser.generateKeys();
  const device = { endpoint: "https://fcm.googleapis.com/x", p256dh: b64u(browser.getPublicKey()), auth: b64u(randomBytes(16)) };
  const k = await newKeyPair();
  const at = (status: number) => sendAlert(device, { title: "a", body: "b", tag: "c" }, { public: k.publicKey, private: k.privateKey }, "https://x.co", (async () => new Response(null, { status })) as typeof fetch);
  assert.equal(await at(410), "gone");
  assert.equal(await at(500), "failed");
});

test("requests are checked before anything else", () => {
  const sub = { endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) } };
  assert.ok(parseRequest({ action: "register", code: "a".repeat(32), subscription: sub }));
  assert.equal(parseRequest({ action: "register", code: "short", subscription: sub }), null);
  assert.equal(parseRequest({ action: "register", code: "a".repeat(32), subscription: { ...sub, endpoint: "http://10.0.0.1/" } }), null);
  assert.equal(parseRequest({ action: "notify", org_id: "x" }), null);
  assert.equal(parseRequest(null), null);
});

test("a new shop: the request needs the shop, and the alert names it", () => {
  const org = "11111111-1111-4111-8111-111111111111";
  assert.deepEqual(parseRequest({ action: "new_shop", org_id: org }), { action: "new_shop", orgId: org });
  assert.equal(parseRequest({ action: "new_shop" }), null);
  assert.deepEqual(newShopAlert({ org: "o1", count: 1, shop: "بقالة النور", email: "a@b.c" }), { title: "محل جديد: بقالة النور", body: "سجّل الآن: a@b.c", tag: "sama-new-shop-o1" });
  assert.match(newShopAlert({ org: "o1", count: 3, shop: "س", email: null }).title, /^3 محلات جديدة/);
});
