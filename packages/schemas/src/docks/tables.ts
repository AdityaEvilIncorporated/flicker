import { z } from 'zod';
import { change, read, refusal, type Callable } from './call';
import { id, ids, moment, name, note } from './common';

export const tableView = z.strictObject({
  tableId: id,
  name,
  section: name.nullable(),
  seats: z.int().min(1).max(200),
  /** Null when the table is free. */
  sittingId: id.nullable(),
});
export type TableView = z.infer<typeof tableView>;

/** One party's visit, from being seated until a waiter frees the table. */
export const sitting = z.strictObject({
  sittingId: id,
  /** Where they sit now, the main table first. */
  tables: z
    .array(z.strictObject({ tableId: id, name }))
    .min(1)
    .max(50),
  /** Sittings that were merged into this one. Their orders and calls now belong here. */
  mergedSittingIds: ids,
  startedAt: moment,
  /** Set once the table is freed. Nothing can be added after that. */
  endedAt: moment.nullable(),
  /** The waiter who last looked after them. */
  handlerStaffId: id.nullable(),
});
export type Sitting = z.infer<typeof sitting>;

export const issueKind = z.enum(['late', 'wrong_item', 'quality', 'not_ordered', 'other']);

const notFound = refusal('not_found');
const tableClosed = refusal('table_closed');

export const tablesCalls = {
  /** Every table in use, in floor order. Archived tables are left out. */
  listTables: read({}, z.strictObject({ tables: z.array(tableView).max(500) }), []),

  /**
   * The sitting at a table now (null when it is free), or one sitting by id, also after it ended.
   * Asking for a merged sitting gives the one it became part of.
   */
  readSitting: read(
    {
      by: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('table'), tableId: id }),
        z.strictObject({ kind: z.literal('sitting'), sittingId: id }),
      ]),
    },
    z.strictObject({ sitting: sitting.nullable() }),
    [notFound],
  ),

  /**
   * Starts a sitting, for an order at a table nobody marked as seated. If there is one already, by a
   * waiter or another phone a moment earlier, the answer is that one: use the id in the answer.
   */
  openSitting: change({ sittingId: id, tableId: id }, z.strictObject({ sitting }), [
    notFound,
    tableClosed,
  ]),

  /** Tells the floor about a problem at a table. */
  reportIssue: change(
    {
      issueId: id,
      sittingId: id,
      kind: issueKind,
      orderId: id.nullable(),
      lineId: id.nullable(),
      note,
    },
    z.strictObject({ issueId: id }),
    [notFound, tableClosed],
  ),
};
export type TablesCalls = Callable<typeof tablesCalls>;

/**
 * The record is what the name's second word says. `tables.sitting.merged` is about the sitting that
 * ended by joining another; `readSitting` with its id gives the one that goes on.
 */
export const tablesEvents = [
  'tables.table.changed',
  'tables.sitting.started',
  'tables.sitting.moved',
  'tables.sitting.merged',
  'tables.sitting.ended',
  'tables.issue.reported',
  'tables.issue.closed',
] as const;
