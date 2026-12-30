import { chosenItem, MAX_LINES, NOT_STORABLE, recordId, storable } from '@flicker/schemas';
import { z } from 'zod';

/**
 * An order shown as a code by a diner's phone without internet, and the record a waiter's device
 * makes of it. Read by the server and by the screens, so nothing here may import either.
 */

const id = recordId.toLowerCase();
const words = z.string().trim().min(1).max(120).refine(storable, NOT_STORABLE);
const { note } = chosenItem.shape;

const items = <S extends z.ZodType<{ lineId: string }>>(item: S) =>
  z
    .array(item)
    .min(1)
    .max(MAX_LINES)
    .refine(
      (list) => new Set(list.map((l) => l.lineId)).size === list.length,
      'The same line is there twice',
    );

const asked = {
  /** The printed code of the table. */
  code: z.string().regex(/^[0-9a-hjkmnp-tv-z]{16}$/),
  visitId: id,
  note,
};

/** What the diner chose. Anyone can write one, so it has no names and no prices to believe. */
export const askedOrder = z.strictObject({ ...asked, items: items(chosenItem) });
export type AskedOrder = z.output<typeof askedOrder>;

/**
 * With names from the waiter's own menu, for the list of saved records. Never prices: the server
 * works those out, and two devices that read the same code must save the same thing.
 */
export const scannedOrder = z.strictObject({
  ...asked,
  placeName: words,
  items: items(chosenItem.extend({ name: z.string().trim().min(1).max(260) })),
});
export type ScannedOrder = z.output<typeof scannedOrder>;

export const REQUEST_KIND = 'qr.order.request';
export const SCANNED_KIND = 'qr.order.scanned';
