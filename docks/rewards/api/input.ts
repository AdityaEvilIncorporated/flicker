import { recordId, typed, NAMED } from '@flicker/schemas';
import { z } from 'zod';
import { END_REASONS } from '../db/schema';

export const id = recordId.toLowerCase();
/** A crore of rupees: anything above is a slip of the finger. */
const MAX_PAISE = 1_000_000_000;
const paise = z.int().min(1).max(MAX_PAISE);
const day = z.iso.date();
const words = typed(60, NAMED);

export const memberCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[0-9a-hjkmnp-tv-z]{16}$/);

/** `MM-DD`, each year. Not 29 February, which most years do not have. */
const endDate = z
  .string()
  .regex(/^\d\d-\d\d$/)
  .refine((d) => d !== '02-29' && z.iso.date().safeParse(`2000-${d}`).success, 'Not a day');

const level = z.strictObject({
  name: typed(30, NAMED),
  fromPoints: z.int().min(1).max(10_000_000),
  percent: z.int().min(100).max(1000),
});

/** All of it each time: a change adds a new set of rules, and old ones stay as they were. */
export const pointRulesInput = z.strictObject({
  id,
  active: z.boolean(),
  earnPaise: z.int().min(100).max(10_000_000),
  pointPaise: z.int().min(1).max(100_000),
  leastPoints: z.int().min(1).max(1_000_000).default(1),
  mostPercent: z.int().min(1).max(100).default(100),
  ends: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('never') }),
    z.strictObject({ kind: z.literal('months'), months: z.int().min(1).max(60) }),
    z.strictObject({ kind: z.literal('date'), date: endDate }),
  ]),
  levels: z
    .array(level)
    .max(3)
    .refine(
      (all) => all.every((l, i) => i === 0 || l.fromPoints > (all[i - 1]?.fromPoints ?? 0)),
      'The levels go up',
    )
    .default([]),
});
export type PointRulesInput = z.output<typeof pointRulesInput>;

export const couponCode = z
  .string()
  .max(40)
  .transform((text) => text.replaceAll(/[\s-]/g, '').toUpperCase())
  .pipe(z.string().regex(/^[A-Z0-9]{3,20}$/, 'Letters and digits, 3 to 20'));

const terms = {
  active: z.boolean(),
  name: words,
  discount: z
    .strictObject({ type: z.enum(['percent', 'amount']), value: paise })
    .refine((d) => d.type === 'amount' || d.value <= 100, 'More than 100 percent'),
  mostPaise: paise.nullable().default(null),
  minSpendPaise: paise.nullable().default(null),
  firstDay: day.nullable().default(null),
  lastDay: day.nullable().default(null),
  totalLimit: z.int().min(1).max(1_000_000).nullable().default(null),
  guestLimit: z.int().min(1).max(1000).nullable().default(null),
  everyVisits: z.int().min(1).max(100).nullable().default(null),
  hours: z
    .strictObject({
      /** 0 is Monday. */
      days: z
        .array(z.int().min(0).max(6))
        .min(1)
        .max(7)
        .refine((all) => new Set(all).size === all.length),
      fromMinute: z.int().min(0).max(1439),
      toMinute: z.int().min(1).max(1440),
    })
    .refine((h) => h.fromMinute < h.toMinute, 'It ends before it begins')
    .nullable()
    .default(null),
};

/** `id` is this change's own. The offer is in the address, and is new when it is not there yet. */
export const offerInput = z
  .strictObject({
    id,
    kind: z.enum(['automatic', 'coupon', 'happy_hour']),
    code: couponCode.nullable().default(null),
    ...terms,
  })
  .refine((o) => (o.kind === 'coupon') === (o.code !== null), 'A coupon has a code, others do not')
  .refine((o) => (o.kind === 'happy_hour') === (o.hours !== null), 'A happy hour has its hours')
  .refine((o) => o.kind === 'automatic' || o.everyVisits === null, 'Only an automatic one')
  .refine((o) => o.discount.type === 'percent' || o.mostPaise === null, 'Only for a percentage')
  .refine(
    (o) => o.firstDay === null || o.lastDay === null || o.firstDay <= o.lastDay,
    'It ends before it begins',
  );
export type OfferInput = z.output<typeof offerInput>;

/** What a bill that is being made has on it. */
const forBill = {
  customerId: id.nullable().default(null),
  subtotalPaise: paise,
  orderIds: z.array(id).max(20).default([]),
  /** The bill that it corrects. What that one used can be used again. */
  correctsBillId: id.nullable().default(null),
};
export const choicesInput = z.strictObject(forBill);

export const pickInput = z
  .strictObject({
    id,
    ...forBill,
    what: z.union([
      z.strictObject({ offerId: id }),
      z.strictObject({ giftId: id }),
      z.strictObject({ code: couponCode }),
      z.strictObject({ points: z.int().min(1).max(10_000_000) }),
    ]),
  })
  .refine(
    (p) => !('points' in p.what || 'giftId' in p.what) || p.customerId !== null,
    'It belongs to a guest',
  );
export type PickInput = z.output<typeof pickInput>;

/**
 * The number on the bill, as staff type it. Written in one way, so that `a 12` and `A  12` are the
 * same bill.
 */
const reference = z
  .string()
  .max(60)
  .transform((text) => text.trim().replace(/\s+/g, ' ').toUpperCase())
  .refine((text) => /^[A-Z0-9][A-Z0-9 ./-]{0,29}$/.test(text), 'Not a bill number');

/** A bill of Billing, or without Billing a typed number with what the food came to. */
export const visitInput = z.union([
  z.strictObject({ id, customerId: id, billId: id }),
  z.strictObject({
    id,
    customerId: id,
    reference,
    subtotalPaise: paise,
    /** The offer or points that staff took off it. */
    pickId: id.nullable().default(null),
  }),
]);
export type VisitInput = z.output<typeof visitInput>;

export const endVisitInput = z.strictObject({
  id,
  reason: z.enum(END_REASONS),
  approvalId: id.nullable().default(null),
});
export type EndVisitInput = z.output<typeof endVisitInput>;

export const findInput = z.union([
  z.strictObject({ code: memberCode }),
  z.strictObject({ customerId: id }),
]);

// Prepaid credit

const method = z.enum(['cash', 'upi', 'card']);
export type CreditMethod = z.output<typeof method>;

export const sellInput = z.strictObject({ id, customerId: id, amountPaise: paise, method });
export const useCreditInput = z.strictObject({
  id,
  amountPaise: paise,
  /** The bill, with what the screen says is to pay. Null only where Payments is off. */
  bill: z.strictObject({ billId: id, duePaise: z.int().min(0) }).nullable(),
});
export type UseCreditInput = z.output<typeof useCreditInput>;
export const payOutInput = z.strictObject({
  ...{ id, amountPaise: paise, method },
  approvalId: id.nullable().default(null),
});
export const undoInput = z.strictObject({ id, approvalId: id.nullable().default(null) });
