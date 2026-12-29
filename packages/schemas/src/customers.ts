import { z } from 'zod';
import { displayName, recordId, NOT_STORABLE, storable } from './base';

/**
 * A phone number as people type or paste it, turned into one form: `+919000012345`. Without a
 * country code it is Indian, with or without a 0 in front.
 */
export const phoneNumber = z
  .string()
  .max(40)
  // Copying from a contact list often brings invisible marks along.
  .transform((typed) => typed.replace(/[\s().\-\p{Cf}\p{Pd}]/gu, ''))
  .transform((digits) => {
    const indian = /^(?:\+91|91|0)?([2-9]\d{9})$/.exec(digits)?.[1];
    return indian !== undefined ? `+91${indian}` : digits;
  })
  .refine((phone) =>
    phone.startsWith('+91') ? /^\+91[2-9]\d{9}$/.test(phone) : /^\+[1-9]\d{7,14}$/.test(phone),
  );

const hasOne = (customer: { name?: unknown; phone?: unknown }) =>
  customer.name !== undefined || customer.phone !== undefined;

/** A name, a phone number or both. */
export const customerInput = z
  .strictObject({ id: recordId, name: displayName.optional(), phone: phoneNumber.optional() })
  .refine(hasOne);
export type CustomerInput = z.infer<typeof customerInput>;

/** Null removes the name or the number. One of them must be left. */
export const customerChange = z
  .strictObject({ name: displayName.nullable(), phone: phoneNumber.nullable() })
  .partial()
  .refine(hasOne);
export type CustomerChange = z.infer<typeof customerChange>;

export const customerSearch = z.strictObject({
  /** Part of a name, or a whole phone number. Left out, everybody. */
  text: z.string().trim().max(120).refine(storable, NOT_STORABLE).optional(),
  /** The last customer of the page before. */
  after: recordId.optional(),
  limit: z.number().int().min(1).max(200).default(50),
});
export type CustomerSearch = z.output<typeof customerSearch>;

export const customerConsent = z.strictObject({
  agreed: z.boolean(),
  /** The place, from an owner signed in by email. A shared device already knows its own. */
  outletId: recordId.optional(),
});
