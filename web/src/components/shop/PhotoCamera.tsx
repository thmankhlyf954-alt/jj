"use client";
// Taking photos of an item for recognition. A full-screen camera with a square frame and a
// shutter; each photo is the square inside the frame, drawn at the model's input size. Where the
// live camera is not available, the phone's own camera app is used through a file input.
import { useBackLayer } from "@/lib/use-back-layer";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Camera, X } from "lucide-react";
import { useTr } from "@/components/premium/i18n";
import { INPUT_SIZE } from "@/lib/image-embed";

const CAMERA = { video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false } as const;
/** The frame's side as a share of the screen's shorter side. */
const FRAME = 0.78;

function squareCanvas(src: CanvasImageSource, sx: number, sy: number, side: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = INPUT_SIZE; c.height = INPUT_SIZE;
  const g = c.getContext("2d");
  if (g) { g.imageSmoothingQuality = "high"; g.drawImage(src, sx, sy, side, side, 0, 0, INPUT_SIZE, INPUT_SIZE); }
  return c;
}

/** The square of the video under the on-screen frame (the video fills the screen, cropped). */
function grabFrame(video: HTMLVideoElement): HTMLCanvasElement | null {
  const vw = video.videoWidth, vh = video.videoHeight;
  const ew = video.clientWidth, eh = video.clientHeight;
  if (!vw || !vh || !ew || !eh) return null;
  const s = Math.max(ew / vw, eh / vh); // object-cover scale
  const side = Math.min(vw, vh, (Math.min(ew, eh) * FRAME) / s);
  return squareCanvas(video, (vw - side) / 2, (vh - side) / 2, side);
}

async function fileToSquare(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const side = Math.min(img.naturalWidth, img.naturalHeight) * 0.9;
    return squareCanvas(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side);
  } finally { URL.revokeObjectURL(url); }
}

