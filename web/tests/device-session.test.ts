import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDevice, deviceLabel, rememberKicked, sessionIdOf, takeKicked } from "../src/lib/device-session.ts";

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const token = (sid?: string) => `x.${b64({ sub: "u1", ...(sid ? { session_id: sid } : {}) })}.y`;

function fakeSb(sid: string | undefined, rpc: (fn: string) => { data?: unknown; error?: unknown }) {
  const calls: string[] = [];
  return {
    calls,
    auth: { getSession: async () => ({ data: { session: { access_token: token(sid), user: { id: "u1" } } } }) },
    rpc: async (fn: string) => { calls.push(fn); return rpc(fn); },
  } as never as { calls: string[] } & Parameters<typeof checkDevice>[0];
}

test("the session id is read from the access token", () => {
  assert.equal(sessionIdOf(token("abc-123-session")), "abc-123-session");
  assert.equal(sessionIdOf(token()), null);
  assert.equal(sessionIdOf("not a token"), null);
  assert.equal(sessionIdOf(null), null);
});

test("a new sign-in on this device claims the account once, and says which device it replaced", async () => {
  const kv = mem();
  const sb = fakeSb("s-new-session", (fn) => (fn === "claim_session" ? { data: { replaced: true, previous_label: "هاتف" } } : { data: { current: true } }));
  assert.deepEqual(await checkDevice(sb, "تابلت", kv), { state: "ok", replaced: "هاتف" });
  assert.deepEqual(await checkDevice(sb, "تابلت", kv), { state: "ok" });
  assert.deepEqual((sb as unknown as { calls: string[] }).calls, ["claim_session", "session_status"]);
});

test("a device replaced by another one is told so; it never claims the account back by itself", async () => {
  const kv = mem();
  kv.setItem("sama-device:u1", "s-old-session");
  const sb = fakeSb("s-old-session", (fn) => (fn === "session_status" ? { data: { current: false, other_label: "تابلت" } } : { data: {} }));
  assert.deepEqual(await checkDevice(sb, "هاتف", kv), { state: "kicked", other: "تابلت" });
  assert.deepEqual((sb as unknown as { calls: string[] }).calls, ["session_status"]);
});

test("offline, on an older server, or with no session in the token: keep working", async () => {
  assert.deepEqual(await checkDevice(fakeSb("s-x-session", () => ({ error: { message: "Failed to fetch" } })), "x", mem()), { state: "unknown" });
  assert.deepEqual(await checkDevice(fakeSb(undefined, () => ({ data: {} })), "x", mem()), { state: "unknown" });
});

test("the sign-in screen gets the reason once, with the unsent count", () => {
  const kv = mem();
  rememberKicked("تابلت", 3, kv);
  assert.deepEqual(takeKicked(kv), { other: "تابلت", unsent: 3 });
  assert.equal(takeKicked(kv), null);
});

test("device names", () => {
  assert.equal(deviceLabel(true, "Android Mobile"), "هاتف (التطبيق)");
  assert.equal(deviceLabel(false, "Mozilla/5.0 (Windows NT 10.0)"), "متصفح على Windows");
});

test("an older sign-in refused by the server counts as replaced", async () => {
  const sb = fakeSb("s-older-session", () => ({ error: { message: "signed in on another device: sign in again here" } }));
  assert.deepEqual(await checkDevice(sb, "x", mem()), { state: "kicked", other: null });
});

test("without storage the claim is remembered for this run, so it is made only once", async () => {
  const broken = { getItem: () => { throw new Error("no storage"); }, setItem: () => { throw new Error("no storage"); }, removeItem: () => undefined };
  const sb = fakeSb("s-nostore-session", (fn) => (fn === "claim_session" ? { data: { replaced: false } } : { data: { current: true } }));
  await checkDevice(sb, "x", broken);
  await checkDevice(sb, "x", broken);
  assert.deepEqual((sb as unknown as { calls: string[] }).calls, ["claim_session", "session_status"]);
});
