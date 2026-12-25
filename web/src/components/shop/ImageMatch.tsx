"use client";
// Recognising an item from a photo, on the phone.
//  * ItemPhotos (inside the item sheet): photograph an item 3 times; only the feature vectors are saved.
//  * useImageMatch (in the sale screen): one photo → the 3 closest items; the seller picks one.
//    Nothing is ever added to a sale without that tap.
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import type { ShopContext, ShopProduct } from "@/lib/shop";
import { confidence, meanVector, rankMatches, withPhoto, type ImageMatch, type ImagePrint } from "@/lib/image-match";
import { embedPhoto, prepareImageModel } from "@/lib/image-embed";
import { clearItemPrints, countItemPrints, loadImagePrints, saveItemPrints } from "@/lib/image-prints";
import { usePhotoCapture } from "./PhotoCamera";
import { Sheet, type Notify } from "./ShopScreens";
import { DualPrice } from "@/components/premium/fx";
import { useTr, type Tr } from "@/components/premium/i18n";

const PHOTOS_PER_ITEM = 3;
/** Above this, another item looks the same to the model: warn when saving. */
const LOOKALIKE = 0.93;
const errText = (e: unknown, tr: Tr) => (e instanceof Error ? e.message : tr("حدث خطأ", "Something went wrong"));

function LimitsNote() {
  const tr = useTr();
  return (
    <p className="flex items-start gap-2 rounded-xl bg-[var(--p-gold-soft,#FFF6E0)] p-2.5 text-xs leading-5 text-[#9a6b0b]">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{tr(
        "التعرّف بالصورة تقريبي: القطع المتشابهة جداً (مثل مقاسين من نفس الشكل) قد تختلط، فتأكد من الاسم قبل البيع.",
        "Photo recognition is approximate: near-identical parts (two sizes of the same shape) can be confused, so check the name before selling.",
      )}</span>
    </p>
  );
}

/** Photos of one saved item, for recognising it later. */
export function ItemPhotos({ ctx, notify, productId, nameOf }: {
  ctx: ShopContext; notify: Notify; productId: string; nameOf: (id: string) => string | undefined;
}) {
  const tr = useTr();
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState("");
  const { take, camera } = usePhotoCapture((m) => notify("err", m));
  useEffect(() => {
    let live = true;
    void countItemPrints(supabase, ctx, productId).then((n) => { if (live) setCount(n); });
    return () => { live = false; };
  }, [ctx, productId]);

  async function shoot() {
    // Start loading the model while the seller takes the photos.
    const model = prepareImageModel();
    model.catch(() => undefined);
    const shots = await take(PHOTOS_PER_ITEM,
      tr("صوّر القطعة 3 مرات", "Photograph the item 3 times"),
      tr("القطعة وحدها داخل المربع، وغيّر الزاوية قليلاً بين الصور.", "Only the item inside the square; turn it a little between photos."));
    if (!shots) return;
    setBusy(tr("جارِ تجهيز البصمات…", "Preparing…"));
    try {
      await model;
      const vectors: Float32Array[] = [];
      for (const s of shots) vectors.push(await embedPhoto(s));
      await saveItemPrints(supabase, ctx, productId, vectors);
      setCount(vectors.length);
      // Honest warning when another item already looks the same.
      const { prints } = await loadImagePrints(supabase, ctx);
      const [twin] = rankMatches(meanVector(vectors), prints.filter((p) => p.productId !== productId), 1);
      const twinName = twin && twin.score >= LOOKALIKE ? nameOf(twin.productId) : undefined;
      if (twinName) notify("err", tr(`حُفظت الصور، لكن القطعة تشبه «${twinName}» كثيراً وقد يخلط التطبيق بينهما.`, `Photos saved, but this item looks a lot like "${twinName}"; the app may confuse them.`));
      else notify("ok", tr("حُفظت صور القطعة. يمكنك الآن التعرّف عليها بالكاميرا عند البيع.", "Item photos saved. You can now recognise it with the camera when selling."));
    } catch (e) { notify("err", errText(e, tr)); }
    setBusy("");
  }

  async function clear() {
    setBusy(tr("جارِ الحذف…", "Removing…"));
    try { await clearItemPrints(supabase, ctx, productId); setCount(0); notify("ok", tr("حُذفت صور القطعة.", "Item photos removed.")); }
    catch (e) { notify("err", errText(e, tr)); }
    setBusy("");
  }

  return (
    <div className="tile min-w-0 space-y-2 p-3">
      {camera}
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="block font-semibold">{tr("التعرّف بالصورة", "Recognise by photo")}</span>
          <span className="text-xs text-[var(--muted)]">
            {count === null ? "…" : count > 0
              ? <>{tr("صور محفوظة:", "Saved photos:")}<span className="num mx-1.5" dir="ltr">{count}</span></>
              : tr("لقطع بلا باركود: صوّرها مرة واحدة.", "For items without a barcode: photograph once.")}
          </span>
        </span>
        <span className="flex shrink-0 gap-1.5">
          {!!count && (
            <button type="button" onClick={() => void clear()} disabled={!!busy} className="btn btn-soft !px-3" aria-label={tr("حذف صور القطعة", "Remove item photos")}><Trash2 className="h-4 w-4" /></button>
          )}
          <button type="button" onClick={() => void shoot()} disabled={!!busy} className="btn btn-soft gap-1.5 !px-3">
            <Camera className="h-4 w-4" />{count ? tr("أعد التصوير", "Retake") : tr("صوّر القطعة", "Photograph")}
          </button>
        </span>
      </div>
      {busy && <p className="text-xs text-[var(--muted)]">{busy}</p>}
      {!!count && <LimitsNote />}
    </div>
  );
}

type Result = { state: "working" }
  // `photo`: what was seen, kept until the seller says which item it is.
  | { state: "done"; photo: Float32Array; matches: ImageMatch[]; offline: boolean; pick: boolean };

/**
 * The sale screen's "recognise by photo": `start()` takes one photo and opens a sheet with the
 * closest items; `onPick` is called only when the seller taps one.
 */
export function useImageMatch({ ctx, notify, products, priceOf, onPick }: {
  ctx: ShopContext; notify: Notify; products: ShopProduct[]; priceOf: (p: ShopProduct) => bigint; onPick: (p: ShopProduct) => void;
}): { start: () => Promise<void>; view: React.ReactNode; learn: (soldIds: string[]) => void } {
  const tr = useTr();
  const { take, camera } = usePhotoCapture((m) => notify("err", m));
  const [result, setResult] = useState<Result | null>(null);
  const [find, setFind] = useState("");
  const prints = useRef<{ list: ImagePrint[]; offline: boolean } | null>(null);
  const teaching = useRef<Promise<unknown>>(Promise.resolve());
  /** Photos whose item the seller named, remembered once that item is really sold (a wrong tap teaches nothing). */
  const named = useRef<Array<{ id: string; photo: Float32Array }>>([]);
  const mayTeach = ["owner", "admin", "accountant"].includes(ctx.role);
  const byId = new Map(products.map((p) => [p.id, p]));

  const start = useCallback(async () => {
    const model = prepareImageModel();
    model.catch(() => undefined);
    const loading = prints.current ? Promise.resolve(prints.current) : teaching.current.then(() => loadImagePrints(supabase, ctx)).then((r) => ({ list: r.prints, offline: r.fromPhone }));
    const shots = await take(1, tr("صوّر القطعة", "Photograph the item"), tr("القطعة وحدها داخل المربع، على خلفية بسيطة.", "Only the item inside the square, on a plain background."));
    if (!shots) return;
    setResult({ state: "working" });
    try {
      const saved = await loading;
      // Keep only a fresh, non-empty answer; otherwise ask again next time (back online, new photos).
      prints.current = saved.offline || !saved.list.length ? null : saved;
      await model;
      const q = await embedPhoto(shots[0]);
      const allowed = new Set(products.map((p) => p.id));
      const matches = rankMatches(q, saved.list, 3, allowed);
      setFind("");
      setResult({ state: "done", photo: q, matches, offline: saved.offline, pick: !matches.length });
    } catch (e) { setResult(null); notify("err", errText(e, tr)); }
  }, [ctx, notify, products, take, tr]);

  const close = () => setResult(null);
  /** The seller said what it is: the item is added, and its photo is remembered so the next time is easier. */
  const choose = (p: ShopProduct) => {
    const r = result;
    onPick(p); close();
    if (r?.state !== "done" || !mayTeach || r.offline) return;
    named.current = [...named.current.slice(-9), { id: p.id, photo: r.photo }];
  };
  const learn = useCallback((soldIds: string[]) => {
    const sure = named.current.filter((x) => soldIds.includes(x.id));
    named.current = [];
    if (!sure.length) return;
    teaching.current = (async () => {
      for (const t of sure) {
        // The photos as they are now: another phone may have added some.
        const now = await loadImagePrints(supabase, ctx);
        if (now.fromPhone) return;
        await saveItemPrints(supabase, ctx, t.id, withPhoto(now.prints.filter((x) => x.productId === t.id).map((x) => x.vec), t.photo));
      }
    })().catch(() => { /* a help only: the sale never waits for it */ }).finally(() => { prints.current = null; });
  }, [ctx]);
  let body: React.ReactNode = null;
  if (result?.state === "working") body = <p className="py-6 text-center text-[var(--muted)]">{tr("جارِ التعرّف على القطعة…", "Recognising the item…")}</p>;
  else if (result?.state === "done" && result.pick) {
    const t = find.trim().toLowerCase();
    const list = products.filter((p) => !t || p.name.toLowerCase().includes(t)).slice(0, 30);
    body = (
      <div className="space-y-2">
        <p className="text-sm leading-6 text-[var(--muted)]">{mayTeach && !result.offline
          ? tr("لم أعرفها بعد. اختر اسمها مرة واحدة، وأتذكّر شكلها للمرة القادمة.", "Not known yet. Choose its name once, and its look is remembered.")
          : tr("لم أعرفها. اختر اسمها من القائمة.", "Not known. Choose its name from the list.")}</p>
        <input className="field !min-h-12" value={find} onChange={(e) => setFind(e.target.value)} placeholder={tr("ابحث عن الصنف", "Search items")} aria-label={tr("ابحث عن الصنف", "Search items")} />
        {list.length ? (
          <ul className="tile max-h-[45dvh] divide-y divide-[var(--line)] overflow-y-auto">
            {list.map((p) => <li key={p.id}><button type="button" onClick={() => choose(p)} className="flex min-h-12 w-full min-w-0 items-center gap-3 px-4 py-2 text-start font-semibold"><span className="min-w-0 flex-1 truncate">{p.name}</span></button></li>)}
          </ul>
        ) : <p className="py-3 text-center text-[var(--muted)]">{tr("لا يوجد صنف بهذا الاسم. أغلق وأضفه «يدوي».", "No item has this name. Close and add it with “Manual”.")}</p>}
      </div>
    );
  }
  else if (result?.state === "done") {
    const level = confidence(result.matches);
    const shown = result.matches.filter((m) => byId.has(m.productId));
    body = (
      <div className="space-y-2">
        <p className="text-sm text-[var(--muted)]">{level === "strong"
          ? tr("الأقرب للصورة. اضغط على القطعة الصحيحة لإضافتها.", "Closest to the photo. Tap the right item to add it.")
          : level === "close"
            ? tr("قطع قريبة من الصورة، لكن غير مؤكدة. تأكد قبل الاختيار.", "Items close to the photo, but not certain. Check before choosing.")
            : tr("لا يوجد تطابق واضح. اختر فقط إن كنت متأكداً، أو ابحث بالاسم.", "No clear match. Choose only if you're sure, or search by name.")}</p>
        {shown.length ? (
          <ul className="tile divide-y divide-[var(--line)]">
            {shown.map((m, i) => {
              const p = byId.get(m.productId)!;
              return (
                <li key={m.productId}>
                  <button type="button" onClick={() => choose(p)} className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-start">
                    <span className="num grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--p-surface,#F3F5FA)] text-sm font-bold">{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{p.name}</span>
                      {priceOf(p) > 0n && <DualPrice ctx={ctx} minor={priceOf(p)} code={false} inline className="text-xs text-[var(--muted)]" subClassName="!text-[10px]" />}
                    </span>
                    {i === 0 && level === "strong" && <span className="shrink-0 rounded-full bg-[var(--p-green-soft,#E5F5EC)] px-2.5 py-1 text-xs font-bold text-[var(--p-green)]">{tr("الأقرب", "Closest")}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : <p className="py-2 text-center text-[var(--muted)]">{tr("لا توجد قطعة مشابهة.", "No similar item.")}</p>}
        {result.offline && <p className="text-xs text-[var(--muted)]">{tr("دون اتصال: المقارنة مع آخر صور محفوظة على الجهاز.", "Offline: compared with the photos last saved on this phone.")}</p>}
        <LimitsNote />
        <button type="button" onClick={() => { setFind(""); setResult({ ...result, pick: true }); }} className="btn btn-soft w-full">{tr("ليست أياً منها", "None of these")}</button>
      </div>
    );
  }
  const view = (
    <>
      {camera}
      {result && <Sheet title={tr("التعرّف بالصورة", "Recognise by photo")} onClose={close}>{body}</Sheet>}
    </>
  );
  return { start, view, learn };
}

