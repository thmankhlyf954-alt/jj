"use client";
// The sale by voice: a microphone in the search box, a moving line while it listens, then the result.
// What was understood without a doubt goes straight onto the invoice; a doubt opens one short sheet.
// Prices are the saved ones and nothing is recorded here: «بيع» is pressed on the invoice as always.
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Mic, RotateCw, Trash2, X } from "lucide-react";
import { invokeSpeak } from "@/lib/aiBrain";
import { plainName } from "@/lib/mistake-guard";
import { formatMinor } from "@/lib/money";
import { hasSound, MAX_SECONDS, startRecording, toBase64, type Recording, type Sound } from "@/lib/recorder";
import type { ShopContact, ShopContext, ShopProduct } from "@/lib/shop";
import { isPlain, mergeSpoken, type SpokenLine, type SpokenSale } from "@/lib/spoken-sale";
import { readAmount, readQuantity } from "@/lib/two-readings";
import { useBackLayer } from "@/lib/use-back-layer";
import { useTr } from "@/components/premium/i18n";
import { useAiGate } from "./AiGate";
import { Sheet, type Notify } from "./ShopScreens";

export type SpokenInvoice = {
  lines: Array<{ product: ShopProduct; qty: string; price: string }>;
  /** null: nothing was said about payment, so the invoice keeps its own. */
  credit: boolean | null; personId: string; newPerson: string; paid: string;
};
/** The payment of the invoice that is open now. */
export type OpenBill = { started: boolean; credit: boolean; personId: string; newPerson: string; paid: string };
const BARS = 28;

