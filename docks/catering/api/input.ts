import { displayName, NOT_STORABLE, recordId, storable } from '@flicker/schemas';
import { z } from 'zod';
import { UNDO_REASONS, WAYS } from '../db/schema';

export const id = recordId.toLowerCase();

export const eventCode = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[0-9a-hjkmnp-tv-z]{16}$/);

const words = (most: number) => z.string().trim().min(1).max(most).refine(storable, NOT_STORABLE);
const day = z.iso.date().refine((d) => d >= '2020-01-01' && d < '2100-01-01', 'Not a likely day');

export const line = z.strictObject({
  name: displayName,
  note: words(200).nullable(),
  count: z.int().min(1).max(100_000).nullable(),
  unitPaise: z.int().min(0).max(1_000_000_000).nullable(),
});

const content = {
  title: displayName,
  place: words(500),
  day,
  minute: z.int().min(0).max(1439),
  guests: z.int().min(1).max(100_000),
  lines: z.array(line).min(1).max(100),
  terms: words(4000).nullable(),
  validUntil: day,
  taxClass: z.string().regex(/^(exempt|gst_\d{1,2}(_incl)?)$/),
};
export type Content = z.output<z.ZodObject<typeof content>>;

/** The version that was on the screen. If there is another by now, nothing is saved. */
const seen = z.strictObject({ number: z.int().min(0), revision: z.int().min(0) });
export type Seen = z.output<typeof seen>;

export const eventInput = z.strictObject({ id, versionId: id, customerId: id, ...content });
export const versionInput = z.strictObject({ id, seen, ...content });
export const sendInput = z.strictObject({ versionId: id, seen });
export const notesInput = z.strictObject({ notes: words(2000).nullable() });
export const cancelInput = z.strictObject({ reason: words(300) });

export const paymentInput = z.strictObject({
  id,
  kind: z.enum(['payment', 'refund']),
  amountPaise: z.int().min(1).max(100_000_000_000),
  way: z.enum(WAYS),
  day,
});
export const undoInput = z.strictObject({ id, reason: z.enum(UNDO_REASONS) });

export const agreeInput = z.strictObject({
  id,
  event: eventCode,
  versionId: id,
  name: displayName,
});
export const changeInput = z.strictObject({ ...agreeInput.shape, text: words(1000) });

export const monthQuery = z.strictObject({ month: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/) });
export const dayQuery = z.strictObject({ day });
