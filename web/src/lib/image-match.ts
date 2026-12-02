// Recognising an item from a photo: pure math, no model and no network.
//
// A photo becomes a feature vector (see image-embed.ts). Vectors are L2-normalised, so the
// cosine similarity of two photos is their dot product. A vector is stored as signed 8-bit
// values with one scale (value ~= int8 * scale), about 1.3 KB for 1280 numbers.

/** The model whose vectors are stored. Changing the model changes this name, so old and new vectors are never compared. */
export const IMAGE_MODEL = "mobilenet_v2_embed_f16_v1";

export type ImagePrint = { productId: string; vec: Float32Array };
export type ImageMatch = { productId: string; score: number };
/** A stored vector as it travels: base64 of the int8 bytes, and the scale. */
export type PackedPrint = { vec: string; scale: number };

export function normalize(v: ArrayLike<number>): Float32Array {
  let sum = 0;
  for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
  const out = new Float32Array(v.length);
  if (!(sum > 0) || !Number.isFinite(sum)) return out;
  const inv = 1 / Math.sqrt(sum);
  for (let i = 0; i < v.length; i++) out[i] = v[i] * inv;
  return out;
}

export function dot(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return -1;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** The average direction of several photos of one item (re-normalised). */
export function meanVector(vs: Float32Array[]): Float32Array {
  if (!vs.length) return new Float32Array(0);
  const out = new Float32Array(vs[0].length);
  for (const v of vs) for (let i = 0; i < out.length; i++) out[i] += v[i];
  return normalize(out);
}

export function quantize(v: Float32Array): { bytes: Int8Array; scale: number } {
  let max = 0;
  for (let i = 0; i < v.length; i++) max = Math.max(max, Math.abs(v[i]));
  const scale = max > 0 ? max / 127 : 1;
  const bytes = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) bytes[i] = Math.max(-127, Math.min(127, Math.round(v[i] / scale)));
  return { bytes, scale };
}

export function dequantize(bytes: Int8Array, scale: number): Float32Array {
  const out = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] * scale;
  return normalize(out);
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = (() => { const m = new Int16Array(128).fill(-1); for (let i = 0; i < 64; i++) m[B64.charCodeAt(i)] = i; return m; })();

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? B64[n & 63] : "=";
  }
  return out;
}

export function fromBase64(text: string): Uint8Array {
  const s = text.replace(/[\s=]/g, "");
  const out = new Uint8Array(Math.floor((s.length * 3) / 4));
  let bits = 0, acc = 0, j = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const v = c < 128 ? B64_INDEX[c] : -1;
    if (v < 0) throw new Error("invalid base64");
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out[j++] = (acc >> bits) & 255; }
  }
  return out.subarray(0, j);
}

export function packPrint(v: Float32Array): PackedPrint {
  const { bytes, scale } = quantize(normalize(v));
  return { vec: toBase64(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)), scale };
}

export function unpackPrint(p: PackedPrint): Float32Array {
  const raw = fromBase64(p.vec);
  return dequantize(new Int8Array(raw.buffer, raw.byteOffset, raw.length), p.scale);
}

/**
 * The closest items to a photo: each item scores by its best photo, highest first.
 * `allowed` limits the answer to items still on sale (the stored prints may be older).
 */
export function rankMatches(query: Float32Array, prints: ImagePrint[], k = 3, allowed?: Set<string>): ImageMatch[] {
  const best = new Map<string, number>();
  for (const p of prints) {
    if (allowed && !allowed.has(p.productId)) continue;
    const s = dot(query, p.vec);
    if (s > (best.get(p.productId) ?? -Infinity)) best.set(p.productId, s);
  }
  return [...best.entries()].map(([productId, score]) => ({ productId, score }))
    .sort((a, b) => b.score - a.score || a.productId.localeCompare(b.productId))
    .slice(0, k);
}

export type MatchConfidence = "strong" | "close" | "weak";

/**
 * How sure a suggestion is. Scores are cosine similarities of MobileNet features, which are never
 * negative, so even unrelated photos score around 0.5–0.7. A small gap to the second item means
 * the two look alike (near-identical parts): never "strong" then.
 * These limits are starting values, to be tuned on real photos from a shop.
 */
export function confidence(matches: ImageMatch[]): MatchConfidence {
  const top = matches[0]?.score ?? 0;
  const gap = top - (matches[1]?.score ?? 0);
  if (top >= 0.85 && gap >= 0.04) return "strong";
  if (top >= 0.7) return "close";
  return "weak";
}

/** A percentage to show beside a suggestion (0–100), never a promise. */
export function scorePercent(score: number): number {
  return Math.max(0, Math.min(100, Math.round(score * 100)));
}
