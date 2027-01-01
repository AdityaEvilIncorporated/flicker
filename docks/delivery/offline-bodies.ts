import { NOT_STORABLE, storable } from '@flicker/schemas';
import { z } from 'zod';
import { BACK_REASONS, cleanApp, cleanNumber } from './rules';

/** What the log and a rider save, for the server and for devices without internet. */

const id = z.uuid().toLowerCase();
const words = (most: number) => z.string().trim().min(1).max(most).refine(storable, NOT_STORABLE);
export const paise = z.int().min(0).max(1_000_000_000);

export const appInput = z.strictObject({
  name: words(40).transform(cleanApp),
  number: words(60)
    .transform(cleanNumber)
    .pipe(z.string().regex(/^\S{1,40}$/)),
});

export const typedLines = z
  .array(z.strictObject({ name: words(120), count: z.int().min(1).max(999) }))
  .max(60);

/** An app's order. Who it is for needs the customer list, which is only on the server. */
export const addBody = z.strictObject({
  app: appInput,
  lines: typedLines,
  totalPaise: paise,
  collectPaise: paise,
});
export type AddBody = z.output<typeof addBody>;

/** How a run ended, as the rider says it. `shown` is for the list on the device and is not kept. */
export const endBody = z.discriminatedUnion('step', [
  z.strictObject({
    step: z.literal('delivered'),
    deliveryId: id,
    cashPaise: paise,
    shown: words(140).optional(),
  }),
  z.strictObject({
    step: z.literal('came_back'),
    deliveryId: id,
    reason: z.enum(BACK_REASONS),
    shown: words(140).optional(),
  }),
]);
export type EndBody = z.output<typeof endBody>;
