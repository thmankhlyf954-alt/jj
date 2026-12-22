// The server answers with 1,000 rows at most and says nothing about the rest, so a list that can grow
// is read page by page. The query must have an order without ties (end it with an id).

export const ROWS_PAGE = 1000;
const MAX_PAGES = 200;

type Reply = { data: unknown; error: { message: string; code?: string } | null };

/** Every row, or the error: never a part of the list as if it were all of it. */
export async function allRows<T = Record<string, unknown>>(page: (from: number, to: number) => PromiseLike<Reply>): Promise<{ data: T[] | null; error: Reply["error"] }> {
  const rows: T[] = [];
  for (let i = 0; i < MAX_PAGES; i++) {
    const { data, error } = await page(i * ROWS_PAGE, (i + 1) * ROWS_PAGE - 1);
    if (error) return { data: null, error };
    const got = (data ?? []) as T[];
    rows.push(...got);
    if (got.length < ROWS_PAGE) return { data: rows, error: null };
  }
  return { data: null, error: { message: "too many rows to load" } };
}
