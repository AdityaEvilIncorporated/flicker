import { recordId } from '@flicker/schemas';
import { z } from 'zod';
import { LONGEST_SHIFT_MINUTES, mondayOf } from '../rules';

export { checkBody } from '../offline-bodies';

const id = recordId.toLowerCase();
const moment = z.iso.datetime().transform((text) => new Date(text));
export const day = z.iso.date();
const week = day.refine((one) => mondayOf(one) === one, 'A week begins on a Monday');
const reason = z.string().trim().min(1).max(120);
const paise = z.int().min(0).max(1_000_000_000);

const span = { inAt: moment, outAt: moment.nullable() };
export const addInput = z.strictObject({ staffId: id, ...span, reason });
export const fixInput = z.strictObject({ ...span, seen: z.strictObject(span), reason });
export const removeInput = z.strictObject({ seen: z.strictObject(span), reason });

/** A month of a large restaurant. */
export const MOST_ROWS = 1_500;
export const FILE_BYTES = 512 * 1024;
export const fileInput = z.strictObject({
  rows: z
    .array(z.strictObject({ id, staffId: id, ...span }))
    .min(1)
    .max(MOST_ROWS),
  names: z
    .array(z.strictObject({ fileName: z.string().trim().min(1).max(80), staffId: id }))
    .max(300),
});

const hours = { from: z.int().min(0).max(1439), to: z.int().min(1).max(2880) };
const fits = ({ from, to }: { from: number; to: number }) =>
  to > from && to - from <= LONGEST_SHIFT_MINUTES;
const WRONG = 'It has to end after it starts, within 16 hours';
export const shiftInput = z.strictObject({ staffId: id, day, ...hours }).refine(fits, WRONG);
export const shiftChange = z.strictObject({
  hours: z.strictObject(hours).refine(fits, WRONG).nullable(),
});
export const weekInput = z.strictObject({ week });
export const dayQuery = z.strictObject({ day });
export const monthQuery = z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });

export const tipsInput = z
  .strictObject({
    day,
    upiPaise: paise,
    cashPaise: paise,
    way: z.enum(['equal', 'hours']),
    shares: z
      .array(z.strictObject({ staffId: id, amountPaise: paise }))
      .min(1)
      .max(300),
    replaces: id.nullable(),
  })
  .refine((tip) => tip.upiPaise + tip.cashPaise > 0, 'There is nothing to share')
  .refine(
    (tip) => new Set(tip.shares.map((one) => one.staffId)).size === tip.shares.length,
    'Each person once',
  );

export const pointInput = z.strictObject({ isOn: z.boolean() });
