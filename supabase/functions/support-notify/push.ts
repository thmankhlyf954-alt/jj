// Web Push with the platform's own crypto only: the message is encrypted for one browser (RFC 8291,
// aes128gcm) and the request is signed with the server's key (RFC 8292, VAPID).
const te = new TextEncoder();
type Bytes = Uint8Array<ArrayBuffer>;

export function b64u(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function unb64u(s: string): Bytes {
  const raw = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function join(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const EC = { name: "ECDSA", namedCurve: "P-256" } as const;
const DH = { name: "ECDH", namedCurve: "P-256" } as const;

/** The server's key pair: the public point (given to browsers) and the private key as a JWK string. */
export async function newKeyPair(): Promise<{ publicKey: string; privateKey: string }> {
  const k = await crypto.subtle.generateKey(EC, true, ["sign", "verify"]) as CryptoKeyPair;
  return {
    publicKey: b64u(new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey))),
    privateKey: JSON.stringify(await crypto.subtle.exportKey("jwk", k.privateKey)),
  };
}

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

export async function encrypt(text: string, p256dh: string, auth: string): Promise<Bytes> {
  const browser = unb64u(p256dh);
  const mine = await crypto.subtle.generateKey(DH, true, ["deriveBits"]) as CryptoKeyPair;
  const minePublic = new Uint8Array(await crypto.subtle.exportKey("raw", mine.publicKey));
  const theirs = await crypto.subtle.importKey("raw", browser, DH, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: theirs }, mine.privateKey, 256));
  const ikm = await hkdf(unb64u(auth), shared, join(te.encode("WebPush: info\0"), browser, minePublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // One record; 2 marks the last one.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, join(te.encode(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, minePublic.length]), minePublic, sealed);
}

export async function vapidHeader(endpoint: string, publicKey: string, privateKey: string, contact: string, now = Date.now()): Promise<string> {
  const part = (o: unknown) => b64u(te.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact })}`;
  const key = await crypto.subtle.importKey("jwk", JSON.parse(privateKey) as JsonWebKey, EC, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(unsigned)));
  return `vapid t=${unsigned}.${b64u(sig)}, k=${publicKey}`;
}

export type Device = { endpoint: string; p256dh: string; auth: string };
export type Alert = { title: string; body: string; tag: string };

/** Sends one alert. "gone": this browser no longer accepts alerts and should be forgotten. */
export async function sendAlert(d: Device, a: Alert, keys: { public: string; private: string }, contact: string, post: typeof fetch = fetch): Promise<"sent" | "gone" | "failed"> {
  try {
    const r = await post(d.endpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: await vapidHeader(d.endpoint, keys.public, keys.private, contact),
        "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
        TTL: "86400", Urgency: "high",
      },
      body: await encrypt(JSON.stringify(a), d.p256dh, d.auth),
    });
    if (r.status === 404 || r.status === 410) return "gone";
    if (!r.ok) console.error("push refused", r.status);
    return r.ok ? "sent" : "failed";
  } catch (e) {
    console.error("push failed", e instanceof Error ? e.message : String(e));
    return "failed";
  }
}
