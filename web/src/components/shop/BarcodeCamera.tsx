"use client";
// One barcode camera for the whole app. In the Android app it opens Google's native scanner; in a
// browser it reads the live camera with the built-in BarcodeDetector when the browser has one,
// and with the bundled ZXing decoder otherwise (Safari, Firefox, older Chrome).
import { useBackLayer } from "@/lib/use-back-layer";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Flashlight, X } from "lucide-react";
import { brightness, cleanCode, createReadGuard, DARK_BELOW, pickRead, type Read } from "@/lib/barcode";
import { isNativeApp, scanNative } from "@/lib/scanner";
import { useTr } from "@/components/premium/i18n";

type Detector = { detect: (src: HTMLVideoElement) => Promise<Read[]> };
type DetectorClass = { new (opts?: { formats: string[] }): Detector; getSupportedFormats?: () => Promise<string[]> };

// Full HD for the phone's built-in detector: a small barcode keeps enough pixels from a comfortable
// distance. The bundled ZXing decoder runs on the main thread, so it reads a 720p picture instead:
// at 1080p every attempt blocked the screen and made weaker phones freeze.
const CAMERA = { video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false } as const;
const CAMERA_ZXING = { video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false } as const;
/** Pause between two reads: fast enough to feel instant, light enough to keep the screen smooth. */
const READ_EVERY_MS = 90;
// Only the codes shops use: fewer formats to try means a faster answer on every frame.
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93", "itf", "codabar", "qr_code", "data_matrix"];

type Caps = MediaTrackCapabilities & { focusMode?: string[]; zoom?: { min: number; max: number }; torch?: boolean };

/** Continuous autofocus and a slight zoom where the phone allows: the code is sharp without holding it close. */
async function tuneTrack(stream: MediaStream): Promise<MediaStreamTrack | null> {
  const track = stream.getVideoTracks()[0];
  if (!track?.getCapabilities) return track ?? null;
  const caps = track.getCapabilities() as Caps;
  const advanced: Record<string, unknown>[] = [];
  if (caps.focusMode?.includes("continuous")) advanced.push({ focusMode: "continuous" });
  if (caps.zoom && caps.zoom.max >= 1.5) advanced.push({ zoom: Math.min(caps.zoom.max, Math.max(caps.zoom.min, 1.8)) });
  for (const c of advanced) await track.applyConstraints({ advanced: [c] } as MediaTrackConstraints).catch(() => undefined);
  return track;
}

