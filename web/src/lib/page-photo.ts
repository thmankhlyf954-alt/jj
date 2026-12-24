// A photographed page as a JPEG the reader accepts, upright and sharp enough for handwriting.
export type PagePhoto = { b64: string; url: string; width: number; height: number };
const MAX_SIDE = 2200;
const MAX_B64 = 5_000_000;

export async function pageToJpeg(file: Blob): Promise<PagePhoto> {
  const from = URL.createObjectURL(file);
  try {
    // An <img> applies the photo's own rotation; the canvas then keeps it upright for both the reader and the screen.
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("photo")); i.src = from; });
    for (const [side, quality] of [[MAX_SIDE, 0.88], [1800, 0.82], [1400, 0.75]] as const) {
      const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * scale)); c.height = Math.max(1, Math.round(img.naturalHeight * scale));
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      const url = c.toDataURL("image/jpeg", quality);
      const b64 = url.split(",")[1] ?? "";
      if (b64 && b64.length <= MAX_B64) return { b64, url, width: c.width, height: c.height };
    }
    throw new Error("photo");
  } finally { URL.revokeObjectURL(from); }
}
