import { test } from "node:test";
import assert from "node:assert/strict";
import {
  confidence, dot, fromBase64, meanVector, normalize, packPrint, rankMatches, toBase64, unpackPrint, colourPrint, photoVector, withPhoto,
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

test("each item scores by its best photo and by all of them; top three, highest first", () => {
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
  assert.ok(Math.abs(m[0].score - (dot(q, prints[0].vec) + dot(q, meanVector([prints[0].vec, prints[1].vec]))) / 2) < 1e-6, "half the closer photo of A, half both");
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
  assert.equal(confidence([{ productId: "A", score: 0.95 }]), "close", "nothing to compare it with");
  assert.equal(confidence([{ productId: "A", score: 0.82 }]), "close");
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

test("colours: how much of each, whatever the size of the picture", () => {
  const px = (list: number[][], times: number) => Uint8ClampedArray.from(Array.from({ length: times }, () => list.flatMap((c) => [...c, 255])).flat());
  const a = colourPrint(px([[200, 20, 20], [20, 20, 200]], 10)), b = colourPrint(px([[200, 20, 20], [20, 20, 200]], 400));
  assert.equal(a.length, 144); assert.deepEqual([...a], [...b]);
  assert.ok(Math.abs(dot(a, a) - 1) < 1e-6);
  assert.equal(dot(a, colourPrint(px([[20, 200, 20]], 5))), 0);
  assert.ok(Math.abs(dot(a, colourPrint(px([[200, 20, 20]], 5))) - Math.SQRT1_2) < 1e-6);
  for (const c of [[0, 0, 0], [255, 255, 255], [255, 0, 1], [128, 128, 128]]) assert.ok(Math.abs(dot(colourPrint(px([c], 1)), colourPrint(px([c], 1))) - 1) < 1e-6);
  assert.deepEqual([...colourPrint([])], new Array(144).fill(0));
});

test("a photo's vector fits the server's limit, has unit length, and tells two colours of one shape apart", () => {
  const cuts = [rand(1), rand(2), rand(3)], red = colourPrint([200, 20, 20, 255]), blue = colourPrint([20, 20, 200, 255]);
  const v = photoVector(cuts, red);
  assert.equal(v.length, 1424); assert.ok(v.length <= 2048); assert.ok(Math.abs(dot(v, v) - 1) < 1e-5);
  assert.ok(Math.abs(dot(v, photoVector(cuts, blue)) - 0.7) < 1e-5);
  assert.ok(dot(v, unpackPrint(packPrint(v))) > 0.999);
});

test("photos learned from sales: at most five, the newest always kept, a repeated one leaves", () => {
  const v = [1, 2, 3, 4].map((s) => normalize(rand(s))), twin = near(v[1], 0.01, 50), fresh = normalize(rand(9));
  assert.equal(withPhoto([], fresh).length, 1);
  const all = withPhoto([...v, twin], fresh);
  assert.equal(all.length, 5); assert.equal(all[4], fresh);
  assert.equal(all.filter((x) => x === v[1] || x === twin).length, 1);
});
