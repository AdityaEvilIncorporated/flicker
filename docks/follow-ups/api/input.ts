import { displayName, phoneNumber, NAMED, recordId, typed, SAID } from '@flicker/schemas';
import { z } from 'zod';
import { AUDIENCES, MESSAGE_KINDS } from '../db/schema';
import { MOST_TOPICS } from '../rules';

export const id = recordId.toLowerCase();

export const guestCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[0-9a-hjkmnp-tv-z]{16}$/);

/** `MM-DD`. The year 2000 has a 29 February. */
export const birthday = z
  .string()
  .regex(/^\d\d-\d\d$/)
  .refine((d) => z.iso.date().safeParse(`2000-${d}`).success, 'Not a day');

const reviewUrl = z
  .string()
  .trim()
  .max(500)
  .refine((text) => {
    if (!/^https:\/\/\S+$/.test(text) || !URL.canParse(text)) return false;
    const { username, password, hostname } = new URL(text);
    return username === '' && password === '' && hostname.includes('.');
  }, 'A web address that begins with https');

export const rulesInput = z
  .strictObject({
    id,
    way: z.enum(['tap', 'automatic']),
    mostMessages: z.int().min(1).max(10),
    fromMinute: z.int().min(480).max(1260),
    toMinute: z.int().min(480).max(1260),
    reviewUrl: reviewUrl.nullable(),
  })
  .refine((r) => r.fromMinute < r.toMinute, 'The end is after the beginning');
export type RulesInput = z.output<typeof rulesInput>;

/** At most a crore of rupees, and no paise: a promise is a round sum. */
const rupees = z.int().min(100).max(1_000_000_000).multipleOf(100);
const giftTerms = { minSpendPaise: rupees.nullable(), days: z.int().min(1).max(90) };
export const gift = z.discriminatedUnion('what', [
  z.strictObject({
    what: z.literal('percent'),
    percent: z.int().min(1).max(100),
    mostPaise: rupees.nullable(),
    ...giftTerms,
  }),
  z.strictObject({ what: z.literal('amount'), paise: rupees, ...giftTerms }),
  z.strictObject({ what: z.literal('dish'), dish: typed(50, NAMED), paise: rupees, ...giftTerms }),
]);

const words = typed(600, SAID, true);
const template = { id, active: z.boolean(), words, gift: gift.nullable().default(null) };
export const templateInput = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('thank_you'),
    ...template,
    afterHours: z.int().min(0).max(72),
  }),
  z.strictObject({ kind: z.literal('win_back'), ...template, afterDays: z.int().min(14).max(365) }),
  z.strictObject({ kind: z.literal('birthday'), ...template }),
]);
export type TemplateInput = z.output<typeof templateInput>;

/** One message of the list, as the list gave it. */
const due = {
  guestId: id,
  kind: z.enum(MESSAGE_KINDS),
  about: z.union([z.string().regex(/^\d{4}(-\d\d-\d\d)?$/), id]),
};
export const messageInput = z.strictObject({ id, ...due });
export const offerInput = z.strictObject({
  id,
  audience: z.enum(AUDIENCES),
  gift,
  /** How many the screen said. It goes to no more than that. */
  guests: z.int().min(1).max(1_000_000),
});
export type OfferInput = z.output<typeof offerInput>;
export type MessageInput = z.output<typeof messageInput>;
export const doneInput = z.strictObject({ sent: z.boolean() });

/** A name of ours comes before it, and WhatsApp takes 1024 letters. */
export const answerInput = z.strictObject({ id, words: typed(1000, SAID, true) });
export type AnswerInput = z.output<typeof answerInput>;
/** WhatsApp shows 24 letters of a line in a list. */
const topic = z.strictObject({ id, title: typed(24, NAMED), words: typed(600, SAID, true) });
export const assistantInput = z
  .strictObject({ id, active: z.boolean(), topics: z.array(topic).max(MOST_TOPICS) })
  .refine(
    ({ topics }) => new Set(topics.map((one) => one.id)).size === topics.length,
    'The same question twice',
  );
export const seenInput = z.strictObject({ replies: z.array(id).min(1).max(100) });

export const guestInput = z.strictObject({ customerId: id });
export const visitInput = z.strictObject({ id, customerId: id });
export const birthdayInput = z.strictObject({ birthday: birthday.nullable() });
export const agreeInput = z.strictObject({
  id,
  /** The place, from an owner signed in by email. */
  outletId: id.optional(),
});
export const stopByStaffInput = z.strictObject({ id });

/** Saved one by one, so a wrong one does not hold up the others. */
export const UPLOAD_ROWS = 100;
export const uploadInput = z.strictObject({
  outletId: id.optional(),
  rows: z
    .array(
      z.strictObject({
        id,
        /** Of the yes, if there is one. */
        consentId: id,
        name: displayName.optional(),
        phone: phoneNumber,
        birthday: birthday.optional(),
        /** The guest said yes to messages. Left empty in the file, it is no. */
        agreed: z.boolean(),
      }),
    )
    .min(1)
    .max(UPLOAD_ROWS),
});
export type UploadRow = z.output<typeof uploadInput>['rows'][number];

/** From a guest's phone. */
export const feedbackInput = z.strictObject({
  id,
  guest: guestCode,
  rating: z.int().min(1).max(5),
  comment: typed(1000, SAID, true).optional(),
});
export const stopInput = z.strictObject({ id, guest: guestCode });
export const ownBirthdayInput = z.strictObject({ id, guest: guestCode, birthday });
