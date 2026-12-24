"use client";
// استلام بضاعة سريع: شراء صنف واحد من شاشة المخزون، بالقطعة أو بالكرتونة.
// يمر بنفس دالة الشراء المختبرة (record_shop_trade): قيد متوازن، تكلفة دقيقة، ومنع التكرار.
import { saveWait } from "@/lib/save-wait";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { formatMinor, parseMinor, parseQty } from "@/lib/money";
import { qtyText } from "@/lib/share";
import { cartonLines, isPack } from "@/lib/pack";
import {
  addContactAnyway, canKeepOffline, cartTotal, listContacts, queueOfflineContact, queueOfflineTrade, recordTrade, resolvedTrade,
  type CartLine, type ShopContact, type ShopContext, type StockItem,
} from "@/lib/shop";
import { isOffline } from "@/lib/offline-read";
import { Sheet, type Notify } from "./ShopScreens";
import { cartonsText, opSig, unitText, useSoftConfirm } from "./ShopBits";
import { useLang, useTr } from "@/components/premium/i18n";
import { DualPrice, FxHint, useDual } from "@/components/premium/fx";
import { useMistakeGuard } from "./MistakeGuard";
import { checkNewName, checkTrade } from "@/lib/mistake-guard";

const BUYERS = ["owner", "admin", "accountant"];
export const canReceive = (ctx: ShopContext, item: StockItem) => BUYERS.includes(ctx.role) && item.track_stock;

