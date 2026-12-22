"use client";
// «رابط الديون»: the link and barcode of one customer's debt page, to send or to let them scan.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Image as ImageIcon, Link2Off, RefreshCw, Share2 } from "lucide-react";
import qrcode from "qrcode-generator";
import { contactDebtLink, debtPath } from "@/lib/debt-link";
import { isNative, openExternal, shareText } from "@/lib/native-share";
import { dialCodeFor, normalizePhone, whatsappLink } from "@/lib/share";
import { shareNodeAsImage } from "@/lib/share-image";
import type { ShopContext } from "@/lib/shop";
import { siteUrl } from "@/lib/site";
import { supabase } from "@/lib/supabase";
import { useTr } from "@/components/premium/i18n";
import { Sheet, type Notify } from "./ShopScreens";

/** Black on white in both themes: phone cameras need the contrast. */
function Qr({ text, label }: { text: string; label: string }) {
  const { d, n } = useMemo(() => {
    const q = qrcode(0, "M");
    q.addData(text); q.make();
    const size = q.getModuleCount();
    let path = "";
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (q.isDark(r, c)) path += `M${c + 4} ${r + 4}h1v1h-1z`;
    return { d: path, n: size + 8 };
  }, [text]);
  return <svg viewBox={`0 0 ${n} ${n}`} width={232} height={232} role="img" aria-label={label} shapeRendering="crispEdges"><rect width={n} height={n} fill="#fff" /><path d={d} fill="#000" /></svg>;
}

