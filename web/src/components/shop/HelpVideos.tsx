"use client";
// Short lessons (public/help), shown in the start guide and under Support. They ship with the app.
import { Play } from "lucide-react";
import { useTr } from "@/components/premium/i18n";
import { withBasePath } from "@/lib/base-path";
import type { StartStep } from "@/lib/start-guide";
import { Sheet } from "./ShopScreens";

export type HelpVideo = { id: StartStep; file: string; ar: string; en: string; seconds: number };
export const HELP_VIDEOS: HelpVideo[] = [
  { id: "item", file: "add-item", ar: "كيف تضيف أول صنف", en: "Add your first item", seconds: 21 },
  { id: "sale", file: "first-sale", ar: "كيف تسجّل أول بيع", en: "Record your first sale", seconds: 18 },
  { id: "debt", file: "debt-link", ar: "سجّل ديناً وأرسل رابطه", en: "Record a debt and send its link", seconds: 26 },
];
const src = (v: HelpVideo, ext: string) => withBasePath(`/help/${v.file}.${ext}`, process.env.NEXT_PUBLIC_BASE_PATH ?? "");

export function HelpVideoSheet({ video, onClose, action }: { video: HelpVideo; onClose: () => void; action?: { label: string; run: () => void } }) {
  const tr = useTr();
  return (
    <Sheet title={tr(video.ar, video.en)} onClose={onClose}>
      {/* The words are on the picture itself, in Arabic; there is no speech to caption. */}
      <video className="mx-auto block max-h-[64dvh] w-auto max-w-full rounded-2xl bg-black" style={{ aspectRatio: "9 / 16" }}
        src={src(video, "mp4")} poster={src(video, "jpg")} controls autoPlay playsInline preload="metadata" aria-label={tr(video.ar, video.en)} />
      {action && <button type="button" onClick={action.run} className="btn btn-primary mt-3 w-full !min-h-12 text-base">{action.label}</button>}
    </Sheet>
  );
}

export function HelpVideoList({ onPick }: { onPick: (v: HelpVideo) => void }) {
  const tr = useTr();
  return (
    <section className="p-card mb-3 p-3" aria-label={tr("فيديوهات قصيرة تشرح التطبيق", "Short videos that explain the app")}>
      <h2 className="mb-2 px-1 text-[15px] font-bold">{tr("شاهد وتعلّم", "Watch and learn")}</h2>
      <ul className="grid grid-cols-3 gap-2">
        {HELP_VIDEOS.map((v) => (
          <li key={v.id} className="min-w-0">
            <button type="button" onClick={() => onPick(v)} className="block w-full text-start">
              <span className="relative block overflow-hidden rounded-xl bg-[var(--p-royal)]" style={{ aspectRatio: "9 / 12" }}>
                {/* eslint-disable-next-line @next/next/no-img-element -- a static export has no image server */}
                <img src={src(v, "jpg")} alt="" loading="lazy" className="h-full w-full object-cover" />
                <span className="absolute inset-x-0 top-2 grid place-items-center"><span className="grid h-9 w-9 place-items-center rounded-full bg-black/55 text-white"><Play className="h-4 w-4 fill-current" aria-hidden /></span></span>
                <span className="num absolute bottom-1 end-1 rounded-md bg-black/65 px-1.5 text-[11px] font-bold text-white" dir="ltr">0:{String(v.seconds).padStart(2, "0")}</span>
              </span>
              <span className="mt-1.5 block text-[13px] font-semibold leading-snug">{tr(v.ar, v.en)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
