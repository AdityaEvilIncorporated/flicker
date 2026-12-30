import {
  displayName,
  MAX_LINES,
  NOT_STORABLE,
  recordId,
  storable,
  ticketLine,
} from '@flicker/schemas';
import { z } from 'zod';

/**
 * What a device saves without internet and sends later, read by the server and by the screens that
 * show or pass on such a record. It runs in both, so nothing here may import either.
 */

/** Lower case, as Postgres gives it back, so that one id is always one text. */
export const id = recordId.toLowerCase();
export const name = displayName.refine(storable, NOT_STORABLE);
export const note = z.string().trim().min(1).max(300).refine(storable, NOT_STORABLE).nullable();
export const course = z.int().min(1).max(9);
export const cookState = z.enum(['new', 'preparing', 'ready', 'served']);

export function listOf<T extends z.ZodType>(
  entry: T,
  key: (e: z.output<T>) => string,
  max: number,
) {
  return z
    .array(entry)
    .min(1)
    .max(max)
    .refine((list) => new Set(list.map(key)).size === list.length, 'The same one is there twice');
}

const typedLine = z
  .strictObject({
    lineId: id,
    name,
    amount: ticketLine.shape.amount,
    note,
    /** Null: the main station. */
    stationId: id.nullable(),
    course: course.nullable(),
    hold: z.boolean(),
  })
  .refine((l) => !l.hold || l.course !== null, 'Only a line with a course can be held');
export const typedLines = listOf(typedLine, (l) => l.lineId, MAX_LINES);

/** What the cook calls out, for the people who read the record. The server goes by the id. */
const about = { orderId: id, label: name };

/** The record's own id is the ticket's, and that of the new order. */
export const offlineTicket = z.strictObject({
  to: z.union([z.strictObject({ label: name }), z.strictObject(about)]),
  note,
  lines: typedLines,
});

/**
 * Items are named by their line, because a ticket that came by QR has no ids of the server yet.
 * `from` is what the screen showed.
 */
const items = listOf(
  z.strictObject({
    lineId: id,
    /** 0, or the place of the part in its combo from 1. */
    part: z.int().min(0).max(50),
    from: cookState,
    /** The item as a person reads it, such as "2 × Masala dosa". */
    what: z.string().trim().min(1).max(300).refine(storable, NOT_STORABLE),
  }),
  (i) => `${i.lineId}/${i.part}`,
  500,
);
export const offlineCook = z.strictObject({
  ...about,
  to: cookState.exclude(['served']),
  items,
});
export const offlineServe = z.strictObject({ ...about, items });
export const offlineCourse = z.strictObject({ ...about, course });
/** Tickets of the server that were said aloud, or the lines of an order that it does not have yet. */
export const offlineTold = z
  .strictObject({
    ...about,
    ticketIds: z.array(id).max(500),
    lineIds: z.array(id).max(MAX_LINES),
  })
  .refine((t) => t.ticketIds.length + t.lineIds.length > 0, 'Nothing was told');

export type OfflineTicket = z.output<typeof offlineTicket>;
export type OfflineCook = z.output<typeof offlineCook>;
export type OfflineServe = z.output<typeof offlineServe>;
export type OfflineCourse = z.output<typeof offlineCourse>;
export type OfflineTold = z.output<typeof offlineTold>;
export type CookState = z.output<typeof cookState>;
