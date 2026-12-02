// الكرتونة: المخزون والتكلفة والفواتير تبقى بالقطعة دائماً. شراء N كرتونة يُرسل إلى الخادم
// على شكل قطع، ويُوزَّع سعر الكرتونة على القطع بسعر صحيح للقطعة وسطر «+1» للباقي،
// فيساوي مجموع الفاتورة (عدد الكراتين × سعر الكرتونة) بالضبط حتى آخر وحدة صغرى.
// معادلة الخادم للسطر: net = round(qty_milli × unit / 1000)؛ والكمية هنا قطع كاملة فلا تقريب.

export const MIN_PACK = 2;
export const MAX_PACK = 100000;

export type PieceLine = { qtyMilli: bigint; unitMinor: bigint };

/** Validates a pieces-per-carton value; null means "no carton". */
export function parsePackSize(text: string): number | null {
  const t = text.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  if (!t) return null;
  if (!/^[1-9][0-9]{0,5}$/.test(t)) throw new Error("عدد القطع في الكرتونة يكون رقماً صحيحاً");
  const n = Number(t);
  if (n < MIN_PACK || n > MAX_PACK) throw new Error(`الكرتونة تحوي من ${MIN_PACK} إلى ${MAX_PACK} قطعة`);
  return n;
}

export function isPack(pack: number | null | undefined): pack is number {
  return typeof pack === "number" && Number.isInteger(pack) && pack >= MIN_PACK && pack <= MAX_PACK;
}

/**
 * Cartons bought at a carton price, as piece lines whose total is exactly cartons × price:
 * total T over N pieces = q per piece with r pieces at q + 1 (q = floor(T / N), r = T mod N).
 */
export function cartonLines(cartonsMilli: bigint, pack: number, cartonMinor: bigint): PieceLine[] {
  if (!isPack(pack)) throw new Error("حدّد عدد القطع في الكرتونة");
  if (cartonsMilli <= 0n || cartonsMilli % 1000n !== 0n) throw new Error("عدد الكراتين يكون عدداً صحيحاً");
  if (cartonMinor <= 0n) throw new Error("اكتب سعر الكرتونة");
  const cartons = cartonsMilli / 1000n;
  const pieces = cartons * BigInt(pack);
  const total = cartons * cartonMinor;
  // Every piece needs a price of at least one minor unit (a purchase line of 0 is refused).
  if (total < pieces) throw new Error("سعر الكرتونة أقل من أصغر وحدة نقدية لكل قطعة");
  const q = total / pieces;
  const r = total % pieces;
  const out: PieceLine[] = [{ qtyMilli: (pieces - r) * 1000n, unitMinor: q }];
  if (r > 0n) out.push({ qtyMilli: r * 1000n, unitMinor: q + 1n });
  return out;
}

/** Exact sum of piece lines (whole pieces, so no rounding). */
export function piecesTotal(lines: PieceLine[]): bigint {
  return lines.reduce((t, l) => t + (l.qtyMilli * l.unitMinor) / 1000n, 0n);
}

/** Quantity in pieces split into whole cartons and the loose rest (both in milli). */
export function packBreakdown(qtyMilli: bigint, pack: number | null | undefined): { cartons: bigint; looseMilli: bigint } | null {
  if (!isPack(pack) || qtyMilli <= 0n) return null;
  const per = BigInt(pack) * 1000n;
  return { cartons: qtyMilli / per, looseMilli: qtyMilli % per };
}