export function ReceiveSheet({ ctx, notify, item, onClose, onDone, openReceipt }: {
  ctx: ShopContext; notify: Notify; item: StockItem; onClose: () => void; onDone: () => void;
  openReceipt?: (id: string) => void;
}) {
  const tr = useTr();
  const lang = useLang();
  const dual = useDual(ctx);
  const pack = isPack(item.pack_size) && item.unit !== "carton" ? item.pack_size : null;
  const pieceCost = BigInt(item.cost_minor);
  const priceFor = (byCarton: boolean) => {
    const v = byCarton && pack ? pieceCost * BigInt(pack) : pieceCost;
    return v > 0n ? formatMinor(v, ctx.decimals).replace(/,/g, "") : "";
  };
  const [byCarton, setByCarton] = useState(!!pack);
  const [qty, setQty] = useState("1");
  const [price, setPrice] = useState(priceFor(!!pack));
  // Who pays: the cash box, the owner's own money (the box is not touched), or the supplier waits.
  const [pay, setPay] = useState<"box" | "owner" | "credit">("box");
  const credit = pay === "credit";
  const [people, setPeople] = useState<ShopContact[]>([]);
  const [personId, setPersonId] = useState("");
  const [newPerson, setNewPerson] = useState("");
  const [paidNow, setPaidNow] = useState("");
  const [busy, setBusy] = useState(false);
  const soft = useSoftConfirm();
  const guard = useMistakeGuard(ctx.orgId, ctx.decimals);

  useEffect(() => {
    listContacts(supabase, ctx, "supplier").then(setPeople).catch(() => setPeople([]));
  }, [ctx]);

  const pieceName = unitText(item.unit, lang);
  const calc = useMemo(() => {
    try {
      const qtyMilli = parseQty(qty || "0");
      const unitMinor = parseMinor(price || "0", ctx.decimals);
      if (qtyMilli <= 0n || unitMinor <= 0n) return { qtyMilli, unitMinor, total: 0n, pieces: 0n, err: "" };
      if (byCarton && pack) {
        cartonLines(qtyMilli, pack, unitMinor); // same checks as the purchase itself
        return { qtyMilli, unitMinor, total: (qtyMilli / 1000n) * unitMinor, pieces: (qtyMilli / 1000n) * BigInt(pack) * 1000n, err: "" };
      }
      return { qtyMilli, unitMinor, total: cartTotal([{ productId: item.id, name: item.name, qtyMilli, unitMinor }]), pieces: qtyMilli, err: "" };
    } catch (e) {
      return { qtyMilli: 0n, unitMinor: 0n, total: 0n, pieces: 0n, err: e instanceof Error ? e.message : tr("حدث خطأ", "Something went wrong") };
    }
  }, [qty, price, ctx.decimals, byCarton, pack, item.id, item.name, tr]);

  // What was typed in each mode is kept and restored exactly; a price is never divided and re-multiplied.
  const [other, setOther] = useState<{ qty: string; price: string } | null>(null);
  function switchUnit(toCarton: boolean) {
    if (toCarton === byCarton || !pack) return;
    const saved = { qty, price };
    if (other) { setQty(other.qty); setPrice(other.price); }
    else {
      let q = "1";
      try {
        const v = parseQty(qty || "0");
        const per = BigInt(pack) * 1000n;
        if (!toCarton && v > 0n) q = qtyText(v * BigInt(pack));
        if (toCarton && v > 0n && v % per === 0n) q = qtyText(v / BigInt(pack));
      } catch { /* default 1 */ }
      setQty(q);
      setPrice(priceFor(toCarton));
    }
    setOther(saved);
    setByCarton(toCarton);
  }

  function submit() {
    if (calc.err) { notify("err", calc.err); return; }
    guard.ask([
      ...checkTrade("purchase", [{ productId: item.id, name: item.name, qtyMilli: calc.qtyMilli, unitMinor: calc.unitMinor, pack: byCarton ? pack : null }], [item]),
      ...(credit && !personId ? checkNewName(newPerson, people) : []),
    ], () => void save());
  }
  async function save() {
    if (calc.err) return notify("err", calc.err);
    const sig = opSig("receive", item.id, qty, price, byCarton, pay, personId, newPerson, paidNow);
    setBusy(true);
    try {
      let contactId: string | null = credit ? personId || null : null;
      const paid = credit ? parseMinor(paidNow || "0", ctx.decimals) : calc.total;
      const lines: CartLine[] = [{
        productId: item.id, name: item.name, qtyMilli: calc.qtyMilli, unitMinor: calc.unitMinor, pack: byCarton ? pack : null,
      }];
      const keep = (id: string) => {
        setPersonId(id); setNewPerson("");
        setPeople((ps) => (ps.some((p) => p.id === id) ? ps : [...ps, { id, name: newPerson.trim(), kind: "supplier", phone: null, currency: ctx.currency }]));
      };
      // Without a connection the purchase is kept on the device and sent when the internet is back.
      const queue = (ls: CartLine[], who: string | null) => {
        if (credit && !who && newPerson.trim()) { who = queueOfflineContact(ctx, newPerson, "supplier", ""); keep(who); }
        queueOfflineTrade(ctx, "purchase", ls, paid, credit ? who : null, { force: soft.force(sig) });
        soft.clear();
        notify("ok", tr("حُفظ الاستلام على الجهاز وسيُرسل تلقائياً عند عودة الإنترنت.", "Receipt saved on this device; it will be sent when the internet is back."));
        onDone();
      };
      if (pay === "owner") {
        // Online only: the owner's money and the purchase are one server operation. A lost reply
        // keeps the same key, so tapping again is answered from the first result (never twice).
        if (isOffline()) { notify("err", tr("«من مالي» يحتاج الإنترنت. اتصل ثم اضغط مرة أخرى، أو اختر «من الصندوق».", "“From my money” needs the internet. Connect and tap again, or choose “From the box”.")); setBusy(false); return; }
        const done = await recordTrade(supabase, ctx, "purchase", lines, calc.total, null, "owner");
        notify("ok", done.replayed
          ? tr(`سُجّل هذا الاستلام من المحاولة السابقة برقم ${done.number} ولم يتكرر.`, `Already recorded by the previous attempt as ${done.number}; not duplicated.`)
          : tr(`استُلم ${qtyText(calc.pieces)} ${pieceName} من ${item.name} من مالك الخاص، والصندوق كما هو`, `Received ${qtyText(calc.pieces)} ${pieceName} of ${item.name} with your own money; the cash box is unchanged`));
        onDone();
        if (!done.replayed) openReceipt?.(done.invoiceId);
        setBusy(false);
        return;
      }
      if (isOffline()) { queue(lines, contactId); setBusy(false); return; }
      const wait = saveWait();
      if (credit && !contactId && newPerson.trim()) {
        // Keep the new supplier, so a retry after a lost reply reuses it (same trade key, no duplicate).
        const got = await addContactAnyway(supabase, ctx, newPerson, "supplier", "", wait);
        contactId = got.id; keep(got.id);
        if (got.offline) { queue(lines, contactId); setBusy(false); return; }
      }
      let done: Awaited<ReturnType<typeof recordTrade>>;
      try { done = await recordTrade(supabase, ctx, "purchase", lines, paid, contactId, "box", wait); }
      catch (e) {
        if (canKeepOffline(e)) { const r = resolvedTrade(e, lines, contactId); queue(r.lines, r.contactId); setBusy(false); return; }
        throw e;
      }
      notify("ok", done.replayed
        ? tr(`سُجّل هذا الاستلام من المحاولة السابقة برقم ${done.number} ولم يتكرر.`, `Already recorded by the previous attempt as ${done.number}; not duplicated.`)
        : tr(`استُلم ${qtyText(calc.pieces)} ${pieceName} من ${item.name}`, `Received ${qtyText(calc.pieces)} ${pieceName} of ${item.name}`));
      onDone();
      if (!done.replayed) openReceipt?.(done.invoiceId);
    } catch (e) { soft.note(e, sig); notify("err", e instanceof Error ? e.message : tr("حدث خطأ", "Something went wrong")); }
    setBusy(false);
  }

  const after = item.qtyMilli + calc.pieces;
  return (<>
    <Sheet title={tr(`استلام بضاعة: ${item.name}`, `Receive stock: ${item.name}`)} onClose={onClose}>
      <div className="space-y-3">
        {pack && (
          <div className="seg" role="group" aria-label={tr("الاستلام بـ", "Receive by")}>
            <button aria-pressed={byCarton} onClick={() => switchUnit(true)}>{tr(`كرتونة (${pack} ${pieceName})`, `Carton (${pack} ${pieceName})`)}</button>
            <button aria-pressed={!byCarton} onClick={() => switchUnit(false)}>{pieceName}</button>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <label className="block"><span className="mb-1 block text-sm text-[var(--muted)]">{byCarton ? tr("عدد الكراتين", "Cartons") : tr("الكمية", "Quantity")}</span>
            <input className="field num" inputMode={byCarton ? "numeric" : "decimal"} value={qty} onChange={(e) => setQty(e.target.value)} placeholder="1" /></label>
          <label className="block"><span className="mb-1 block text-sm text-[var(--muted)]">{byCarton ? tr("سعر شراء الكرتونة", "Cost per carton") : tr(`سعر شراء ${pieceName}`, `Cost per ${pieceName}`)}</span>
            <div className="flex min-w-0 gap-1.5">
              <input className={`field num min-w-0 flex-1 ${price ? "" : "!border-[var(--primary)]"}`} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="0"
                aria-label={`${byCarton ? tr("سعر شراء الكرتونة", "Cost per carton") : tr(`سعر شراء ${pieceName}`, `Cost per ${pieceName}`)} (${ctx.currency})`} />
            </div>
            <FxHint ctx={ctx} dual={dual} text={price} /></label>
        </div>

        <div className="tile space-y-1 p-3 text-sm">
          {byCarton && pack && calc.pieces > 0n && (
            <div className="flex justify-between gap-2"><span className="text-[var(--muted)]">{tr("يدخل المخزون", "Adds to stock")}</span>
              <span className="num font-semibold">{cartonsText(calc.qtyMilli / 1000n, lang)} = {qtyText(calc.pieces)} {pieceName}</span></div>
          )}
          <div className="flex justify-between gap-2"><span className="text-[var(--muted)]">{tr("الكمية بعد الاستلام", "Quantity after")}</span>
            <span className="num font-semibold">{qtyText(after)} {pieceName}</span></div>
          {calc.err && <p className="text-[var(--pome)]">{calc.err}</p>}
        </div>

        <div className="flex items-baseline justify-between px-1">
          <span className="font-semibold">{tr("المجموع", "Total")}</span>
          <DualPrice ctx={ctx} minor={calc.total} className="text-end text-2xl font-bold" subClassName="!text-sm" />
        </div>

        <div className="seg">
          <button aria-pressed={pay === "box"} onClick={() => setPay("box")}>{tr("من الصندوق", "From the box")}</button>
          <button aria-pressed={pay === "owner"} onClick={() => setPay("owner")}>{tr("من مالي", "My own money")}</button>
          <button aria-pressed={pay === "credit"} onClick={() => setPay("credit")}>{tr("دَين للمورد", "Supplier credit")}</button>
        </div>
        {pay === "owner" && (
          <p className="tile px-3 py-2 text-xs leading-5 text-[var(--muted)]">
            {tr("تدخل البضاعة المحل بقيمتها، ويُسجَّل المبلغ من مالك الخاص؛ لا يُخصم من الصندوق.", "The goods enter the shop at their value and the amount is recorded as your own money; nothing comes out of the cash box.")}
          </p>
        )}
        {credit && (
          <div className="space-y-2">
            <select className="field" value={personId} onChange={(e) => setPersonId(e.target.value)} aria-label={tr("المورد", "Supplier")}>
              <option value="">{tr("اختر المورد، أو أضف اسماً جديداً تحت", "Choose a supplier, or add a new name below")}</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            {!personId && <input className="field" value={newPerson} onChange={(e) => setNewPerson(e.target.value)} placeholder={tr("اسم مورد جديد", "New supplier name")} />}
            <input className="field num" inputMode="decimal" value={paidNow} onChange={(e) => setPaidNow(e.target.value)} placeholder={tr("دفعت له الآن (اختياري)", "Paid now (optional)")} />
          </div>
        )}
        <button onClick={submit} disabled={busy || calc.total <= 0n || !!calc.err} className="btn btn-primary w-full !min-h-12 text-base">
          {busy ? tr("جارِ الحفظ…", "Saving…") : tr("استلام وتحديث المخزون", "Receive and update stock")}
        </button>
      </div>
    </Sheet>
    {guard.view}
  </>);
}
