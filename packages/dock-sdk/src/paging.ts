import { recordId } from '@flicker/schemas';
import { z } from 'zod';

export const PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

/**
 * What a list route accepts, from the address or from a search body. `after` is the id of the last
 * record the screen already has.
 */
export const pageInput = z.strictObject({
  after: recordId.optional(),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(PAGE_SIZE),
});

export type PageInput = z.output<typeof pageInput>;

export interface Page<Row> {
  readonly rows: readonly Row[];
  /** Send this back as `after` for the next page. Null on the last page. */
  readonly next: string | null;
}

/** Ask the database for `limit + 1` rows: the extra one only tells whether there is a next page. */
export function toPage<Row extends { readonly id: string }>(
  found: readonly Row[],
  limit: number,
): Page<Row> {
  const rows = found.slice(0, limit);
  return { rows, next: found.length > limit ? (rows.at(-1)?.id ?? null) : null };
}
