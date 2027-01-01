import { NAMED, recordId, typed } from '@flicker/schemas';
import { z } from 'zod';
import { BACK_REASONS, END_REASONS, PAID, TIMES } from '../rules';

/** Lower case, as Postgres gives it back, so that one id is always one text. */
const id = recordId.toLowerCase();
/** Ten lakh rupees: anything above is a slip of the finger. */
const MAX_PAISE = 100_000_000;
const approvalId = id.nullable().default(null);

export const guestCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[0-9a-hjkmnp-tv-z]{16}$/);

/** The same id again changes that plan. */
export const planInput = z.strictObject({
  id,
  name: typed(60, NAMED),
  meals: z.int().min(1).max(400),
  times: z
    .array(z.enum(TIMES))
    .min(1)
    .max(TIMES.length)
    // Always in the order of the day, and each once.
    .transform((times) => TIMES.filter((time) => times.includes(time))),
  days: z.int().min(1).max(366),
  pricePaise: z.int().min(100).max(MAX_PAISE),
  active: z.boolean(),
});
export type PlanInput = z.output<typeof planInput>;

export const guestInput = z.strictObject({ id, customerId: id });
export const findInput = z.union([
  z.strictObject({ code: guestCode }),
  z.strictObject({ customerId: id }),
]);

/** `pricePaise` is what staff saw and took. If the plan costs something else by now, nothing is saved. */
export const saleInput = z.strictObject({
  id,
  guestId: id,
  planId: id,
  pricePaise: z.int().min(0).max(MAX_PAISE),
  paidHow: z.enum(PAID),
  firstDay: z.iso.date(),
});
export type SaleInput = z.output<typeof saleInput>;

export const mealInput = z.strictObject({ id, guestId: id, time: z.enum(TIMES), approvalId });
export type MealInput = z.output<typeof mealInput>;
export const backInput = z.strictObject({ reason: z.enum(BACK_REASONS), approvalId });
export const stepInput = z.strictObject({ id });
export const endInput = z
  .strictObject({
    reason: z.enum(END_REASONS),
    refundPaise: z.int().min(0).max(MAX_PAISE),
    refundHow: z.enum(PAID).nullable().default(null),
    approvalId,
  })
  .refine((end) => end.refundPaise > 0 === (end.refundHow !== null), 'How it was given back');
export type EndInput = z.output<typeof endInput>;