function WebCamera({ onCode, onClose, onError }: { onCode: (code: string) => void; onClose: () => void; onError: (msg: string) => void }) {
  const tr = useTr();
  useBackLayer(true, onClose);
  const video = useRef<HTMLVideoElement | null>(null);
  const track = useRef<MediaStreamTrack | null>(null);
  const [torch, setTorch] = useState<boolean | null>(null);
  const [dark, setDark] = useState(false);
  const setLight = useCallback((on: boolean) => {
    void track.current?.applyConstraints({ advanced: [{ torch: on } as Record<string, unknown>] } as MediaTrackConstraints).then(() => setTorch(on)).catch(() => setTorch(null));
  }, []);
  const handlers = useRef({ onCode, onError, tr });
  useEffect(() => { handlers.current = { onCode, onError, tr }; }, [onCode, onError, tr]);

  useEffect(() => {
    let stop = false;
    let stream: MediaStream | null = null;
    let zxingStop: (() => void) | null = null;
    const guard = createReadGuard();
    // Dim shop: after a second and a half without a read the torch comes on by itself, once.
    const canvas = document.createElement("canvas");
    canvas.width = 32; canvas.height = 18;
    let darkTicks = 0;
    let lit = false;
    const lightCheck = window.setInterval(() => {
      const el = video.current;
      const g = canvas.getContext("2d", { willReadFrequently: true });
      if (stop || !g || !el || el.readyState < 2 || !el.videoWidth) return;
      try {
        g.drawImage(el, 0, 0, 32, 18);
        const isDark = brightness(g.getImageData(0, 0, 32, 18).data) < DARK_BELOW;
        darkTicks = isDark ? darkTicks + 1 : 0;
        if (!lit) setDark(isDark && darkTicks >= 2);
        const t = track.current;
        if (darkTicks >= 3 && !lit && t?.getCapabilities && (t.getCapabilities() as Caps).torch) { lit = true; setDark(false); setLight(true); }
      } catch { /* the picture cannot be read: no hint */ }
    }, 500);
    const done = (code: string) => { if (!stop) { stop = true; navigator.vibrate?.(60); handlers.current.onCode(cleanCode(code)); } };
    (async () => {
      try {
        const el = video.current;
        if (!el) return;
        const Native = (window as unknown as { BarcodeDetector?: DetectorClass }).BarcodeDetector;
        if (Native) {
          stream = await navigator.mediaDevices.getUserMedia(CAMERA);
          if (stop) { stream.getTracks().forEach((t) => t.stop()); return; }
          el.srcObject = stream;
          await el.play();
          const t = await tuneTrack(stream);
          track.current = t;
          if (!stop && t?.getCapabilities && (t.getCapabilities() as Caps).torch) setTorch(false);
          const supported = await Native.getSupportedFormats?.().catch(() => [] as string[]) ?? [];
          const formats = FORMATS.filter((f) => supported.includes(f));
          const detector = formats.length ? new Native({ formats }) : new Native();
          // About ten reads a second (not every frame): as quick to answer, far lighter on the phone.
          const tick = async () => {
            if (stop) return;
            const found = await detector.detect(el).catch(() => []);
            const read = pickRead(found, el.videoWidth, el.videoHeight);
            const code = read?.rawValue ? guard(read.rawValue, read.format) : null;
            if (code) done(code); else window.setTimeout(() => requestAnimationFrame(() => void tick()), READ_EVERY_MS);
          };
          void tick();
          return;
        }
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        const { BarcodeFormat, DecodeHintType } = await import("@zxing/library");
        const hints = new Map<number, unknown>([
          [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
            BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.ITF, BarcodeFormat.QR_CODE]],
          [DecodeHintType.TRY_HARDER, true],
        ]);
        const reader = new BrowserMultiFormatReader(hints as never, { delayBetweenScanAttempts: 150, delayBetweenScanSuccess: 300 });
        const controls = await reader.decodeFromConstraints(CAMERA_ZXING, el, (result) => {
          const code = result ? guard(result.getText(), BarcodeFormat[result.getBarcodeFormat()]) : null;
          if (code) done(code);
        });
        zxingStop = () => controls.stop();
        if (stop) { zxingStop(); return; }
        const src = el.srcObject instanceof MediaStream ? el.srcObject : null;
        if (src) {
          const t = await tuneTrack(src);
          track.current = t;
          if (!stop && t?.getCapabilities && (t.getCapabilities() as Caps).torch) setTorch(false);
        }
      } catch {
        if (!stop) handlers.current.onError(handlers.current.tr("تعذر فتح الكاميرا. اسمح للتطبيق باستخدامها، أو اكتب رقم الباركود.", "Couldn't open the camera. Allow camera access, or type the barcode number."));
      }
    })();
    return () => { stop = true; window.clearInterval(lightCheck); zxingStop?.(); stream?.getTracks().forEach((t) => t.stop()); track.current = null; };
  }, [setLight]);

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black" role="dialog" aria-label={tr("مسح الباركود", "Scan barcode")}>
      <video ref={video} className="h-full w-full object-cover" playsInline muted autoPlay />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="h-44 w-72 max-w-[80vw] rounded-3xl border-4 border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
      </div>
      <p className="absolute inset-x-0 top-[max(env(safe-area-inset-top),16px)] px-6 text-center text-sm font-semibold text-white">{tr("وجّه الكاميرا نحو الباركود", "Point the camera at the barcode")}</p>
      {torch !== null && (
        <button type="button" aria-pressed={torch} aria-label={tr("الكشّاف", "Torch")}
          onClick={() => setLight(!torch)}
          className={`absolute bottom-[max(env(safe-area-inset-bottom),28px)] end-6 flex h-14 w-14 items-center justify-center rounded-full ${torch ? "bg-yellow-300 text-black" : "bg-white/25 text-white"}`}>
          <Flashlight className="h-6 w-6" />
        </button>
      )}
      <p className="absolute inset-x-0 bottom-[calc(max(env(safe-area-inset-bottom),24px)+76px)] px-6 text-center text-xs text-white/80">{dark ? tr("الإضاءة ضعيفة: قرّب القطعة من الضوء.", "It is dark: bring the item closer to a light.")
        : tr("إن لم يقرأ: أبعد الهاتف قليلاً حتى يصبح الباركود واضحاً.", "If it doesn't read: move the phone a little farther until the barcode is sharp.")}</p>
      <button type="button" onClick={onClose} className="absolute bottom-[max(env(safe-area-inset-bottom),24px)] left-1/2 flex h-16 w-16 -translate-x-1/2 items-center justify-center rounded-full bg-white/90 text-black" aria-label={tr("إغلاق", "Close")}>
        <X className="h-7 w-7" />
      </button>
    </div>
  );
}

/**
 * Hook: `scan()` opens the right camera and resolves with the code, or null when closed.
 * Render `camera` somewhere in the component tree (it is null while not scanning in a browser).
 */
export function useBarcodeScan(onError: (msg: string) => void): { scan: () => Promise<string | null>; camera: React.ReactNode } {
  const [open, setOpen] = useState(false);
  const resolver = useRef<((v: string | null) => void) | null>(null);
  const finish = useCallback((v: string | null) => { setOpen(false); resolver.current?.(v); resolver.current = null; }, []);

  const scan = useCallback(async (): Promise<string | null> => {
    if (isNativeApp()) {
      try { return await scanNative(); } catch (e) { onError(e instanceof Error ? e.message : String(e)); return null; }
    }
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      onError("الكاميرا غير متاحة في هذا المتصفح. اكتب رقم الباركود.");
      return null;
    }
    resolver.current?.(null);
    return new Promise<string | null>((resolve) => { resolver.current = resolve; setOpen(true); });
  }, [onError]);

  // Rendered on <body>: a parent sheet with a transform would otherwise trap the full-screen camera.
  const camera = open && typeof document !== "undefined"
    ? createPortal(<WebCamera onCode={(c) => finish(c)} onClose={() => finish(null)} onError={(m) => { onError(m); finish(null); }} />, document.body)
    : null;
  return { scan, camera };
}
