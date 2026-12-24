// Sends a rendered screen part (the statement «paper») as a PNG picture: the Android share sheet
// in the app (WhatsApp shows it as a photo), the browser's share with files, or a download.
import { isNative } from "./native-share.ts";
import { isShareCancel } from "./share.ts";

/** Elements marked stmt-noprint (buttons, notes) are left out of the picture. */
const keep = (n: HTMLElement) => !(n.classList && n.classList.contains("stmt-noprint"));

async function nodeToPng(node: HTMLElement): Promise<string> {
  const { toPng } = await import("html-to-image");
  // A first pass loads fonts and images; the second is the sharp, complete one.
  await toPng(node, { pixelRatio: 1, backgroundColor: "#ffffff", filter: keep, cacheBust: true }).catch(() => undefined);
  return toPng(node, { pixelRatio: 2, backgroundColor: "#ffffff", filter: keep, cacheBust: true });
}

export async function shareNodeAsImage(node: HTMLElement, fileName: string, title: string): Promise<void> {
  const dataUrl = await nodeToPng(node);
  const safe = fileName.replace(/[^\w؀-ۿ.-]+/g, "_").slice(0, 80) || "sama.png";
  if (isNative()) {
    const [{ Filesystem, Directory }, { Share }] = await Promise.all([import("@capacitor/filesystem"), import("@capacitor/share")]);
    const saved = await Filesystem.writeFile({ path: safe, data: dataUrl.split(",")[1], directory: Directory.Cache });
    try { await Share.share({ title, files: [saved.uri], dialogTitle: title }); } catch (e) { if (!isShareCancel(e)) throw e; }
    return;
  }
  const blob = await (await fetch(dataUrl)).blob();
  const file = new File([blob], safe, { type: "image/png" });
  const nav = navigator as Navigator & { canShare?: (d: { files: File[] }) => boolean; share?: (d: { files: File[]; title?: string }) => Promise<void> };
  if (nav.canShare?.({ files: [file] }) && nav.share) {
    try { await nav.share({ files: [file], title }); return; } catch (e) { if (isShareCancel(e)) return; }
  }
  // A blob link inside the page keeps the file name (a bare data: link saves as "download").
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  // Some browsers drop a non-Latin file name and save "download" with no extension.
  a.href = url; a.download = /^[\x20-\x7e]+$/.test(safe) ? safe : `sama-${new Date().toISOString().slice(0, 10)}-${Date.now() % 100000}.png`; a.style.display = "none";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
