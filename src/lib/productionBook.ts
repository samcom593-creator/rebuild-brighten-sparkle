/**
 * Helpers for the Book of Business page (src/pages/MyDeals.tsx), 2026-10-15
 * Galaxy OS map finding F09.
 *
 * Plain data in, plain data out, so the page's paging contract can be proven in
 * vitest without a browser or a database: the "next server range in the same
 * order" for the book, keyed on (posted_date desc, row_key asc).
 *
 * OVERHAUL-book (2026-10-29): the ten status-tile buckets and the Production by
 * Agency periods that lived here went with the sections they drew. Where a
 * policy stands is src/lib/bookStanding.ts, counted by the database.
 */

/** Display 60 policies and request one extra to detect the next page below the server's 1,000-row cap. */
export const DEALS_PAGE_SIZE = 60;

/** The order every page of the book is read in. posted_date has ties (about 220 dates on 2026-10-15), so row_key breaks them. */
export type DealsCursor = { posted_date: string | null; row_key: string };

/**
 * Quote a value for a PostgREST logic-tree filter. Reserved characters
 * (comma, dot, colon, parentheses) and spaces must sit inside double quotes;
 * a backslash escapes a quote or a backslash inside them.
 */
export function quoteFilterValue(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function dealsCursorAfter(row: DealsCursor): DealsCursor {
  return { posted_date: row.posted_date, row_key: row.row_key };
}

/**
 * The `.or()` expression that selects every row strictly after `cursor` in
 * (posted_date desc nulls last, row_key asc) order. Rows with no posted_date
 * sort last, so a cursor with a date still has to admit them.
 */
export function dealsPageCursorFilter(cursor: DealsCursor, oldest = false): string {
  const key = quoteFilterValue(cursor.row_key);
  if (cursor.posted_date === null) return `and(posted_date.is.null,row_key.gt.${key})`;
  const day = quoteFilterValue(cursor.posted_date);
  return `posted_date.${oldest ? "gt" : "lt"}.${day},and(posted_date.eq.${day},row_key.gt.${key}),posted_date.is.null`;
}

/** Resume after the last displayed row so the lookahead becomes the first row of the next page. */
export function bookPageFromRows<Row extends DealsCursor>(response: Row[]) {
  const rows = response.slice(0, DEALS_PAGE_SIZE);
  const next = response.length > DEALS_PAGE_SIZE ? dealsCursorAfter(rows[DEALS_PAGE_SIZE - 1]) : null;
  return { rows, next };
}

/** Only native and shared production rows point back to a posted deal. */
export function postedDealId(rowKey: string) {
  const id = rowKey.replace(/^shared-deal:/, "");
  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id) ? id : null;
}
