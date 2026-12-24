// The rows typed from an old debt book and not saved yet, kept on this phone (under sama-cache:, so
// they are removed at sign-out). Each keeps its key and state: a row already sent is only ever sent
// again as the very same one.
export type DraftRow = {
  id: number; name: string; amount: string; minor: bigint;
  /** One key for the life of the row: sending it again can never add the customer twice. */
  key: string;
  /** sent: it left the phone and no answer is known, so it is locked and may only be sent again as it is. */
  state: "edit" | "sent" | "saved";
};
export type Draft = { oldLira: boolean; rows: DraftRow[] };
type KV = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const at = (org: string, currency: string) => `sama-cache:notebook:${org}:${currency}`;
const store = (): KV | null => { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } };

export function saveDraft(org: string, currency: string, d: Draft, kv: KV | null = store()): void {
  try { kv?.setItem(at(org, currency), JSON.stringify({ oldLira: d.oldLira, rows: d.rows.map((r) => ({ id: r.id, name: r.name, amount: r.amount, minor: r.minor.toString(), key: r.key, state: r.state })) })); } catch { /* storage full: the screen still has them */ }
}
export function dropDraft(org: string, currency: string, kv: KV | null = store()): void {
  try { kv?.removeItem(at(org, currency)); } catch { /* nothing kept */ }
}
/** The answer to a row sent by a sheet that is closed by now: only that row changes in what is kept. */
export function settleRow(org: string, currency: string, row: DraftRow, kv: KV | null = store()): void {
  const d = readDraft(org, currency, kv);
  if (!d?.rows.some((r) => r.key === row.key)) return;
  const rows = d.rows.flatMap((r) => (r.key !== row.key ? [r] : row.state === "saved" ? [] : [{ ...r, state: row.state }]));
  if (rows.length) saveDraft(org, currency, { ...d, rows }, kv); else dropDraft(org, currency, kv);
}
/** Null when there is nothing, or when what is there is not complete and exact. */
export function readDraft(org: string, currency: string, kv: KV | null = store()): Draft | null {
  try {
    const d = JSON.parse(kv?.getItem(at(org, currency)) ?? "null") as { oldLira?: unknown; rows?: unknown } | null;
    if (!d || typeof d.oldLira !== "boolean" || !Array.isArray(d.rows)) return null;
    const rows = (d.rows as Array<Record<string, unknown>>).flatMap((r): DraftRow[] =>
      typeof r?.id === "number" && typeof r.name === "string" && r.name && typeof r.amount === "string" && typeof r.minor === "string" && /^[1-9]\d{0,17}$/.test(r.minor)
        && typeof r.key === "string" && /^notebook-[0-9a-f]{32}$/.test(r.key) && (r.state === "edit" || r.state === "sent")
        ? [{ id: r.id, name: r.name, amount: r.amount, minor: BigInt(r.minor), key: r.key, state: r.state }] : []);
    return rows.length ? { oldLira: d.oldLira, rows } : null;
  } catch { return null; }
}
