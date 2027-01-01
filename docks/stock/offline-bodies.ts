import { NOT_STORABLE, storable } from '@flicker/schemas';
import { z } from 'zod';
import { MOST_AMOUNT, MOST_ITEMS } from './rules';

/** What a count and a wastage hold, for the server and for devices without internet. */

const id = z.uuid().toLowerCase();

export const countBody = z.strictObject({
  counts: z
    .array(z.strictObject({ itemId: id, amount: z.int().min(0).max(MOST_AMOUNT) }))
    .min(1)
    .max(MOST_ITEMS)
    .refine((all) => new Set(all.map((one) => one.itemId)).size === all.length, 'Each item once'),
});
export type CountBody = z.output<typeof countBody>;

export const wasteBody = z.strictObject({
  itemId: id,
  amount: z.int().min(1).max(MOST_AMOUNT),
  /** What it was, in words, for the list of saved records on a device. Not kept. */
  shown: z.string().min(1).max(140).refine(storable, NOT_STORABLE).optional(),
  reason: z.string().trim().min(1).max(120).refine(storable, NOT_STORABLE),
});
export type WasteBody = z.output<typeof wasteBody>;
