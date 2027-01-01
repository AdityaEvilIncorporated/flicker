import { NOT_STORABLE, storable } from '@flicker/schemas';
import { z } from 'zod';
import { MOST_DRINKS } from './rules';

/** What a round and a count hold, for the server and for devices without internet. */

const id = z.uuid().toLowerCase();
const words = (most: number) => z.string().trim().min(1).max(most).refine(storable, NOT_STORABLE);

export const tabName = {
  label: words(60).nullable(),
  tableName: words(60).nullable(),
};
export const hasName = (tab: { label: string | null; tableName: string | null }) =>
  tab.label !== null || tab.tableName !== null;

export const roundBody = z.strictObject({
  tabId: id,
  /** Opens the tab if it is not there yet. Only possible once somebody looked at the guests' age. */
  opens: z
    .strictObject({ ...tabName, ageConfirmed: z.literal(true) })
    .refine(hasName, 'A name or a table')
    .nullable(),
  lines: z
    .array(
      z.strictObject({
        id,
        sizeId: id,
        count: z.int().min(1).max(99),
        /** The price on the screen. Another one is refused and never saved silently. */
        unitPaise: z.int().min(0).max(1_000_000_000),
      }),
    )
    .min(1)
    .max(50)
    .refine((all) => new Set(all.map((one) => one.id)).size === all.length, 'Each line once'),
  /** In words, for the list of saved records on a device. Not kept. */
  shown: words(200).optional(),
});
export type RoundBody = z.output<typeof roundBody>;

export const countBody = z.strictObject({
  counts: z
    .array(
      z.strictObject({
        drinkId: id,
        closedBottles: z.int().min(0).max(10_000),
        openMl: z.int().min(0).max(1_000_000),
      }),
    )
    .min(1)
    .max(MOST_DRINKS)
    .refine((all) => new Set(all.map((one) => one.drinkId)).size === all.length, 'Each once'),
});
export type CountBody = z.output<typeof countBody>;
