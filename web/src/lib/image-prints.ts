// Image prints of the shop's items: saved on the server, with a copy on the phone so that
// recognising an item works without internet. The copy lives in IndexedDB (it can be several
// megabytes, too large for localStorage) and is downloaded again only when the server's
// signature changes.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ShopContext } from "./shop";
import { IMAGE_MODEL, packPrint, unpackPrint, type ImagePrint, type PackedPrint } from "./image-match";

type Row = { id: string; product_id: string; vec: string; scale: number };
type Cached = { signature: string; rows: Row[] };

const DB = "sama-image-prints";
const STORE = "prints";
const keyOf = (orgId: string) => `sama-image-prints-${orgId}-${IMAGE_MODEL}`;

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function readCache(orgId: string): Promise<Cached | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(STORE, "readonly").objectStore(STORE).get(keyOf(orgId));
      req.onsuccess = () => resolve((req.result as Cached | undefined) ?? null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function writeCache(orgId: string, value: Cached | null): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const store = db.transaction(STORE, "readwrite").objectStore(STORE);
      const req = value ? store.put(value, keyOf(orgId)) : store.delete(keyOf(orgId));
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch { resolve(); }
  });
}

function toPrints(rows: Row[]): ImagePrint[] {
  const out: ImagePrint[] = [];
  for (const r of rows) {
    try { out.push({ productId: r.product_id, vec: unpackPrint({ vec: r.vec, scale: Number(r.scale) }) }); } catch { /* skip a damaged row */ }
  }
  return out;
}

/**
 * The organization's prints for matching. Online: checks the signature and downloads only if it
 * changed. Offline (or on any server error): the copy on the phone, which may be empty.
 * `fromPhone` is true when the answer did not come from a fresh check with the server.
 */
export async function loadImagePrints(sb: SupabaseClient, ctx: ShopContext): Promise<{ prints: ImagePrint[]; fromPhone: boolean }> {
  const cached = await readCache(ctx.orgId);
  try {
    const sig = await sb.rpc("product_image_prints_signature", { p_org: ctx.orgId, p_model: IMAGE_MODEL });
    if (sig.error || typeof sig.data !== "string") throw new Error(sig.error?.message ?? "signature");
    if (cached && cached.signature === sig.data) return { prints: toPrints(cached.rows), fromPhone: false };
    const list = await sb.rpc("list_product_image_prints", { p_org: ctx.orgId, p_model: IMAGE_MODEL });
    if (list.error) throw new Error(list.error.message);
    const rows = (list.data ?? []) as Row[];
    await writeCache(ctx.orgId, { signature: sig.data, rows });
    return { prints: toPrints(rows), fromPhone: false };
  } catch {
    return { prints: cached ? toPrints(cached.rows) : [], fromPhone: true };
  }
}

/** Replaces the photos of one item (1 to 5 vectors). */
export async function saveItemPrints(sb: SupabaseClient, ctx: ShopContext, productId: string, vectors: Float32Array[]): Promise<number> {
  const prints: PackedPrint[] = vectors.map(packPrint);
  const { data, error } = await sb.rpc("save_product_image_prints", { p_org: ctx.orgId, p_product: productId, p_model: IMAGE_MODEL, p_prints: prints });
  if (error) throw new Error(`لم تُحفظ صور القطعة: ${error.message}`);
  return Number(data);
}

export async function clearItemPrints(sb: SupabaseClient, ctx: ShopContext, productId: string): Promise<void> {
  const { error } = await sb.rpc("clear_product_image_prints", { p_org: ctx.orgId, p_product: productId });
  if (error) throw new Error(`لم تُحذف صور القطعة: ${error.message}`);
}

/** How many photos of this item are saved for the current model (0 when unknown). */
export async function countItemPrints(sb: SupabaseClient, ctx: ShopContext, productId: string): Promise<number> {
  const { count, error } = await sb.from("product_image_prints").select("id", { count: "exact", head: true })
    .eq("org_id", ctx.orgId).eq("product_id", productId).eq("model", IMAGE_MODEL);
  return error ? 0 : count ?? 0;
}
