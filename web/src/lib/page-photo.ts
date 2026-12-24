// The photographed page as a picture for the screen. It stays in the phone's memory while the sheet is open.
const MAX_SIDE = 2200;

async function draw(from: string, quarter: boolean): Promise<string> {
  // An <img> applies the photo's own rotation.
  const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error("photo")); i.src = from; });
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = document.createElement("canvas");
  c.width = quarter ? h : w; c.height = quarter ? w : h;
  const g = c.getContext("2d");
  if (!g) throw new Error("photo");
  if (quarter) { g.translate(h, 0); g.rotate(Math.PI / 2); }
  g.drawImage(img, 0, 0, w, h);
  const url = c.toDataURL("image/jpeg", 0.88);
  if (url.length < 100) throw new Error("photo");
  return url;
}

export async function openPage(file: Blob): Promise<string> {
  const from = URL.createObjectURL(file);
  try { return await draw(from, false); } finally { URL.revokeObjectURL(from); }
}
/** A quarter turn clockwise, for a page photographed sideways. */
export const turnPage = (url: string): Promise<string> => draw(url, true);