export function DebtLinkSheet({ ctx, contact, notify, onClose }: { ctx: ShopContext; contact: { id: string; name: string; phone: string | null }; notify: Notify; onClose: () => void }) {
  const tr = useTr();
  // undefined: loading; null: stopped.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<"renew" | "stop" | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const mayChange = ["owner", "admin", "accountant"].includes(ctx.role);

  const run = useCallback(async (action: "open" | "renew" | "stop") => {
    setBusy(true); setFailed(false);
    try { setToken(await contactDebtLink(supabase, ctx.orgId, contact.id, action)); setAsk(null); }
    catch (e) { if (action === "open") setFailed(true); notify("err", e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  }, [ctx.orgId, contact.id, notify]);
  useEffect(() => { void run("open"); }, [run]);

  const url = token ? siteUrl(debtPath(token), isNative(), window.location.origin) : "";
  const text = tr(`مرحباً ${contact.name}، هذا رابط حسابك لدى ${ctx.orgName}: ديونك والمسدد منها والباقي.\n${url}`, `Hello ${contact.name}, this is your account at ${ctx.orgName}: your debts, what you paid and what is left.\n${url}`);
  const phone = normalizePhone(contact.phone, dialCodeFor(ctx.currency));
  const problem = (e: unknown) => notify("err", e instanceof Error ? e.message : String(e));
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); notify("ok", tr("نُسخ الرابط.", "Link copied.")); }
    catch { notify("err", tr("تعذر النسخ. استخدم «مشاركة».", "Could not copy. Use Share.")); }
  };

  return (
    <Sheet title={tr(`رابط ديون ${contact.name}`, `Debt link: ${contact.name}`)} onClose={onClose}>
      {failed ? (
        <div className="py-8 text-center">
          <p className="mb-3 font-semibold">{tr("تعذر تجهيز الرابط.", "Could not prepare the link.")}</p>
          <button type="button" className="btn btn-soft" disabled={busy} onClick={() => void run("open")}>{tr("إعادة المحاولة", "Try again")}</button>
        </div>
      ) : token === undefined ? <p className="py-12 text-center text-[var(--p-muted)]" role="status">{tr("جارِ التجهيز…", "Preparing…")}</p>
      : token === null ? (
        <div className="py-6 text-center">
          <p className="font-bold">{tr("رابط هذا الزبون متوقف", "This customer's link is off")}</p>
          <p className="mt-1 text-[13.5px] text-[var(--p-muted)]">{tr("لا يستطيع أحد فتح الرابط القديم.", "Nobody can open the old link.")}</p>
          {mayChange && <button type="button" className="btn btn-primary mt-4 w-full" disabled={busy} onClick={() => void run("renew")}>{tr("إنشاء رابط جديد", "Make a new link")}</button>}
        </div>
      ) : (
        <div className="space-y-3 pb-2">
          <div ref={card} className="mx-auto w-fit rounded-2xl p-4 text-center" style={{ background: "#fff", color: "#0F1B33" }}>
            <div className="max-w-[232px] break-words text-[15px] font-bold">{ctx.orgName}</div>
            <Qr text={url} label={tr("باركود صفحة الديون", "Barcode of the debt page")} />
            <div className="max-w-[232px] break-words text-[13px]">{tr("امسح الباركود لترى حسابك", "Scan to see your account")}<b className="block">{contact.name}</b></div>
          </div>
          <p className="text-center text-[13px] leading-6 text-[var(--p-muted)]">{tr("يرى الزبون ديونه والمسدد والباقي وأغراضه بسعر القطعة فقط. لا يرى سعر الجملة ولا ربحك.", "The customer sees their debts, what is settled and left, and the piece price only. Not your wholesale price or profit.")}</p>
          <button type="button" className="btn w-full !min-h-12 !bg-[#0F8A4B] text-base font-bold !text-white" onClick={() => openExternal(whatsappLink(phone, text))}>{tr("إرسال بواتساب", "Send on WhatsApp")}</button>
          <div className="grid grid-cols-3 gap-2">
            <button type="button" className="btn btn-soft !px-2 text-sm" onClick={() => void copy()}><Copy className="h-4 w-4" />{tr("نسخ", "Copy")}</button>
            <button type="button" className="btn btn-soft !px-2 text-sm" onClick={() => void shareText(tr("رابط الديون", "Debt link"), text).catch(problem)}><Share2 className="h-4 w-4" />{tr("مشاركة", "Share")}</button>
            <button type="button" className="btn btn-soft !px-2 text-sm" onClick={() => { if (card.current) void shareNodeAsImage(card.current, `${tr("باركود", "barcode")}-${contact.name}.png`, tr("باركود الديون", "Debt barcode")).catch(problem); }}><ImageIcon className="h-4 w-4" />{tr("صورة", "Picture")}</button>
          </div>
          <p className="text-center text-[12.5px] text-[var(--p-muted)]">{tr("كل من يملك الرابط يرى هذا الدين، فأرسله للزبون نفسه.", "Anyone with the link sees this debt, so send it to the customer only.")}</p>
          {mayChange && (ask ? (
            <div className="rounded-2xl border border-[var(--p-red)] p-3 text-center" role="alertdialog" aria-label={tr("تأكيد", "Confirm")}>
              <p className="text-[14px] font-semibold">{ask === "stop" ? tr("إيقاف الرابط؟ لن يفتح عند الزبون بعد الآن.", "Stop the link? It will no longer open for the customer.") : tr("تغيير الرابط؟ القديم يتوقف، وعليك إرسال الجديد.", "Replace the link? The old one stops and you must send the new one.")}</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <button type="button" className="btn btn-pome" disabled={busy} onClick={() => void run(ask)}>{tr("نعم", "Yes")}</button>
                <button type="button" className="btn btn-soft" onClick={() => setAsk(null)}>{tr("لا", "No")}</button>
              </div>
            </div>
          ) : (
            <div className="flex justify-center gap-6 text-[13px] font-semibold">
              <button type="button" className="flex min-h-11 items-center gap-1.5 text-[var(--p-royal)]" onClick={() => setAsk("renew")}><RefreshCw className="h-4 w-4" />{tr("تغيير الرابط", "Replace link")}</button>
              <button type="button" className="flex min-h-11 items-center gap-1.5 text-[var(--p-red)]" onClick={() => setAsk("stop")}><Link2Off className="h-4 w-4" />{tr("إيقاف الرابط", "Stop link")}</button>
            </div>
          ))}
        </div>
      )}
    </Sheet>
  );
}