function LiveCamera({ count, title, hint, onDone, onClose, onFail }: {
  count: number; title: string; hint: string;
  onDone: (shots: HTMLCanvasElement[]) => void; onClose: () => void; onFail: () => void;
}) {
  const tr = useTr();
  useBackLayer(true, onClose);
  const video = useRef<HTMLVideoElement | null>(null);
  const [shots, setShots] = useState<HTMLCanvasElement[]>([]);
  const [ready, setReady] = useState(false);
  const failRef = useRef(onFail);
  useEffect(() => { failRef.current = onFail; }, [onFail]);

  useEffect(() => {
    let stop = false;
    let stream: MediaStream | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia(CAMERA);
        // Closed while the camera was starting: turn it off again.
        if (stop || !video.current) { stream.getTracks().forEach((t) => t.stop()); return; }
        video.current.srcObject = stream;
        await video.current.play();
        if (!stop) setReady(true);
      } catch { if (!stop) failRef.current(); }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);

  function shoot() {
    const el = video.current;
    const shot = el && grabFrame(el);
    if (!shot) return;
    navigator.vibrate?.(30);
    const next = [...shots, shot];
    setShots(next);
    if (next.length >= count) onDone(next);
  }

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black" role="dialog" aria-label={title}>
      <video ref={video} className="h-full w-full object-cover" playsInline muted autoPlay />
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <div className="aspect-square rounded-3xl border-4 border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" style={{ width: `${FRAME * 100}vmin` }} />
      </div>
      <div className="absolute inset-x-0 top-[max(env(safe-area-inset-top),16px)] px-6 text-center text-white">
        <p className="text-base font-bold">{title}</p>
        <p className="mt-1 text-sm text-white/85">{hint}</p>
        {count > 1 && <p className="mt-2 text-sm font-semibold">{tr("صورة", "Photo")}<span className="num mx-1.5" dir="ltr">{Math.min(shots.length + 1, count)}/{count}</span></p>}
      </div>
      <div className="absolute inset-x-0 bottom-[max(env(safe-area-inset-bottom),24px)] flex items-center justify-center gap-8">
        <button type="button" onClick={onClose} className="flex h-14 w-14 items-center justify-center rounded-full bg-white/25 text-white" aria-label={tr("إغلاق", "Close")}>
          <X className="h-6 w-6" />
        </button>
        <button type="button" onClick={shoot} disabled={!ready} className="flex h-20 w-20 items-center justify-center rounded-full border-4 border-white bg-white/90 text-black disabled:opacity-50" aria-label={tr("التقط الصورة", "Take photo")}>
          <Camera className="h-8 w-8" />
        </button>
        <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-xl bg-white/15">
          {/* A canvas snapshot (data: URL); next/image does not apply to it in a static export. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {shots.length > 0 && <img src={shots[shots.length - 1].toDataURL("image/jpeg", 0.7)} alt="" className="h-full w-full object-cover" />}
        </div>
      </div>
    </div>
  );
}

type Request = { count: number; title: string; hint: string; resolve: (v: HTMLCanvasElement[] | null) => void };

/**
 * Hook: `take(count, title, hint)` opens the camera and resolves with `count` square photos, or
 * null when closed. Render `camera` somewhere in the tree.
 */
export function usePhotoCapture(onError: (msg: string) => void): {
  take: (count: number, title: string, hint: string) => Promise<HTMLCanvasElement[] | null>;
  camera: React.ReactNode;
} {
  const tr = useTr();
  const [req, setReq] = useState<Request | null>(null);
  const [live, setLive] = useState(true);
  const fileShots = useRef<HTMLCanvasElement[]>([]);
  const [shotsTaken, setShotsTaken] = useState(0);

  const finish = useCallback((v: HTMLCanvasElement[] | null) => {
    setReq((r) => { r?.resolve(v); return null; });
    fileShots.current = [];
    setShotsTaken(0);
  }, []);

  const take = useCallback((count: number, title: string, hint: string) => new Promise<HTMLCanvasElement[] | null>((resolve) => {
    const canLive = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
    setLive(canLive);
    fileShots.current = [];
    setShotsTaken(0);
    setReq((old) => { old?.resolve(null); return { count, title, hint, resolve }; });
  }), []);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !req) return;
    try {
      fileShots.current = [...fileShots.current, await fileToSquare(file)];
      setShotsTaken(fileShots.current.length);
      if (fileShots.current.length >= req.count) finish(fileShots.current);
    } catch {
      onError(tr("تعذر قراءة الصورة. أعد التصوير.", "Couldn't read the photo. Take it again."));
      finish(null);
    }
  }

  // Without the live camera: one tap per photo opens the phone's camera app (a tap is required,
  // browsers refuse to open it from code).
  const fileView = req && !live && typeof document !== "undefined"
    ? createPortal(
      <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-4" role="dialog" aria-label={req.title}>
        <div className="w-full max-w-md rounded-3xl bg-white p-5 text-center text-[var(--ink,#111)]">
          <p className="text-base font-bold">{req.title}</p>
          <p className="mt-1 text-sm text-[var(--muted,#667)]">{req.hint}</p>
          {req.count > 1 && <p className="mt-2 text-sm font-semibold">{tr("صورة", "Photo")}<span className="num mx-1.5" dir="ltr">{Math.min(shotsTaken + 1, req.count)}/{req.count}</span></p>}
          <label className="btn btn-primary mt-4 flex w-full cursor-pointer items-center justify-center gap-2 !min-h-12">
            <Camera className="h-5 w-5" />{tr("صوّر", "Take photo")}
            <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void onFile(e)} />
          </label>
          <button type="button" onClick={() => finish(null)} className="btn btn-soft mt-2 w-full">{tr("إلغاء", "Cancel")}</button>
        </div>
      </div>,
      document.body)
    : null;
  const liveView = req && live && typeof document !== "undefined"
    ? createPortal(
      <LiveCamera count={req.count} title={req.title} hint={req.hint} onDone={finish} onClose={() => finish(null)} onFail={() => setLive(false)} />,
      document.body)
    : null;
  return { take, camera: <>{fileView}{liveView}</> };
}
