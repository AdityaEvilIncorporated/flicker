import { displayName, NAMED, phoneNumber, typed } from '@flicker/schemas';
import { z } from 'zod';
import { REASONS, THEMES } from '../db/schema';
import { holdsNumber } from '../names';
import { cardCode, id, MAX_PAISE } from '../offline-bodies';

const words = typed(120, NAMED);

/** All of it each time: a change adds a new set of rules, and old ones stay as they were. */
export const rulesInput = z.strictObject({
  id,
  active: z.boolean(),
  stampsNeeded: z.int().min(2).max(50),
  reward: words,
  /** Null: any amount gives a stamp. */
  minSpendPaise: z
    .int()
    .min(1)
    .max(MAX_PAISE / 10)
    .nullable()
    .default(null),
  /** Null: a reward never ends. */
  rewardDays: z.int().min(1).max(3650).nullable().default(null),
  birthday: z
    .strictObject({ reward: words, days: z.int().min(1).max(31) })
    .nullable()
    .default(null),
  theme: z.enum(THEMES).default('plain'),
});
export type RulesInput = z.output<typeof rulesInput>;

/** `MM-DD`. A year is refused: nobody here needs an age. */
const birthday = z
  .string()
  .regex(/^\d\d-\d\d$/)
  .refine((day) => z.iso.date().safeParse(`2000-${day}`).success, 'Not a day of the year');

/** From a guest's own phone. A number is refused, not ignored: see `registerPunchCardDinerRoutes`. */
export const startInput = z.strictObject({
  name: displayName.refine((name) => !holdsNumber(name), 'A phone number is not a name'),
});

/** `id` is the new card's, and the customer's if they are new. */
export const cardInput = z
  .strictObject({
    id,
    customerId: id.optional(),
    name: displayName.optional(),
    phone: phoneNumber.optional(),
    birthday: birthday.nullable().default(null),
  })
  .refine(
    ({ customerId, name, phone }) =>
      (customerId === undefined) !== (name === undefined && phone === undefined),
    'Either a customer who is there, or a name or number',
  );
export type CardInput = z.output<typeof cardInput>;

export const findInput = z.union([
  z.strictObject({ code: cardCode }),
  z.strictObject({ customerId: id }),
]);
export const birthdayInput = z.strictObject({ birthday: birthday.nullable() });
/** Nothing to say: the card and the rules decide. */
export const claimInput = z.strictObject({});
export const treatInput = z.strictObject({ id });
/** Staff looked at who is there, and say that the card is theirs. */
export const useInput = z.strictObject({ id, personConfirmed: z.literal(true) });
export const takeBackInput = z.strictObject({
  id,
  reason: z.enum(REASONS),
  approvalId: id.nullable().default(null),
});
export type TakeBackInput = z.output<typeof takeBackInput>;
