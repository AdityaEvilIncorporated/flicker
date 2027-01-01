import { NOT_STORABLE, recordId, storable } from '@flicker/schemas';
import { z } from 'zod';
import { hasName, tabName } from '../offline-bodies';
import { KINDS, METHODS, MOST_SIZES } from '../rules';

export { countBody, roundBody } from '../offline-bodies';

const id = recordId.toLowerCase();
const words = (most: number) => z.string().trim().min(1).max(most).refine(storable, NOT_STORABLE);
const minute = z.int().min(0).max(1439);
const paise = z.int().min(0).max(1_000_000_000_000);

export const rulesInput = z.strictObject({
  legalAge: z.int().min(18).max(40),
  hours: z
    .array(
      z
        .strictObject({ from: minute, to: minute })
        .refine((one) => one.from !== one.to, 'Start and end are the same')
        .nullable(),
    )
    .length(7),
  taxInside: z.boolean(),
  licence: words(60).nullable(),
});
export type RulesInput = z.output<typeof rulesInput>;
export const dryDayInput = z.strictObject({ day: z.iso.date(), name: words(60) });

export const drinkInput = z
  .strictObject({
    name: words(80),
    kind: z.enum(KINDS),
    taxBp: z.int().min(0).max(9999),
    bottleMl: z.int().min(1).max(100_000).nullable(),
    sizes: z
      .array(
        z.strictObject({
          id,
          name: words(40),
          ml: z.int().min(1).max(100_000).nullable(),
          pricePaise: z.int().min(0).max(1_000_000_000),
        }),
      )
      .min(1)
      .max(MOST_SIZES),
  })
  .refine(
    ({ bottleMl, sizes }) =>
      bottleMl === null || sizes.every((one) => one.ml !== null && one.ml <= bottleMl),
    'Say how much each size takes from the bottle',
  )
  .refine(
    ({ sizes }) =>
      new Set(sizes.map((one) => one.id)).size === sizes.length &&
      new Set(sizes.map((one) => one.name.toLowerCase())).size === sizes.length,
    'Each size once',
  );
export type DrinkInput = z.output<typeof drinkInput>;

export const bottlesInput = z.discriminatedUnion('kind', [
  z.strictObject({
    ...{ kind: z.literal('received'), drinkId: id },
    bottles: z.int().min(1).max(10_000),
  }),
  z.strictObject({
    ...{ kind: z.literal('spilled'), drinkId: id, ml: z.int().min(1).max(1_000_000) },
    reason: words(120),
  }),
]);
export type BottlesInput = z.output<typeof bottlesInput>;

export const nameInput = z.strictObject(tabName).refine(hasName, 'A name or a table');
export const removeInput = z.strictObject({ reason: words(120), approvalId: id.nullable() });
export const billInput = z.strictObject({ totalPaise: paise });
export const payInput = z.strictObject({
  parts: z
    .array(z.strictObject({ method: z.enum(METHODS), amountPaise: paise.min(1) }))
    .max(METHODS.length)
    .refine((all) => new Set(all.map((one) => one.method)).size === all.length, 'Each way once'),
});
export type PayInput = z.output<typeof payInput>;
export const monthQuery = z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });
