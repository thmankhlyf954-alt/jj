"use client";
// «احكِ وهو يكتب»: say the sale, check what was understood, and it fills the invoice. Prices are the
// saved ones; nothing is recorded here, «بيع» is pressed on the invoice as always.
import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, Square, Trash2 } from "lucide-react";
import { invokeSpeak } from "@/lib/aiBrain";
import { formatMinor } from "@/lib/money";
import { isOffline } from "@/lib/offline-read";
import { encodeWav, hasSound, MAX_SECONDS, startRecording, toBase64, type Recording } from "@/lib/recorder";
import type { ShopContact, ShopContext, ShopProduct } from "@/lib/shop";
import { mergeSpoken, type SpokenLine, type SpokenSale } from "@/lib/spoken-sale";
import { readAmount, readQuantity } from "@/lib/two-readings";
import { useTr } from "@/components/premium/i18n";
import { useAiGate } from "./AiGate";
import { Sheet } from "./ShopScreens";

export type SpokenInvoice = {
  lines: Array<{ product: ShopProduct; qty: string; price: string }>;
  credit: boolean; personId: string; newPerson: string; paid: string;
};

export function VoiceSale({ ctx, products, people, onInvoice, onUse, onClose }: {
  /** What is on the invoice already, by item. */
  onInvoice: Map<string, string>;
  ctx: ShopContext; products: ShopProduct[]; people: ShopContact[]; onUse: (v: SpokenInvoice) => void; onClose: () => void;
}) {
  const tr = useTr();
  const { gate, blocked, explain } = useAiGate(ctx, tr(
    "يُرسل تسجيل صوتك إلى خدمة Cloudflare لتفهم ما قلته، ولا يحتفظ التطبيق بالتسجيل.",
    "Your recording is sent to Cloudflare to understand you; the app does not keep it."));
  const [phase, setPhase] = useState<"idle" | "listening" | "reading">("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const [sale, setSale] = useState<SpokenSale | null>(null);
  const rec = useRef<Recording | null>(null);
  const live = useRef(true);
  const starting = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; rec.current?.cancel(); rec.current = null; }; }, []);

  const finish = useCallback(async () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null;
    setPhase("reading");
    try {
      const sound = await r.stop();
      if (!live.current) return;
      if (!hasSound(sound)) { setError(tr("لم أسمع شيئاً. قرّب الهاتف وتكلّم ثم اضغط «انتهيت».", "Nothing was heard. Hold the phone closer, speak, then press Done.")); return; }
      const answer = await invokeSpeak(ctx.orgId, toBase64(encodeWav(sound)));
      if (!live.current) return;
      const got = mergeSpoken(answer.reads, products, people);
      if (!got.isSale) {
        setError(got.heard ? tr(`سمعت: «${got.heard}». لم أفهمها كعملية بيع. قل مثلاً: «أبو محمد أخد 2 سكر وكيلو شاي بالدين».`, `Heard: “${got.heard}”. It was not understood as a sale. Say who took what, and whether it is on credit.`)
          : tr("لم يتضح الكلام. أعد المحاولة في مكان أهدأ.", "The words were not clear. Try again somewhere quieter."));
        return;
      }
      setSale(got);
    } catch (e) { if (live.current) setError(explain(e)); }
    finally { if (live.current) setPhase("idle"); }
  }, [ctx.orgId, explain, people, products, tr]);
  const finishRef = useRef(finish);
  useEffect(() => { finishRef.current = finish; });

  useEffect(() => {
    if (phase !== "listening") return;
    const from = Date.now();
    const t = setInterval(() => { const s = Math.floor((Date.now() - from) / 1000); setSeconds(s); if (s >= MAX_SECONDS) void finishRef.current(); }, 250);
    return () => clearInterval(t);
  }, [phase]);

  async function start() {
    if (starting.current || phase !== "idle") return;
    setError(""); setSale(null);
    if (isOffline()) { setError(tr("الكتابة بالصوت تحتاج الإنترنت. اختر الأصناف بيدك.", "Speaking needs the internet. Pick the items by hand.")); return; }
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { setError(tr("هذا الجهاز لا يسمح بالتسجيل.", "This device cannot record.")); return; }
    starting.current = true;
    try {
      const r = await startRecording();
      if (!live.current) { r.cancel(); return; }
      rec.current = r; setSeconds(0); setPhase("listening");
    } catch { if (live.current) setError(tr("لم يُسمح للتطبيق بالميكروفون. اسمح به من إعدادات الهاتف ثم أعد المحاولة.", "The microphone is not allowed. Allow it in the phone's settings, then try again.")); }
    finally { starting.current = false; }
  }

  /** false: stays open while the answer is on its way. */
  const close = (): boolean => { if (phase === "reading") return false; onClose(); return true; };
  return (
    <Sheet title={tr("احكِ وهو يكتب", "Say it, it writes")} onClose={close}>
      {gate}
      {!blocked && !sale && (
        <div className="space-y-4 pb-2 text-center">
          <p className="text-[15px] leading-7">{tr("قل البيع كما تقوله في المحل:", "Say the sale as you would in the shop:")}<br /><b>{tr("«أبو محمد أخد 2 سكر وكيلو شاي بالدين»", "“Abu Mohammad took 2 sugar and a kilo of tea on credit”")}</b></p>
          {error && <p className="rounded-xl bg-[var(--pome)]/10 px-3 py-2 text-start text-[14px] font-semibold leading-6 text-[var(--pome)]" role="alert">{error}</p>}
          {phase === "reading" ? <p className="tile p-6" role="status">{tr("أسمعها مرتين للتأكد…", "Listening twice to be sure…")}</p>
            : phase === "listening" ? (
              <button type="button" onClick={() => void finish()} className="btn btn-pome mx-auto flex !h-28 !w-28 flex-col !rounded-full" aria-label={tr("انتهيت", "Done")}>
                <Square className="h-8 w-8" /><span className="num text-[15px]" dir="ltr">{seconds}s</span>
              </button>
            ) : (
              <button type="button" onClick={() => void start()} className="btn btn-primary mx-auto flex !h-28 !w-28 flex-col !rounded-full" aria-label={tr("ابدأ الكلام", "Start speaking")}><Mic className="h-10 w-10" /></button>
            )}
          <p className="text-[14px] font-semibold" aria-live="polite">{phase === "listening" ? tr("أسمعك… اضغط المربع عندما تنتهي", "Listening… press the square when you finish") : phase === "idle" ? tr("اضغط الميكروفون وتكلّم", "Press the microphone and speak") : ""}</p>
          <p className="text-[13px] leading-6 text-[var(--muted)]">{tr("يُرسل صوتك إلى Cloudflare لفهمه فقط. أسماء أصنافك وزبائنك لا تخرج من هاتفك.", "Your voice goes to Cloudflare only to be understood. Your lists of items and customers stay on your phone.")}</p>
        </div>
      )}
      {!blocked && sale && <Review ctx={ctx} sale={sale} onInvoice={onInvoice} products={products} people={people} onUse={onUse} onAgain={() => { setSale(null); setError(""); }} />}
    </Sheet>
  );
}

