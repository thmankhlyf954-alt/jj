import { test } from "node:test";
import assert from "node:assert/strict";
import {
  confidence, dot, fromBase64, meanVector, normalize, packPrint, rankMatches, scorePercent, toBase64, unpackPrint,
} from "../src/lib/image-match.ts";

const rand = (seed: number, n = 1280) => {
  // mulberry32: independent sequences for nearby seeds.
  let t = seed >>> 0;
  const v = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    v[i] = ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  }
  return v;
};
const near = (v: Float32Array, eps: number, seed: number) => {
  const noise = rand(seed, v.length);
  return normalize(v.map((x, i) => x * (1 + (noise[i] - 0.5) * eps)));
};

test("normalize gives unit length, and zero stays zero", () => {
  const v = normalize([3, 4]);
  assert.ok(Math.abs(v[0] - 0.6) < 1e-6 && Math.abs(v[1] - 0.8) < 1e-6);
  assert.deepEqual([...normalize([0, 0])], [0, 0]);
  assert.deepEqual([...normalize([NaN, 1])], [0, 0]);
});

test("base64 matches the standard encoding for every tail length", () => {
  for (const s of ["", "f", "fo", "foo", "foob", "fooba", "foobar"]) {
    const bytes = new TextEncoder().encode(s);
    assert.equal(toBase64(bytes), Buffer.from(s).toString("base64"));
    assert.deepEqual([...fromBase64(Buffer.from(s).toString("base64"))], [...bytes]);
  }
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  assert.deepEqual([...fromBase64(toBase64(all))], [...all]);
  assert.throws(() => fromBase64("%%%"));
});

test("a packed print is small and keeps the direction", () => {
  const v = normalize(rand(7));
  const p = packPrint(v);
  assert.equal(Buffer.from(p.vec, "base64").length, 1280, "one byte per number");
  assert.ok(p.scale > 0);
  const back = unpackPrint(p);
  assert.ok(dot(v, back) > 0.9999, "quantisation barely moves the vector");
  // Postgres returns base64 without padding issues: the same bytes decode identically.
  assert.deepEqual([...unpackPrint({ vec: Buffer.from(p.vec, "base64").toString("base64"), scale: p.scale })], [...back]);
});

test("each item scores by its best photo; top three, highest first", () => {
  const a = normalize(rand(1)), b = normalize(rand(2)), c = normalize(rand(3)), d = normalize(rand(4));
  const prints = [
    { productId: "A", vec: near(a, 0.4, 11) }, { productId: "A", vec: near(a, 2, 12) },
    { productId: "B", vec: b }, { productId: "C", vec: c }, { productId: "D", vec: d },
  ];
  const q = near(a, 0.2, 99);
  const m = rankMatches(q, prints);
  assert.equal(m.length, 3);
  assert.equal(m[0].productId, "A");
  assert.ok(m[0].score > m[1].score && m[1].score >= m[2].score);
  assert.ok(Math.abs(m[0].score - dot(q, prints[0].vec)) < 1e-6, "the closer photo of A counts");
});

test("items no longer on sale are never suggested", () => {
  const a = normalize(rand(1));
  const m = rankMatches(a, [{ productId: "A", vec: a }, { productId: "B", vec: normalize(rand(2)) }], 3, new Set(["B"]));
  assert.deepEqual(m.map((x) => x.productId), ["B"]);
  assert.deepEqual(rankMatches(a, []), []);
});

test("vectors of another length never match", () => {
  const m = rankMatches(normalize(rand(1, 1280)), [{ productId: "A", vec: normalize(rand(1, 1024)) }]);
  assert.equal(m[0].score, -1);
});

test("confidence: two look-alike items are never a strong match", () => {
  assert.equal(confidence([{ productId: "A", score: 0.95 }, { productId: "B", score: 0.7 }]), "strong");
  assert.equal(confidence([{ productId: "A", score: 0.95 }, { productId: "B", score: 0.94 }]), "close");
  assert.equal(confidence([{ productId: "A", score: 0.95 }]), "strong");
  assert.equal(confidence([{ productId: "A", score: 0.75 }]), "close");
  assert.equal(confidence([{ productId: "A", score: 0.5 }]), "weak");
  assert.equal(confidence([]), "weak");
});

test("mean of several photos is a unit vector between them", () => {
  const a = normalize(rand(1)), b = normalize(rand(2));
  const m = meanVector([a, b]);
  assert.ok(Math.abs(dot(m, m) - 1) < 1e-5);
  assert.ok(Math.abs(dot(m, a) - dot(m, b)) < 1e-5);
  assert.equal(meanVector([]).length, 0);
});

test("percent is clamped", () => {
  assert.equal(scorePercent(0.876), 88);
  assert.equal(scorePercent(-0.2), 0);
  assert.equal(scorePercent(1.3), 100);
});
