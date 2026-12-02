// The on-device model that turns a photo into a feature vector (MobileNet v2, 1280 numbers).
// Loaded only when first needed, then kept in memory. The model files ship with the app in
// /models/<IMAGE_MODEL>/ (fetched at build time by scripts/fetch_image_model.mjs), so recognising
// works offline; a build without them falls back to Google's copy of the same model when online.
import { IMAGE_MODEL, normalize } from "./image-match";
import { withBasePath } from "./base-path";

// The same files as the bundled copy (see scripts/fetch_image_model.mjs).
const REMOTE = "https://storage.googleapis.com/tfhub-tfjs-modules/google/imagenet/mobilenet_v2_100_224/classification/2/model.json";
/** The model's input side, in pixels. Photos are cropped square and drawn at this size. */
export const INPUT_SIZE = 224;

type Model = { infer: (img: HTMLCanvasElement, embedding: boolean) => { dataSync: () => ArrayLike<number>; dispose: () => void } };
let loading: Promise<Model> | null = null;

async function loadModel(): Promise<Model> {
  const tf = await import("@tensorflow/tfjs-core");
  await import("@tensorflow/tfjs-backend-cpu");
  await import("@tensorflow/tfjs-backend-webgl");
  // The phone's GPU when the WebView offers it, the processor otherwise (slower, same result).
  try { if (!(await tf.setBackend("webgl"))) await tf.setBackend("cpu"); } catch { await tf.setBackend("cpu"); }
  await tf.ready();
  const mobilenet = await import("@tensorflow-models/mobilenet");
  const local = withBasePath(`/models/${IMAGE_MODEL}/model.json`, process.env.NEXT_PUBLIC_BASE_PATH ?? "");
  try {
    // With a modelUrl the library assumes pixels in [-1, 1]; this model expects [0, 1].
    return (await mobilenet.load({ version: 2, alpha: 1.0, modelUrl: local, inputRange: [0, 1] })) as unknown as Model;
  } catch (e) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) throw e;
    return (await mobilenet.load({ version: 2, alpha: 1.0, modelUrl: REMOTE, inputRange: [0, 1] })) as unknown as Model;
  }
}

/** Loads the model once (a few seconds the first time). Rejects with an Arabic message. */
export function prepareImageModel(): Promise<Model> {
  if (!loading) {
    loading = loadModel().catch((e: unknown) => {
      loading = null;
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      throw new Error(offline
        ? "نموذج التعرّف غير موجود على هذا الجهاز بعد. اتصل بالإنترنت مرة واحدة ثم أعد المحاولة."
        : `تعذر تشغيل نموذج التعرّف بالصورة: ${e instanceof Error ? e.message : String(e)}`);
    });
  }
  return loading;
}

/** The feature vector of a square photo (already drawn at INPUT_SIZE), unit length. */
export async function embedPhoto(photo: HTMLCanvasElement): Promise<Float32Array> {
  const model = await prepareImageModel();
  const out = model.infer(photo, true);
  try { return normalize(out.dataSync()); } finally { out.dispose(); }
}
