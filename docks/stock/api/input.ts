import { NOT_STORABLE, recordId, storable } from '@flicker/schemas';
import { z } from 'zod';
import { MOST_AMOUNT, MOST_ITEMS, UNITS } from '../rules';

export { countBody, wasteBody } from '../offline-bodies';

const id = recordId.toLowerCase();
const words = (most: number) => z.string().trim().min(1).max(most).refine(storable, NOT_STORABLE);
const amount = z.int().min(0).max(MOST_AMOUNT);

const item = { name: words(80), unit: z.enum(UNITS), low: amount.nullable() };
export const itemInput = z.strictObject({ ...item, amount: amount.nullable() });
export const itemChange = z.strictObject(item);

export const FILE_BYTES = 256 * 1024;
export const fileInput = z.strictObject({
  items: z
    .array(z.strictObject({ id, ...item, amount: amount.nullable() }))
    .min(1)
    .max(MOST_ITEMS),
});

export const purchaseInput = z.strictObject({
  supplier: words(80),
  billNumber: words(40).nullable(),
  day: z.iso.date(),
  lines: z
    .array(
      z.strictObject({
        itemId: id,
        amount: amount.min(1),
        pricePaise: z.int().min(0).max(10_000_000_000),
      }),
    )
    .min(1)
    .max(100),
});
export type PurchaseInput = z.output<typeof purchaseInput>;
export const reasonInput = z.strictObject({ reason: words(120) });

export const recipeInput = z.strictObject({
  parts: z
    .array(z.strictObject({ itemId: id, amount: z.int().min(1).max(1_000_000_000) }))
    .max(50)
    .refine((all) => new Set(all.map((one) => one.itemId)).size === all.length, 'Each item once'),
});
export const monthQuery = z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
