// «صوّر دفترك القديم»: turns two readings of a debt-book page into rows for the shopkeeper to check.
// Nothing here is saved. A row can be saved only after its amount is complete and it was confirmed by hand.
import { plainName } from "./mistake-guard.ts";
import { parseMinor } from "./money.ts";
import { alike, pairUp, readAmount } from "./two-readings.ts";

export const MAX_ROWS = 80;

export type NotebookRow = {
  id: number; name: string;
  /** The other reading of the name, when it differs. */
  otherName: string | null;
  /** Digits both readings agree on, or "" for the shopkeeper to fill in. */
  amount: string;
  /** What the readings saw when they did not agree. */
  hints: string[];
  /** Crossed out in the book (in either reading): not a debt any more unless the shopkeeper says so. */
  struck: boolean;
  /** Top and bottom of the line in the picture, 0 to 1. */
  band: [number, number] | null;
};
export type NotebookPage = { kind: "list" | "one_person" | "other"; rows: NotebookRow[]; total: string | null };

type Raw = { name: string; amount: string; struck: boolean; box: number[] | null };

function rawRows(read: unknown): Raw[] {
  const rows = (read as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, MAX_ROWS).flatMap((r) => {
    if (!r || typeof r !== "object") return [];
    const x = r as Record<string, unknown>;
    const name = typeof x.name === "string" ? x.name.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    const amount = typeof x.amount === "string" ? x.amount.trim().slice(0, 40) : "";
    if (!name && !amount) return [];
    const b = x.box_2d;
    const box = Array.isArray(b) && b.length === 4 && b.every((n) => typeof n === "number" && n >= 0 && n <= 1000) && b[2] > b[0] ? (b as number[]) : null;
    return [{ name, amount, struck: x.struck === true, box }];
  });
}

/** The same line: a similar name, or (when a name was read badly) the same amount at the same height. */
function sameRow(a: Raw, b: Raw): number {
  const names = alike(a.name, b.name);
  const amounts = readAmount(a.amount) !== null && readAmount(a.amount) === readAmount(b.amount);
  const near = a.box && b.box ? Math.abs((a.box[0] + a.box[2]) / 2 - (b.box[0] + b.box[2]) / 2) < 30 : false;
  if (names >= 0.6) return names * 3 + (amounts ? 2 : 0) + (near ? 1 : 0);
  return near && amounts ? 1 : 0;
}

export function mergePage(reads: unknown): NotebookPage {
  const [a, b] = Array.isArray(reads) ? reads : [];
  const kindOf = (r: unknown) => (r as { page_kind?: unknown } | null)?.page_kind;
  const rows = pairUp(rawRows(a), rawRows(b), sameRow).slice(0, MAX_ROWS).map(([x, y], id): NotebookRow => {
    const one = (x ?? y)!;
    const seen = [x, y].map((r) => (r ? readAmount(r.amount) : null));
    const agreed = seen[0] !== null && seen[0] === seen[1];
    const names = [x?.name ?? "", y?.name ?? ""].filter(Boolean);
    return {
      id, name: names[0] ?? "", otherName: names.length === 2 && plainName(names[0]) !== plainName(names[1]) ? names[1] : null,
      amount: agreed ? seen[0]! : "",
      hints: agreed ? [] : [...new Set(seen.filter((v): v is string => v !== null))],
      struck: !!x?.struck || !!y?.struck,
      band: one.box ? [one.box[0] / 1000, one.box[2] / 1000] : null,
    };
  });
  const totals = [a, b].map((r) => readAmount((r as { total?: unknown } | null)?.total));
  const kind = kindOf(a) === "other" && kindOf(b) === "other" ? "other" : kindOf(a) === "one_person" || kindOf(b) === "one_person" ? "one_person" : "list";
  return { kind: rows.length ? kind : "other", rows, total: totals[0] !== null && totals[0] === totals[1] ? totals[0] : null };
}

/**
 * The amount in the shop's minor units, or null when it is not a complete number. A book kept in the
 * old lira is divided by 100 exactly; an amount that does not divide exactly is refused, not rounded.
 */
export function rowMinor(text: string, oldLira: boolean, decimals: number): bigint | null {
  const digits = readAmount(text);
  if (digits === null) return null;
  let v: bigint;
  try { v = parseMinor(digits, decimals); } catch { return null; }
  if (v <= 0n) return null;
  if (!oldLira) return v;
  return v % 100n === 0n ? v / 100n : null;
}

/** Rows whose name is written twice on the page: their debts may belong together, so neither is saved as is. */
export function repeatedNames(rows: Array<{ id: number; name: string }>): Set<number> {
  const seen = new Map<string, number[]>();
  for (const r of rows) { const k = plainName(r.name); if (k) seen.set(k, [...(seen.get(k) ?? []), r.id]); }
  return new Set([...seen.values()].filter((ids) => ids.length > 1).flat());
}
