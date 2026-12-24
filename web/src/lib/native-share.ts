// Sharing and opening links from the shop screens, both in the Android app and in a browser.
import { Capacitor } from "@capacitor/core";
import { whatsappLink } from "./share.ts";

export function isNative(): boolean {
  return Capacitor.isNativePlatform();
}

/** Opens an external link (WhatsApp, phone). In the app the system opens the right app for it. */
export function openExternal(url: string): void {
  if (isNative() || url.startsWith("tel:")) window.location.href = url;
  else window.open(url, "_blank", "noopener");
}

/** The seller changed his mind on the share sheet («Share canceled» in the app): not an error. */
export const isShareCancel = (e: unknown): boolean => e instanceof Error && (e.name === "AbortError" || /^share cancell?ed$/i.test(e.message.trim()));

/** Shares plain text: Android share sheet (WhatsApp, Telegram, a printer app…), the browser's, or WhatsApp. */
export async function shareText(title: string, text: string): Promise<void> {
  if (isNative()) {
    const { Share } = await import("@capacitor/share");
    try { await Share.share({ title, text, dialogTitle: title }); } catch (e) { if (!isShareCancel(e)) throw e; }
    return;
  }
  const nav = navigator as Navigator & { share?: (d: { title?: string; text?: string }) => Promise<void> };
  if (nav.share) {
    try { await nav.share({ title, text }); return; } catch (e) {
      if (isShareCancel(e)) return;
    }
  }
  openExternal(whatsappLink(null, text));
}
