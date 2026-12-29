import { displayName, issueKind, phoneNumber, recordId } from '@flicker/schemas';
import { z } from 'zod';
import { MAX_TABLES_OF_A_PARTY } from '../input';

const id = recordId.toLowerCase();
const tableIds = z
  .array(id)
  .max(MAX_TABLES_OF_A_PARTY)
  .refine((v) => new Set(v).size === v.length, 'The same twice');
const note = z.string().trim().min(1).max(200).nullable().default(null);

/** `id` is the new entry's, and the customer's if they are new. */
export const addGuestInput = z.strictObject({
  id,
  name: displayName,
  phone: phoneNumber.nullable().default(null),
  guests: z.int().min(1).max(999),
  note,
  /** When a reservation is for. Null for a party that is here now and waits. */
  bookedFor: z.iso.datetime({ offset: true }).nullable().default(null),
  tableIds: tableIds.default([]),
});
export type AddGuestInput = z.infer<typeof addGuestInput>;

export const closeGuestInput = z.strictObject({ as: z.enum(['left', 'no_show', 'cancelled']) });

/** `id` is the new sitting's. */
export const seatGuestInput = z.strictObject({ id, tableIds: tableIds.min(1) });

export const dayInput = z.iso.date();

export const issueInput = z.strictObject({
  /** The new problem's. */
  id,
  kind: issueKind,
  note: z.string().trim().min(1).max(300).nullable().default(null),
});
