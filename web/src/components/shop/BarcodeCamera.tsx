"use client";
// One barcode camera for the whole app. In the Android app it opens Google's native scanner; in a
// browser it reads the live camera with the built-in BarcodeDetector when the browser has one,
// and with the bundled ZXing decoder otherwise (Safari, Firefox, older Chrome).
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { isNativeApp, scanNative } from "@/lib/scanner";
import { useTr } from "@/components/premium/i18n";

type Detector = { detect: (src: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>> };

const CAMERA = { video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false } as const;

function WebCamera({ onCode, onClose, onError }: { onCode: (code: string) => void; onClose: () => void; onError: (msg: string) => void }) {
  const tr = useTr();
  const video = useRef<HTMLVideoElement | null>(null);
  const handlers = useRef({ onCode, onError, tr });
  useEffect(() => { handlers.current = { onCode, onError, tr }; }, [onCode, onError, tr]);

  useEffect(() => {
    let stop = false;
    let stream: MediaStream | null = null;
    let zxingStop: (() => void) | null = null;
    const done = (code: string) => { if (!stop) { stop = true; navigator.vibrate?.(60); handlers.current.onCode(code.trim()); } };
    (async () => {
      try {
        const el = video.current;
        if (!el) return;
        const Native = (window as unknown as { BarcodeDetector?: new () => Detector }).BarcodeDetector;
        if (Native) {
          stream = await navigator.mediaDevices.getUserMedia(CAMERA);
          if (stop) return;
          el.srcObject = stream;
          await el.play();
          const detector = new Native();
          // Read every animation frame: answers as soon as a code is in view.
          const tick = async () => {
            if (stop) return;
            const found = await detector.detect(el).catch(() => []);
            const code = found.find((f) => f.rawValue?.trim())?.rawValue;
            if (code) done(code); else requestAnimationFrame(() => void tick());
          };
          void tick();
          return;
        }
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        const reader = new BrowserMultiFormatReader(undefined, { delayBetweenScanAttempts: 60, delayBetweenScanSuccess: 300 });
        const controls = await reader.decodeFromConstraints(CAMERA, el, (result) => { if (result) done(result.getText()); });
        zxingStop = () => controls.stop();
        if (stop) zxingStop();
      } catch {
        if (!stop) handlers.current.onError(handlers.current.tr("تعذر فتح الكاميرا. اسمح للتطبيق باستخدامها، أو اكتب رقم الباركود.", "Couldn't open the camera. Allow camera access, or type the barcode number."));
      }
    })();
    return () => { stop = true; zxingStop?.(); stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black" role="dialog" aria-label={tr("مسح الباركود", "Scan barcode")}>
      <video ref={video} className="h-full w-full object-cover" playsInline muted autoPlay />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="h-44 w-72 max-w-[80vw] rounded-3xl border-4 border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
      </div>
      <p className="absolute inset-x-0 top-[max(env(safe-area-inset-top),16px)] px-6 text-center text-sm font-semibold text-white">{tr("وجّه الكاميرا نحو الباركود", "Point the camera at the barcode")}</p>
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
