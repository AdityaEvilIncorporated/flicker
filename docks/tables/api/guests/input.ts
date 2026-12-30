import {
  displayName,
  issueKind,
  NOT_STORABLE,
  phoneNumber,
  recordId,
  storable,
} from '@flicker/schemas';
import { z } from 'zod';

import { MAX_TABLES_OF_A_PARTY } from '../../offline-bodies';
const id = recordId.toLowerCase();
const tableIds = z
  .array(id)
  .max(MAX_TABLES_OF_A_PARTY)
  .refine((v) => new Set(v).size === v.length, 'The same twice');
const noteOf = (most: number) =>
  z.string().trim().min(1).max(most).refine(storable, NOT_STORABLE).nullable().default(null);
/** Anything else is a slip of the finger, and some years the database cannot hold. */
const sensible = (date: string) => date >= '2000' && date < '2100';

/** `id` is the new entry's, and the customer's if they are new. */
export const addGuestInput = z.strictObject({
  id,
  name: displayName,
  phone: phoneNumber.nullable().default(null),
  guests: z.int().min(1).max(999),
  note: noteOf(200),
  /** When a reservation is for. Null for a party that is here now and waits. */
  bookedFor: z.iso
    .datetime({ offset: true })
    .refine(sensible, 'Not a date to book')
    .nullable()
    .default(null),
  tableIds: tableIds.default([]),
});
export type AddGuestInput = z.infer<typeof addGuestInput>;

export const closeGuestInput = z.strictObject({ as: z.enum(['left', 'no_show', 'cancelled']) });

/** `id` is the new sitting's. */
export const seatGuestInput = z.strictObject({ id, tableIds: tableIds.min(1) });

export const dayInput = z.iso.date().refine(sensible, 'Not a day to list');

export const issueInput = z.strictObject({
  /** The new problem's. */
  id,
  kind: issueKind,
  note: noteOf(300),
});
