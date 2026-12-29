import { NOT_STORABLE, recordId, storable } from '@flicker/schemas';
import { z } from 'zod';

/**
 * What a device saves without internet and sends later, read by the server and by the screens that
 * show or pass on such a record. It runs in both, so nothing here may import either.
 */

/** Lower case, as Postgres gives it back, so that one id is always one text. */
export const id = recordId.toLowerCase();
/** Short enough for a tile. */
export const shortName = z.string().trim().min(1).max(40).refine(storable, NOT_STORABLE);
export const guests = z.int().min(1).max(999).nullable();
/** As many as one sitting's record can name. */
export const MAX_TABLES_OF_A_PARTY = 50;
export const distinct = <T>(key: (entry: T) => string) =>
  [(list: readonly T[]) => new Set(list.map(key)).size === list.length, 'The same twice'] as const;

/** The name is only for people who read the record. The server goes by the id. */
const table = z.strictObject({ tableId: id, name: shortName });
export type TableRef = z.output<typeof table>;
/** The main table first. */
const tables = z
  .array(table)
  .min(1)
  .max(MAX_TABLES_OF_A_PARTY)
  .refine(...distinct((t: { tableId: string }) => t.tableId));

/**
 * The party's own sitting and those that had joined it, as the device showed them. Others can be
 * seated at the same table and join it later, and a record about the party of before is not about them.
 */
const sittings = z.array(id).min(1).max(500);

/** The record's own id is the new sitting's. */
export const offlineSeat = z.strictObject({ table, guests });
/** `from` is where the device showed them, so that a move made meanwhile is not undone. */
export const offlineMove = z.strictObject({ sittingId: id, sittings, from: tables, to: tables });
/** The party `sittingId`, at `tables`, joins `into`, at `intoTables`. */
export const offlineMerge = z.strictObject({
  sittingId: id,
  into: id,
  tables,
  intoTables: tables,
});
export const offlineFree = z.strictObject({
  sittingId: id,
  sittings,
  /** Where the device showed them. */
  tables,
  /** The waiter knows that something paid was not served. */
  unservedOk: z.boolean(),
  /** The bill was only marked due by hand, and the waiter says that it was paid. */
  paid: z.boolean(),
});

export type OfflineSeat = z.output<typeof offlineSeat>;
export type OfflineMove = z.output<typeof offlineMove>;
export type OfflineMerge = z.output<typeof offlineMerge>;
export type OfflineFree = z.output<typeof offlineFree>;
