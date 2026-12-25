// The on-device model that turns a photo into a feature vector (MobileNetV2, 1280 numbers).
// Loaded only when first needed, then kept in memory. The model files ship inside the app in
// /models/<IMAGE_FILES>/ (4.4 MB, built by scripts/build_image_model.py from the original
// MobileNetV2 weights), so recognising works offline and never depends on an outside server.
import { COLOUR_CUT, colourPrint, CUTS, IMAGE_FILES, photoVector } from "./image-match";
import { withBasePath } from "./base-path";

/** The model's input side, in pixels. */
const INPUT_SIZE = 224;
/** The side a photo is taken at, so the closer cuts of it stay sharp. */
export const PHOTO_SIZE = 448;

type Tensor = { dataSync: () => ArrayLike<number>; dispose: () => void };
type Model = { infer: (img: HTMLCanvasElement) => Tensor };
let loading: Promise<Model> | null = null;

async function loadModel(): Promise<Model> {
  const tf = await import("@tensorflow/tfjs-core");
  await import("@tensorflow/tfjs-backend-cpu");
  await import("@tensorflow/tfjs-backend-webgl");
  // The phone's GPU when the WebView offers it, the processor otherwise (slower, same result).
  try { if (!(await tf.setBackend("webgl"))) await tf.setBackend("cpu"); } catch { await tf.setBackend("cpu"); }
  await tf.ready();
  const { loadGraphModel } = await import("@tensorflow/tfjs-converter");
  const url = withBasePath(`/models/${IMAGE_FILES}/model.json`, process.env.NEXT_PUBLIC_BASE_PATH ?? "");
  const graph = await loadGraphModel(url);
  return {
    // Pixels in [0, 1]; the model itself maps them to the [-1, 1] range MobileNetV2 expects.
    infer: (img) => tf.tidy(() => {
      const x = tf.div(tf.cast(tf.browser.fromPixels(img), "float32"), 255);
      return graph.execute(tf.expandDims(x, 0)) as import("@tensorflow/tfjs-core").Tensor;
    }),
  };
}

/** Loads the model once (a few seconds the first time). Rejects with an Arabic message. */
export function prepareImageModel(): Promise<Model> {
  if (!loading) {
    loading = loadModel().catch((e: unknown) => {
      loading = null;
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      throw new Error(offline
        ? "نموذج التعرّف غير محفوظ على هذا الجهاز بعد. استخدم التعرّف بالصورة مرة واحدة مع الإنترنت، فيُحفظ ويعمل بعدها دونه."
        : `تعذر تشغيل نموذج التعرّف بالصورة: ${e instanceof Error ? e.message : String(e)}`);
    });
  }
  return loading;
}

/** The middle of a square photo, `share` of its side, at the model's size. */
function cut(photo: HTMLCanvasElement, share: number): HTMLCanvasElement {
  const c = document.createElement("canvas"), side = photo.width * share, at = (photo.width - side) / 2;
  c.width = INPUT_SIZE; c.height = INPUT_SIZE;
  const g = c.getContext("2d", { willReadFrequently: true });
  if (g) { g.imageSmoothingQuality = "high"; g.drawImage(photo, at, at, side, side, 0, 0, INPUT_SIZE, INPUT_SIZE); }
  return c;
}

/** The feature vector of a square photo, unit length. */
export async function embedPhoto(photo: HTMLCanvasElement): Promise<Float32Array> {
  const model = await prepareImageModel();
  const cuts = CUTS.map((s) => cut(photo, s));
  const seen = cuts.map((c) => { const out = model.infer(c); try { return Float32Array.from(out.dataSync()); } finally { out.dispose(); } });
  const g = cuts[COLOUR_CUT].getContext("2d");
  return photoVector(seen, colourPrint(g ? g.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data : []));
}
