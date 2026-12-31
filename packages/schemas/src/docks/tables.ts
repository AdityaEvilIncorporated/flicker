import { z } from 'zod';
import { change, read, readWhenOn, refusal, type Callable } from './call';
import { id, ids, moment, name, note } from './common';

export const tableView = z.strictObject({
  tableId: id,
  name,
  section: name.nullable(),
  seats: z.int().min(1).max(200),
  /** Null when the table is free. */
  sittingId: id.nullable(),
  /** To try things out: never for real guests, and nothing at it is counted. */
  practice: z.boolean().optional(),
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
  /** They sit at practice tables. Their orders are practice too, and never counted. */
  practice: z.boolean().optional(),
});
export type Sitting = z.infer<typeof sitting>;

export const issueKind = z.enum(['late', 'wrong_item', 'quality', 'not_ordered', 'other']);

/** For a table: never there, or archived. */
const notFound = refusal('not_found');

export const tablesCalls = {
  /** Every table in use, in floor order. Archived tables are left out. */
  listTables: readWhenOn(
    ['staff', 'event'],
    z.strictObject({}),
    z.strictObject({ tables: z.array(tableView).max(500) }),
    [],
  ),

  /**
   * The sitting at a table now (null when it is free), or one sitting by id, also after it ended.
   * Asking for a merged sitting gives the one it became part of.
   *
   * A diner who asks about the table they scanned gets their own party, also after it moved. `visitId`
   * gives staff and events that same answer about a diner's visit, for something it sent before it had
   * a sitting. A diner is always answered about their own phone, whatever they name.
   */
  readSitting: read(
    ['staff', 'diner', 'event'],
    z.strictObject({
      by: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('table'), tableId: id, visitId: id.optional() }),
        z.strictObject({ kind: z.literal('sitting'), sittingId: id }),
      ]),
    }),
    z.strictObject({
      sitting: sitting.nullable(),
      /** The diner's own table, while nobody is seated there, so that their screen can name it. */
      tableName: z.string().optional(),
      /** Nobody sits at this table, and it is a practice one. Said to anyone who asks. */
      practice: z.boolean().optional(),
    }),
    [notFound],
  ),

  /**
   * Starts a sitting when the first order is accepted at a table nobody marked as seated. A later
   * order joins the open one. If a waiter or another phone was a moment earlier, the answer is
   * theirs: use the id in the answer.
   *
   * Never for a scan or an order still waiting, or a photo of the code could fill the floor, so a
   * diner cannot call it. `event` is for an order accepted by its confirmed online payment.
   */
  openSitting: change(
    ['staff', 'event'],
    { sittingId: id, tableId: id },
    z.strictObject({ sitting }),
    [notFound],
  ),

  /** The practice tables, made if there are none. They stay until somebody puts them away. */
  openPractice: change(
    ['staff'],
    {},
    z.strictObject({ tables: z.array(z.strictObject({ tableId: id, name })).min(1) }),
    [],
  ),

  /** Tells the floor about a problem at a table. `table_closed`: that party has left. */
  reportIssue: change(
    ['staff', 'diner', 'event'],
    {
      issueId: id,
      sittingId: id,
      kind: issueKind,
      orderId: id.nullable(),
      lineId: id.nullable(),
      note,
    },
    z.strictObject({ issueId: id }),
    [notFound, refusal('table_closed')],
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