function Review({ ctx, sale, onInvoice, products, people, onUse, onAgain }: { ctx: ShopContext; sale: SpokenSale; onInvoice: Map<string, string>; products: ShopProduct[]; people: ShopContact[]; onUse: (v: SpokenInvoice) => void; onAgain: () => void }) {
  const tr = useTr();
  const [lines, setLines] = useState<SpokenLine[]>(sale.lines);
  const [credit, setCredit] = useState<boolean | null>(sale.credit);
  const [personId, setPersonId] = useState(sale.customerId ?? "");
  const [newPerson, setNewPerson] = useState(sale.customer);
  const [paid, setPaid] = useState(sale.paid);
  const byId = (id: string | null) => products.find((p) => p.id === id);
  const set = (id: number, patch: Partial<SpokenLine>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const lineOk = (l: SpokenLine) => !!byId(l.productId) && readQuantity(l.qty) !== null;
  const paidOk = !paid.trim() || readAmount(paid) !== null;
  const ok = lines.length > 0 && lines.every(lineOk) && credit !== null && (!credit || ((!!personId || !!newPerson.trim()) && paidOk));
  function use() {
    if (!ok) return;
    onUse({
      lines: lines.map((l) => ({ product: byId(l.productId)!, qty: readQuantity(l.qty)!, price: "" })),
      credit: !!credit, personId: credit ? personId : "", newPerson: credit && !personId ? newPerson.trim() : "", paid: credit && paid.trim() ? readAmount(paid) ?? "" : "",
    });
  }
  return (
    <div className="space-y-3">
      <p className="tile px-3 py-2 text-[14px] leading-6"><span className="text-[var(--muted)]">{tr("سمعت:", "Heard:")}</span> «{sale.heard}»</p>
      {sale.missed.length > 0 && <p className="rounded-xl bg-[#fff4d6] px-3 py-2 text-[13.5px] font-semibold leading-6 text-[#7a4d00]" data-missed>{tr(`لم أفهم من كلامك: «${sale.missed.join("، ")}». تأكد أنه ليس صنفاً ناقصاً.`, `Not understood: “${sale.missed.join(", ")}”. Make sure no item is missing.`)}</p>}
      <ul className="space-y-2">
        {lines.map((l) => {
          const p = byId(l.productId);
          return (
            <li key={l.id} className={`tile p-2.5 ${lineOk(l) ? "" : "!border-[var(--pome)]"}`} data-said={l.said}>
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--muted)]">{tr("قلت:", "You said:")} {l.said}</span>
                <button type="button" className="p-2 text-[var(--muted)]" aria-label={tr(`حذف ${l.said}`, `Remove ${l.said}`)} onClick={() => setLines((ls) => ls.filter((x) => x.id !== l.id))}><Trash2 className="h-4 w-4" /></button>
              </div>
              <div className="grid grid-cols-[1fr_5.5rem] gap-2">
                <select className="field min-w-0" value={l.productId ?? ""} onChange={(e) => set(l.id, { productId: e.target.value || null })} aria-label={tr(`الصنف: ${l.said}`, `Item: ${l.said}`)}>
                  <option value="">{tr("اختر الصنف", "Choose the item")}</option>
                  {l.options.map((id) => byId(id)).filter((x): x is ShopProduct => !!x).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  <optgroup label={tr("كل الأصناف", "All items")}>
                    {products.filter((x) => !l.options.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </optgroup>
                </select>
                <input className="field num min-w-0 text-center font-bold" dir="ltr" inputMode="decimal" value={l.qty} placeholder={tr("العدد", "Qty")} onChange={(e) => set(l.id, { qty: e.target.value })} aria-label={tr(`العدد: ${l.said}`, `Quantity: ${l.said}`)} />
              </div>
              {!p && <p className="mt-1 text-[13px] font-semibold text-[var(--pome)]">{tr("لم أعرف أي صنف تقصد. اختره من القائمة.", "It is not clear which item you mean. Choose it from the list.")}</p>}
              {readQuantity(l.qty) === null && <p className="mt-1 text-[13px] font-semibold text-[var(--pome)]">{l.qtyHints.length ? tr(`العدد غير واضح (${l.qtyHints.join(" أو ")}؟). اكتبه.`, `The quantity is unclear (${l.qtyHints.join(" or ")}?). Type it.`) : tr("اكتب العدد.", "Type the quantity.")}</p>}
              {p && <p className="mt-1 text-[13px] text-[var(--muted)]">{tr("السعر المحفوظ:", "Saved price:")} <span className="num" dir="ltr">{BigInt(p.price_minor) > 0n ? formatMinor(BigInt(p.price_minor), ctx.decimals) : "—"}</span></p>}
              {p && onInvoice.has(p.id) && <p className="mt-1 text-[13px] font-semibold text-[#8a5a00]">{tr(`في الفاتورة منه ${onInvoice.get(p.id)} الآن، ويُضاف هذا إليها.`, `${onInvoice.get(p.id)} of it is on the invoice now; this is added to it.`)}</p>}
              {l.priceHints.length > 0 && <p className="mt-1 text-[13px] font-semibold text-[var(--pome)]">{tr(`ذكرت سعراً (${l.priceHints.join(" أو ")}). وُضع السعر المحفوظ؛ إن كان غيره فعدّله في الفاتورة.`, `A price was mentioned (${l.priceHints.join(" or ")}). The saved price is used; change it on the invoice if it differs.`)}</p>}
            </li>
          );
        })}
      </ul>
      <div className="seg" role="group" aria-label={tr("الدفع", "Payment")}>
        <button type="button" aria-pressed={credit === false} onClick={() => setCredit(false)}>{tr("قبضت المبلغ كاملاً", "Paid in full")}</button>
        <button type="button" aria-pressed={credit === true} onClick={() => setCredit(true)}>{tr("دَين", "On credit")}</button>
      </div>
      {credit === null && <p className="text-[13px] font-semibold text-[var(--pome)]">{tr("نقداً أم دين؟ اختر.", "Cash or credit? Choose.")}{sale.paid || sale.paidHints.length ? ` ${tr(`سمعت أنه دفع ${sale.paid || sale.paidHints.join(" أو ")}: إن بقي عليه شيء فاختر «دَين».`, `A payment of ${sale.paid || sale.paidHints.join(" or ")} was heard: if something is left, choose “On credit”.`)}` : ""}</p>}
      {credit && (
        <div className="space-y-2">
          <select className="field" value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label={tr("الزبون", "Customer")}>
            <option value="">{tr("اختر الزبون، أو اكتب اسماً جديداً تحت", "Choose a customer, or write a new name below")}</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {!personId && <input className="field" value={newPerson} onChange={(e) => setNewPerson(e.target.value)} placeholder={tr("اسم زبون جديد", "New customer name")} />}
          {!personId && !newPerson.trim() && <p className="text-[13px] font-semibold text-[var(--pome)]">{sale.customerHints.length ? tr(`الاسم غير واضح (${sale.customerHints.join(" أو ")}؟). اختره.`, `The name is unclear (${sale.customerHints.join(" or ")}?). Choose it.`) : tr("على من الدين؟", "Who owes it?")}</p>}
          <input className="field num" dir="ltr" inputMode="decimal" value={paid} onChange={(e) => setPaid(e.target.value)} placeholder={tr("دفع الآن (اختياري)", "Paid now (optional)")} aria-label={tr("دفع الآن (اختياري)", "Paid now (optional)")} />
          {sale.paidHints.length > 0 && !paid && <p className="text-[13px] font-semibold text-[var(--pome)]">{tr(`ذكرت دفعة لم تتضح (${sale.paidHints.join(" أو ")}؟). اكتبها إن وُجدت.`, `A payment was mentioned but unclear (${sale.paidHints.join(" or ")}?). Type it if there was one.`)}</p>}
          {!paidOk && <p className="text-[13px] font-semibold text-[var(--pome)]">{tr("اكتب المبلغ أرقاماً فقط.", "Write the amount in digits only.")}</p>}
        </div>
      )}
      <div className="sticky -bottom-4 -mx-4 -mb-4 space-y-2 border-t border-[var(--line)] bg-[var(--page)] px-4 pb-4 pt-3">
        <button type="button" className="btn btn-primary w-full !min-h-12 text-base" disabled={!ok} onClick={use}>{tr("ضعها في الفاتورة", "Put it on the invoice")}</button>
        <button type="button" className="btn btn-soft w-full" onClick={onAgain}><Mic className="h-5 w-5" />{tr("أعد الكلام", "Say it again")}</button>
      </div>
    </div>
  );
}
