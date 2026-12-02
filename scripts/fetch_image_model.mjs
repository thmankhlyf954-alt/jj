// Downloads the on-device image model (MobileNet v2 1.0 224, TF.js graph model, ~14 MB) into
// web/public/models/<name>/ so it ships inside the app and recognising works offline.
// Run in CI before `npm run build` (the sandbox used for development cannot reach Google).
//
//   node scripts/fetch_image_model.mjs [outDir]
//
// Checks: model.json parses, every weight file exists, and every weight group's bytes equal what
// the manifest's shapes and dtypes require. Prints the SHA-256 of each file for the build log.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import path from "node:path";

const NAME = "mobilenet_v2_100_224"; // must equal IMAGE_MODEL in web/src/lib/image-match.ts
// The same model @tensorflow-models/mobilenet loads by default (version 2, alpha 1.0).
// TF Hub redirects to Google's storage; the storage address is tried first, TF Hub second.
const SOURCES = [
  "https://storage.googleapis.com/tfhub-tfjs-modules/google/imagenet/mobilenet_v2_100_224/classification/2/model.json",
  "https://tfhub.dev/google/imagenet/mobilenet_v2_100_224/classification/2/model.json?tfjs-format=file",
];
const out = path.resolve(process.argv[2] ?? path.join("web", "public", "models", NAME));
const BYTES = { float32: 4, int32: 4, bool: 1, uint8: 1, uint16: 2, float16: 2, int8: 1, int16: 2 };

function expectedGroupBytes(group) {
  let total = 0;
  for (const w of group.weights) {
    const n = w.shape.reduce((a, b) => a * b, 1);
    const dtype = w.quantization?.dtype ?? w.dtype;
    const size = BYTES[dtype];
    if (!size) throw new Error(`unknown dtype ${dtype} for ${w.name}`);
    total += n * size;
  }
  return total;
}

async function valid(dir) {
  try {
    const model = JSON.parse(await readFile(path.join(dir, "model.json"), "utf8"));
    if (!model.modelTopology || !Array.isArray(model.weightsManifest)) return false;
    for (const g of model.weightsManifest) {
      let have = 0;
      for (const p of g.paths) have += (await stat(path.join(dir, p))).size;
      if (have !== expectedGroupBytes(g)) return false;
    }
    return true;
  } catch { return false; }
}

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return { url: res.url, bytes: Buffer.from(await res.arrayBuffer()) };
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function download(source) {
  const first = await get(source);
  const model = JSON.parse(first.bytes.toString("utf8"));
  if (!model.modelTopology || !Array.isArray(model.weightsManifest)) throw new Error("model.json is not a TF.js graph model");
  const base = new URL(first.url);
  const query = base.search; // TF Hub needs ?tfjs-format=file on the weight files too
  await mkdir(out, { recursive: true });
  for (const g of model.weightsManifest) {
    for (const p of g.paths) {
      if (!/^[\w.-]+$/.test(p)) throw new Error(`unexpected weight path ${p}`);
      const u = new URL(p, base);
      if (!u.search) u.search = query;
      const { bytes } = await get(u.toString());
      await writeFile(path.join(out, p), bytes);
    }
  }
  await writeFile(path.join(out, "model.json"), first.bytes);
}

if (await valid(out)) {
  console.log(`image model already present in ${out}`);
} else {
  let lastError;
  for (const s of SOURCES) {
    try { await download(s); lastError = undefined; break; } catch (e) { lastError = e; console.warn(`failed from ${s}: ${e.message}`); }
  }
  if (lastError) { console.error(`::error::could not download the image model: ${lastError.message}`); process.exit(1); }
  if (!(await valid(out))) { console.error("::error::downloaded image model failed the size check"); process.exit(1); }
  console.log(`image model saved in ${out}`);
}
const model = JSON.parse(await readFile(path.join(out, "model.json"), "utf8"));
for (const f of ["model.json", ...model.weightsManifest.flatMap((g) => g.paths)]) {
  const b = await readFile(path.join(out, f));
  console.log(`${createHash("sha256").update(b).digest("hex")}  ${f} (${b.length} bytes)`);
}
