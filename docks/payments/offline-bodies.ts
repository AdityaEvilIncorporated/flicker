import { z } from 'zod';

/** What a payment is, for the server and for devices without internet. */

const id = z.uuid().toLowerCase();
export const paise = z.int().min(1).max(1_000_000_000_000);

export const METHODS = ['cash', 'upi', 'card'] as const;
export type Method = (typeof METHODS)[number];

const shape = {
  billId: id,
  /** What counts towards the bill. */
  amountPaise: paise,
  /** What the guest handed over in cash, if staff typed it. The rest is change. */
  tenderedPaise: paise.nullable(),
  /** Of a card its last four digits, never more. Of UPI the reference on the guest's phone. */
  reference: z.string().nullable(),
  /** Whose part of a split bill it is, counted from 0. */
  shareIndex: z.int().min(0).max(499).nullable(),
};
type Shape = z.output<z.ZodObject<typeof shape>> & { method: Method };

const fits = ({ method, amountPaise, tenderedPaise, reference }: Shape) =>
  (tenderedPaise === null || (method === 'cash' && tenderedPaise >= amountPaise)) &&
  (reference === null ||
    (method === 'card' && /^\d{4}$/.test(reference)) ||
    (method === 'upi' && /^[A-Za-z0-9]{4,35}$/.test(reference)));

export const offlinePayment = z
  .strictObject({ ...shape, method: z.enum(METHODS) })
  .refine(fits, 'These do not belong together');
export type OfflinePayment = z.output<typeof offlinePayment>;

export const newPayment = z
  .strictObject({
    ...shape,
    method: z.enum(METHODS),
    /** What the screen says is still to pay. If that changed, nothing is saved. */
    duePaise: z.int().min(0),
    /** Staff know that it is more than what is to pay. Never for cash: that is change. */
    more: z.boolean(),
  })
  .refine(fits, 'These do not belong together');
export type NewPayment = z.output<typeof newPayment>;
