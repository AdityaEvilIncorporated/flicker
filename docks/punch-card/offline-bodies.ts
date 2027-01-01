import { recordId } from '@flicker/schemas';
import { z } from 'zod';

/**
 * What a device saves without internet and sends later, read by the server and later by the screens.
 * It runs in both, so nothing here may import either.
 */

/** Lower case, as Postgres gives it back, so that one id is always one text. */
export const id = recordId.toLowerCase();

/** What the address of a diner's card ends with. */
export const cardCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[0-9a-hjkmnp-tv-z]{16}$/);

/** A card that staff picked from the list, or the code they scanned. Without internet only a scan may do. */
const cardRef = z.union([z.strictObject({ cardId: id }), z.strictObject({ code: cardCode })]);
export type CardRef = z.output<typeof cardRef>;

/**
 * The number on the bill, as staff type it. Written in one way, so that `a 12` and `A  12` are the
 * same bill.
 */
export const reference = z
  .string()
  .max(60)
  .transform((typed) => typed.trim().replace(/\s+/g, ' ').toUpperCase())
  .refine((text) => /^[A-Z0-9][A-Z0-9 ./-]{0,29}$/.test(text), 'Not a bill number');

/** A crore of rupees: anything above is a slip of the finger. */
export const MAX_PAISE = 1_000_000_000;

const stampFields = {
  card: cardRef,
  /** The bill it is for, with Billing. What is to be paid counts then. */
  billId: id.nullable().default(null),
  /** The order it is for, before it has a bill or without Billing. Its own total counts then. */
  orderId: id.nullable().default(null),
  /** Without Orders: the bill's number, and what was spent if the restaurant asks for a minimum. */
  reference: reference.nullable().default(null),
  spentPaise: z.int().min(0).max(MAX_PAISE).nullable().default(null),
};
const oneThing = (stamp: {
  billId: string | null;
  orderId: string | null;
  reference: string | null;
  spentPaise: number | null;
}) =>
  [stamp.billId, stamp.orderId, stamp.reference].filter((v) => v !== null).length === 1 &&
  (stamp.reference !== null || stamp.spentPaise === null);
const ONE_THING = 'A bill, an order, or a typed bill number with its amount';

/** The record's own id is the stamp's. */
export const offlineStamp = z.strictObject(stampFields).refine(oneThing, ONE_THING);
export type StampInput = z.output<typeof offlineStamp>;

/** The same with internet. */
export const stampInput = z.strictObject({ id, ...stampFields }).refine(oneThing, ONE_THING);
