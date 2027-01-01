import { NAMED, recordId, typed } from '@flicker/schemas';
import { z } from 'zod';
import { END_REASONS } from '../db/schema';
import { DRAWS } from '../rules';

export const id = recordId.toLowerCase();
/** A crore of rupees: anything above is a slip of the finger. */
const MAX_PAISE = 1_000_000_000;
const paise = z.int().min(1).max(MAX_PAISE);
/**
 * Rs 10,000. Larger prizes of games of chance bring duties on tax that staff at a counter cannot do,
 * so none can be set up.
 */
export const MAX_PRIZE_PAISE = 1_000_000;

/** What the address of a guest, a card or an invitation ends with. */
export const code = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[0-9a-hjkmnp-tv-z]{16}$/);

const prize = {
  /** The same as before for a prize that stays, so that its number goes on. */
  id,
  name: typed(60, NAMED),
  costPaise: z.int().min(1).max(MAX_PRIZE_PAISE),
};
const common = {
  id,
  /** A new one begins the game again, with a whole budget. */
  gameId: id,
  active: z.boolean(),
  budgetPaise: paise,
  minSpendPaise: paise.nullable().default(null),
  lastDay: z.iso.date().nullable().default(null),
  prizeDays: z.int().min(1).max(365),
};

/** All of it each time: a change adds new terms, and what was won before stays as it was. */
export const gameInput = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('scratch'),
      ...common,
      prizes: z
        .array(
          z.strictObject({
            ...prize,
            chance: z.int().min(1).max(DRAWS),
            most: z.int().min(1).max(1_000_000).nullable().default(null),
          }),
        )
        .min(1)
        .max(8)
        .refine((all) => new Set(all.map((p) => p.id)).size === all.length, 'Twice the same')
        .refine((all) => all.reduce((n, p) => n + p.chance, 0) <= DRAWS, 'More than every card'),
    }),
    z.strictObject({
      kind: z.literal('streak'),
      ...common,
      prize: z.strictObject(prize),
      every: z.enum(['day', 'week', 'month']),
      times: z.int().min(2).max(60),
    }),
    z.strictObject({
      kind: z.literal('referral'),
      ...common,
      /** For who brings a friend, and for the friend. */
      guestPrize: z.strictObject(prize),
      friendPrize: z.strictObject(prize),
      mostFriends: z.int().min(1).max(1000),
    }),
  ])
  .refine((g) => g.kind !== 'referral' || g.guestPrize.id !== g.friendPrize.id, 'Twice the same');
export type GameInput = z.output<typeof gameInput>;

/**
 * The number on the bill, as staff type it. Written in one way, so that `a 12` and `A  12` are the
 * same bill.
 */
const reference = z
  .string()
  .max(60)
  .transform((text) => text.trim().replace(/\s+/g, ' ').toUpperCase())
  .refine((text) => /^[A-Z0-9][A-Z0-9 ./-]{0,29}$/.test(text), 'Not a bill number');

/** A bill of Billing, or without Billing a typed number with what was paid. */
export const billRef = z.union([
  z.strictObject({ billId: id }),
  z.strictObject({ reference, spentPaise: paise }),
]);
export type BillRef = z.output<typeof billRef>;

export const findBillInput = z.strictObject({ bill: billRef });
export const cardInput = z.strictObject({ id, bill: billRef });
export const visitInput = z.strictObject({
  id,
  bill: billRef,
  customerId: id,
  /** The code of who brought them. */
  invitedBy: code.nullable().default(null),
});
export type VisitInput = z.output<typeof visitInput>;

export const endVisitInput = z.strictObject({
  id,
  reason: z.enum(END_REASONS),
  approvalId: id.nullable().default(null),
});
export type EndVisitInput = z.output<typeof endVisitInput>;

export const findInput = z.union([
  z.strictObject({ card: code }),
  z.strictObject({ guest: code }),
  z.strictObject({ customerId: id }),
]);
export const giveInput = z.strictObject({ id });
