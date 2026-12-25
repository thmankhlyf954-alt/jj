// Recognising an item from a photo: pure math, no model and no network.
//
// A photo becomes a feature vector (see image-embed.ts). Vectors are L2-normalised, so the
// cosine similarity of two photos is their dot product. A vector is stored as signed 8-bit
// values with one scale (value ~= int8 * scale), about 1.3 KB for 1280 numbers.

/** The model's files in /models. */
export const IMAGE_FILES = "mobilenet_v2_embed_f16_v1";
/** The kind of vector that is stored. Changing how it is made changes this name, so old and new vectors are never compared. */
export const IMAGE_MODEL = "mnv2_crops_colour_v2";

/**
 * How a photo becomes its vector, measured on 984 real photos of 82 shop goods (31 packaged ones; 3 photos
 * saved of each): the right item came first in 78% of packaged goods and among three in 92%; the whole
 * square alone, as before, gave 49% and 68%.
 *  - the model looks at the whole square and at two closer cuts of it, so the background weighs less;
 *  - the colours of the middle are kept beside the shape (the model alone hardly tells two boxes apart).
 */
export const CUTS = [1, 0.75, 0.55] as const;
export const COLOUR_CUT = 1; // index in CUTS
const COLOUR_WEIGHT = 0.3;
const H = 12, S = 4, V = 3;

/** The colours of a picture (RGBA bytes): how much of it has each hue, strength and brightness. */
export function colourPrint(px: ArrayLike<number>): Float32Array {
  const out = new Float32Array(H * S * V);
  let n = 0;
  for (let i = 0; i + 3 < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2], max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    let h = 0;
    if (d > 0) h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    const at = (v: number, size: number) => Math.min(size - 1, Math.floor(v * size));
    out[(at(h / 6, H) * S + at(max ? d / max : 0, S)) * V + at(max / 255, V)]++;
    n++;
  }
  for (let i = 0; i < out.length; i++) out[i] = n ? Math.sqrt(out[i] / n) : 0;
  return out;
}

/** One vector from what the model saw in each cut and the colours; unit length. */
export function photoVector(cuts: ArrayLike<number>[], colour: Float32Array): Float32Array {
  const sum = new Float32Array(cuts[0]?.length ?? 0);
  for (const c of cuts) { const u = normalize(c); for (let i = 0; i < sum.length; i++) sum[i] += u[i]; }
  for (let i = 0; i < sum.length; i++) sum[i] = Math.sqrt(Math.max(sum[i], 0));
  const shape = normalize(sum), out = new Float32Array(shape.length + colour.length);
  const a = Math.sqrt(1 - COLOUR_WEIGHT), b = Math.sqrt(COLOUR_WEIGHT);
  for (let i = 0; i < shape.length; i++) out[i] = shape[i] * a;
  for (let i = 0; i < colour.length; i++) out[shape.length + i] = colour[i] * b;
  return normalize(out);
}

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

function quantize(v: Float32Array): { bytes: Int8Array; scale: number } {
  let max = 0;
  for (let i = 0; i < v.length; i++) max = Math.max(max, Math.abs(v[i]));
  const scale = max > 0 ? max / 127 : 1;
  const bytes = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) bytes[i] = Math.max(-127, Math.min(127, Math.round(v[i] / scale)));
  return { bytes, scale };
}

function dequantize(bytes: Int8Array, scale: number): Float32Array {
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
 * The closest items to a photo, highest first: half by an item's best photo, half by its photos together.
 * `allowed` limits the answer to items still on sale (the stored prints may be older).
 */
export function rankMatches(query: Float32Array, prints: ImagePrint[], k = 3, allowed?: Set<string>): ImageMatch[] {
  const own = new Map<string, Float32Array[]>();
  for (const p of prints) {
    if (allowed && !allowed.has(p.productId)) continue;
    const l = own.get(p.productId); if (l) l.push(p.vec); else own.set(p.productId, [p.vec]);
  }
  return [...own.entries()].map(([productId, vs]) => ({ productId, score: (Math.max(...vs.map((v) => dot(query, v))) + dot(query, meanVector(vs))) / 2 }))
    .sort((a, b) => b.score - a.score || a.productId.localeCompare(b.productId))
    .slice(0, k);
}

export type MatchConfidence = "strong" | "close" | "weak";

/**
 * How sure a suggestion is. Even unrelated goods score around 0.8, so what tells is the distance to the
 * second item: on the measured photos a gap of 0.06 was right 99 times in 100. With one item photographed
 * there is nothing to compare it with, so it is never sure.
 */
export function confidence(matches: ImageMatch[]): MatchConfidence {
  const top = matches[0]?.score ?? 0;
  const gap = matches.length > 1 ? top - matches[1].score : 0;
  if (top >= 0.8 && gap >= 0.06) return "strong";
  if (top >= 0.8) return "close";
  return "weak";
}

/** The photos kept of an item after one more: the newest is added, and the most repeated one leaves when full. */
export function withPhoto(vs: Float32Array[], added: Float32Array, max = 5): Float32Array[] {
  const all = [...vs, added];
  while (all.length > max) {
    // Of the older ones, the one closest to the others tells the least.
    let drop = 0, most = -Infinity;
    for (let i = 0; i < all.length - 1; i++) {
      const s = Math.max(...all.map((v, j) => (j === i ? -1 : dot(all[i], v))));
      if (s > most) { most = s; drop = i; }
    }
    all.splice(drop, 1);
  }
  return all;
}
