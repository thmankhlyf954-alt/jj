// Server search in the invoice log, so an old invoice is found without paging through thousands.

/** Lowercase, Western digits: so «فاتورة ٢٠٢٦» and "2026" both match. */
export function normSearch(s: string): string {
  return s.trim().toLowerCase().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

/**
 * PostgREST `or` filter matching the invoice number or the name, or null when nothing searchable
 * is left. Characters with a meaning in the filter syntax or in LIKE are dropped, never sent.
 */
export function invoiceSearchFilter(query: string): string | null {
  const q = normSearch(query).replace(/[%_*,()"'\\:.]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  if (q.length < 2) return null;
  const v = `"*${q}*"`;
  return `number.ilike.${v},party_name.ilike.${v}`;
}

/** Joins the loaded page and the server's matches: no repeats, newest first. */
export function mergeById<T extends { id: string; created_at: string }>(a: T[], b: T[]): T[] {
  const seen = new Map<string, T>();
  for (const r of [...a, ...b]) if (!seen.has(r.id)) seen.set(r.id, r);
  return [...seen.values()].sort((x, y) => (x.created_at < y.created_at ? 1 : x.created_at > y.created_at ? -1 : 0));
}
