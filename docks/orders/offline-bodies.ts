import {
  channel,
  chosenItem,
  displayName,
  MAX_LINES,
  orderLine,
  orderPlace,
  orderStage,
  recordId,
} from '@flicker/schemas';
import { z } from 'zod';

/**
 * What a device saves without internet and sends later, read by the server and by the screens that
 * show or pass on such a record. It runs in both, so nothing here may import either.
 */

/** Lower case, as Postgres gives it back, so that one id is always one text. */
export const id = recordId.toLowerCase();
export const moment = z.iso.datetime();
const { note } = chosenItem.shape;
export const MAX_NUMBER = 9999;
/** Whole paise, as far as sums stay exact. */
export const amountPaise = z.int().min(0).max(1_000_000_000_000);

export const linesOf = <S extends z.ZodType<{ lineId: string }>>(line: S) =>
  z
    .array(line)
    .min(1)
    .max(MAX_LINES)
    .refine(
      (list) => new Set(list.map((l) => l.lineId)).size === list.length,
      'The same line is there twice',
    );

export const letter = z.string().regex(/^[A-HJ-NP-Z]{1,3}$/);
/** The number a device gave out. */
export const token = z.strictObject({
  day: z.iso.date(),
  letter,
  number: z.int().min(1).max(MAX_NUMBER),
});

const phone = z.strictObject({
  /** From the customer list. Their name and number stay there. */
  customerId: id.nullable(),
  pickupAt: moment.nullable(),
});

export const beginning = {
  channel,
  phone: phone.nullable().default(null),
  note,
};

/**
 * What was picked of the items that have sizes or extras. A line has only their names, and Menu needs
 * the ids to check the price. An item without them is left out.
 */
const picked = z
  .array(
    z.strictObject({ lineId: id, variantId: id.nullable(), choices: chosenItem.shape.choices }),
  )
  .max(MAX_LINES)
  .default([]);

// Lines have the price that the device worked out. The id is the record's own.

export const offlineOrder = z
  .strictObject({
    ...beginning,
    token: token.nullable(),
    place: orderPlace.nullable(),
    /** As far as the device knew, it is a practice table. Used only if Tables cannot say. */
    practice: z.literal(true).optional(),
    lines: linesOf(orderLine),
    picked,
  })
  .refine((o) => o.place === null || o.channel === 'dine_in', 'An order at a table is eaten there')
  .refine((o) => o.place === null || (o.token === null && o.phone === null))
  .refine((o) => o.place !== null || o.token !== null, 'An order without a table has a token')
  .refine((o) => o.place !== null || o.practice === undefined, 'Only a table is for practice');
export const offlineLines = z.strictObject({
  orderId: id,
  lines: linesOf(orderLine),
  picked,
  /** What the order is called, for whoever reads this without having the order, such as the cook. */
  label: displayName.nullable().default(null),
  /**
   * As far as the device knew, the guests have to say yes first, so the cook does not make it. The
   * server finds out by itself.
   */
  guestsDecide: z.boolean().default(false),
});
export const paidMethod = z.enum(['cash', 'upi', 'card']);
export type PaidMethod = z.output<typeof paidMethod>;
export const offlinePaid = z.strictObject({
  orderId: id,
  amountPaise,
  method: paidMethod.optional(),
});
export const offlineStage = z.strictObject({ orderId: id, stage: orderStage });
/**
 * Names the lines that the person saw and did not want, so that what others added since is never
 * cancelled with them. `all`: they meant the whole order.
 */
export const offlineCancel = z.strictObject({
  orderId: id,
  lineIds: z
    .array(id)
    .min(1)
    .max(MAX_LINES)
    .refine((ids) => new Set(ids).size === ids.length, 'The same line is there twice'),
  all: z.boolean(),
  /** Which order and items, as on the screen: for the manager who decides. Nothing is worked out from it. */
  what: z.string().trim().min(1).max(200),
  reason: displayName,
  /** What these lines cost: the sum that a manager was shown. */
  amountPaise,
});

export type OfflineOrder = z.output<typeof offlineOrder>;
export type OfflineLines = z.output<typeof offlineLines>;
export type OfflinePaid = z.output<typeof offlinePaid>;
export type OfflineStage = z.output<typeof offlineStage>;
export type OfflineCancel = z.output<typeof offlineCancel>;