/** Stands where the search box is, for as long as the seller speaks. */
export function VoiceSale({ ctx, products, people, notify, onInvoice, bill, onUse, onClose }: {
  /** What is on the invoice already, by item. */
  onInvoice: Map<string, string>; bill: OpenBill;
  ctx: ShopContext; products: ShopProduct[]; people: ShopContact[]; notify: Notify; onUse: (v: SpokenInvoice) => void; onClose: () => void;
}) {
  const tr = useTr();
  const { gate, blocked, ready, explain } = useAiGate(ctx, tr(
    "يُرسل صوتك إلى خدمة Cloudflare لتفهم ما قلته، ولا يحتفظ التطبيق بالتسجيل. أسماء أصنافك وزبائنك لا تخرج من هاتفك.",
    "Your voice is sent to Cloudflare to be understood; the app does not keep it. Your lists of items and customers stay on your phone."));
  const [phase, setPhase] = useState<"start" | "listening" | "reading" | "again">("start");
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => new Array<number>(BARS).fill(0));
  const [error, setError] = useState("");
  const [sale, setSale] = useState<SpokenSale | null>(null);
  const rec = useRef<Recording | null>(null), sound = useRef<Sound | null>(null), sending = useRef<AbortController | null>(null);
  const live = useRef(true), starting = useRef(false);
  // The invoice and the item list as they are when the answer comes, not when the words were sent.
  const now = useRef({ bill, products, people, onInvoice, onUse });
  useEffect(() => { now.current = { bill, products, people, onInvoice, onUse }; });

  const send = useCallback(async () => {
    const s = sound.current;
    if (!s) return;
    const ctl = new AbortController();
    sending.current = ctl; setPhase("reading"); setError("");
    try {
      const answer = await invokeSpeak(ctx.orgId, toBase64(s.bytes), s.type, ctl.signal);
      if (!live.current || ctl.signal.aborted) return;
      sound.current = null;
      const { bill: b, products, people, onInvoice, onUse } = now.current;
      const got = mergeSpoken(answer.reads, products, people);
      if (!got.isSale) { setPhase("again"); setError(`${got.heard ? tr(`سمعت «${got.heard}».`, `Heard “${got.heard}”.`) : tr("لم يتضح.", "Not clear.")} ${tr("قل العدد ثم الصنف", "Say the number, then the item")}`); return; }
      // On an invoice already begun, other words about payment would change all of it: asked first.
      const other = b.started && got.credit !== null && (got.credit !== b.credit || (got.credit && (got.customerId !== b.personId || !!got.paid)));
      if (!other && isPlain(got, (id) => onInvoice.has(id))) {
        notify("ok", `«${got.heard}»`);
        onUse({ lines: got.lines.map((l) => ({ product: products.find((p) => p.id === l.productId)!, qty: l.qty, price: "" })), credit: b.started ? null : got.credit ?? false, personId: got.credit ? got.customerId ?? "" : "", newPerson: "", paid: got.credit ? got.paid : "" });
        return;
      }
      setSale(got);
    } catch (e) { if (live.current && !ctl.signal.aborted) { setPhase("again"); setError(explain(e)); } }
  }, [ctx.orgId, explain, notify, tr]);

  const finish = useCallback(async () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null; setPhase("reading");
    try {
      const s = await r.stop();
      if (!live.current) return;
      if (!hasSound(s.samples)) { setPhase("again"); setError(tr("لم أسمع شيئاً", "Nothing was heard")); return; }
      sound.current = s;
    } catch { if (live.current) { setPhase("again"); setError(tr("تعذر التسجيل", "It could not record")); } return; }
    await send();
  }, [send, tr]);

  const start = useCallback(async () => {
    if (starting.current || rec.current) return;
    setError(""); sound.current = null;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { setPhase("again"); setError(tr("هذا الجهاز لا يسجّل الصوت", "This device cannot record")); return; }
    starting.current = true;
    try {
      const r = await startRecording();
      if (!live.current) { r.cancel(); return; }
      rec.current = r; setSeconds(0); setLevels(new Array<number>(BARS).fill(0)); setPhase("listening");
    } catch { if (live.current) { setPhase("again"); setError(tr("اسمح بالميكروفون من إعدادات الهاتف", "Allow the microphone in the phone's settings")); } }
    finally { starting.current = false; }
  }, [tr]);

  const startRef = useRef(start), finishRef = useRef(finish);
  useEffect(() => { startRef.current = start; finishRef.current = finish; });
  useEffect(() => { live.current = true; return () => { live.current = false; rec.current?.cancel(); rec.current = null; sending.current?.abort(); }; }, []);
  // One press on the microphone is enough: it listens as soon as the owner's permission is known.
  useEffect(() => { if (ready && !blocked) void startRef.current(); }, [ready, blocked]);
  useEffect(() => {
    if (phase !== "listening") return;
    const from = Date.now();
    const t = setInterval(() => {
      const s = Math.floor((Date.now() - from) / 1000);
      setSeconds(s); setLevels((l) => [...l.slice(1), rec.current?.level() ?? 0]);
      if (s >= MAX_SECONDS) void finishRef.current();
    }, 100);
    return () => clearInterval(t);
  }, [phase]);

  useBackLayer(!blocked && !sale, onClose);
  if (blocked) return <Sheet title={tr("البيع بالصوت", "Sale by voice")} onClose={onClose}>{gate}</Sheet>;
  if (sale) return (
    <Sheet title={tr("أكمل الناقص", "Fill in what is missing")} onClose={onClose}>
      <Review ctx={ctx} sale={sale} bill={bill} onInvoice={onInvoice} products={products} people={people} onUse={onUse} onAgain={() => { setSale(null); void start(); }} />
    </Sheet>
  );
  return (
    <div className="flex min-h-12 w-full items-center gap-2 rounded-2xl border border-[var(--p-royal,#1D4ED8)] bg-[var(--p-surface,#fff)] px-1.5" role="group" aria-label={tr("البيع بالصوت", "Sale by voice")} data-voice={phase}>
      <button type="button" onClick={onClose} className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-[var(--muted)]" aria-label={tr("إلغاء", "Cancel")}><X className="h-5 w-5" /></button>
      {phase === "again" ? <p className="min-w-0 flex-1 text-[14px] font-semibold leading-5" role="alert">{error}</p> : (
        <div className={`flex h-8 min-w-0 flex-1 items-center justify-center gap-[3px] ${phase === "listening" ? "" : "animate-pulse"}`} dir="ltr" aria-hidden="true">
          {levels.map((v, i) => <span key={i} className="w-[3px] shrink-0 rounded-full bg-[var(--p-royal,#1D4ED8)]" style={{ height: `${phase === "listening" ? 4 + v * 26 : 4 + 10 * Math.abs(Math.sin(i / 2))}px` }} />)}
        </div>
      )}
      <span className="sr-only" role="status">{phase === "listening" ? tr("أسمعك", "Listening") : phase === "reading" ? tr("لحظة", "One moment") : ""}</span>
      {phase === "listening" && <>
        <span className="num shrink-0 text-[13px] text-[var(--muted)]" dir="ltr">{`0:${String(seconds).padStart(2, "0")}`}</span>
        <button type="button" onClick={() => void finish()} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--p-royal,#1D4ED8)] text-white" aria-label={tr("انتهيت", "Done")}><Check className="h-5 w-5" /></button>
      </>}
      {phase === "again" && <button type="button" onClick={() => void (sound.current ? send() : start())} className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[var(--p-royal,#1D4ED8)] text-white" aria-label={tr("أعد", "Again")}>{sound.current ? <RotateCw className="h-5 w-5" /> : <Mic className="h-5 w-5" />}</button>}
    </div>
  );
}

function Review({ ctx, sale, bill, onInvoice, products, people, onUse, onAgain }: { ctx: ShopContext; sale: SpokenSale; bill: OpenBill; onInvoice: Map<string, string>; products: ShopProduct[]; people: ShopContact[]; onUse: (v: SpokenInvoice) => void; onAgain: () => void }) {
  const tr = useTr();
  const [lines, setLines] = useState<SpokenLine[]>(sale.lines);
  // Added to an open debt: its customer and payment stay, unless something else was said.
  const named = !!sale.customerId || !!sale.customer || sale.customerHints.length > 0;
  const debt = bill.started && bill.credit && sale.credit !== false, typed = plainName(bill.newPerson);
  const said = plainName(people.find((p) => p.id === sale.customerId)?.name ?? sale.customer);
  const keep = debt && (!named || (!!sale.customerId && sale.customerId === bill.personId) || (!bill.personId && !!typed && typed === said));
  // Money already received on this invoice is never dropped; two payments are added up by the seller, not here.
  const [before] = useState(() => (debt ? bill.paid.trim() : ""));
  const twoPaid = !!before && (!!sale.paid || sale.paidHints.length > 0);
  const [credit, setCredit] = useState<boolean | null>(keep ? true : sale.credit);
  const [personId, setPersonId] = useState(keep ? bill.personId : sale.customerId ?? "");
  const [newPerson, setNewPerson] = useState(keep ? bill.newPerson : sale.customer);
  const [paid, setPaid] = useState(twoPaid ? "" : sale.paid || before);
  const byId = (id: string | null) => products.find((p) => p.id === id);
  const set = (id: number, patch: Partial<SpokenLine>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const lineOk = (l: SpokenLine) => !!byId(l.productId) && readQuantity(l.qty) !== null;
  const paidOk = paid.trim() ? readAmount(paid) !== null || /^0+$/.test(paid.trim()) : !twoPaid;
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
              {!p && l.options.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{l.options.map((id) => byId(id)).filter((x): x is ShopProduct => !!x).map((x) => <button key={x.id} type="button" className="btn btn-soft !min-h-11 max-w-full truncate !px-4" onClick={() => set(l.id, { productId: x.id })}>{x.name}</button>)}</div>}
              {!p && <p className="mt-1 text-[13px] font-semibold text-[var(--pome)]">{tr("لم أعرف أي صنف تقصد. اختره من القائمة.", "It is not clear which item you mean. Choose it from the list.")}</p>}
              {readQuantity(l.qty) === null && l.qtyHints.length > 0 && <div className="mt-2 flex flex-wrap gap-2">{l.qtyHints.map((q) => <button key={q} type="button" className="btn btn-soft num !min-h-11 min-w-12" dir="ltr" aria-label={tr(`العدد ${q}`, `Quantity ${q}`)} onClick={() => set(l.id, { qty: q })}>{q}</button>)}</div>}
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
      {bill.started && <p className="text-[13px] text-[var(--muted)]" data-whole>{tr("في الفاتورة أصناف قبلها، والدفع هنا للفاتورة كلها.", "The invoice has other items; the payment here is for all of it.")}</p>}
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
          {twoPaid && !paid.trim() && <p className="text-[13px] font-semibold text-[var(--pome)]" data-two-paid>{tr(`كان المقبوض على الفاتورة ${before}، وسمعت ${sale.paid || sale.paidHints.join(" أو ")}. اكتب مجموع ما قبضته.`, `${before} was already received on the invoice, and ${sale.paid || sale.paidHints.join(" or ")} was heard. Type all that was received.`)}</p>}
          {!twoPaid && sale.paidHints.length > 0 && !paid && <p className="text-[13px] font-semibold text-[var(--pome)]">{tr(`ذكرت دفعة لم تتضح (${sale.paidHints.join(" أو ")}؟). اكتبها إن وُجدت.`, `A payment was mentioned but unclear (${sale.paidHints.join(" or ")}?). Type it if there was one.`)}</p>}
          {!paidOk && !!paid.trim() && <p className="text-[13px] font-semibold text-[var(--pome)]">{tr("اكتب المبلغ أرقاماً فقط.", "Write the amount in digits only.")}</p>}
        </div>
      )}
      <div className="sticky -bottom-4 -mx-4 -mb-4 space-y-2 border-t border-[var(--line)] bg-[var(--page)] px-4 pb-4 pt-3">
        <button type="button" className="btn btn-primary w-full !min-h-12 text-base" disabled={!ok} onClick={use}>{tr("ضعها في الفاتورة", "Put it on the invoice")}</button>
        <button type="button" className="btn btn-soft w-full" onClick={onAgain}><Mic className="h-5 w-5" />{tr("أعد الكلام", "Say it again")}</button>
      </div>
    </div>
  );
}
