import { displayName, phoneNumber, recordId, typed, SAID } from '@flicker/schemas';
import { z } from 'zod';
import { KINDS } from '../db/schema';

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
    /** Of those the server sends by itself. Left out or null: only the platform's limit. */
    mostAMonth: z.int().min(1).max(100_000).nullable().default(null),
  })
  .refine((r) => r.fromMinute < r.toMinute, 'The end is after the beginning');
export type RulesInput = z.output<typeof rulesInput>;

const words = typed(600, SAID, true);
const template = { id, active: z.boolean(), words };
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
  kind: z.enum(KINDS),
  about: z.string().regex(/^\d{4}(-\d\d-\d\d)?$/),
};
export const messageInput = z.strictObject({ id, ...due });
export type MessageInput = z.output<typeof messageInput>;
export const doneInput = z.strictObject({ sent: z.boolean() });

export const guestInput = z.strictObject({ customerId: id });
export const visitInput = z.strictObject({ id, customerId: id });
export const birthdayInput = z.strictObject({ birthday: birthday.nullable() });
export const agreeInput = z.strictObject({
  id,
  /** The place, from an owner signed in by email. */
  outletId: id.optional(),
});
export const disconnectInput = z.strictObject({ id });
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
