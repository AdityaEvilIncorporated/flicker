import { recordId } from '@flicker/schemas';
import { z } from 'zod';

/**
 * What a device saves without internet and sends later, read by the server and later by the screens.
 * It runs in both, so nothing here may import either.
 */

/** Lower case, as Postgres gives it back, so that one id is always one text. */
export const id = recordId.toLowerCase();

/**
 * A slip that came out of a printer. It says which one, and nothing of what was on it: that is with
 * whoever made the bill or the ticket.
 */
export const offlinePrinted = z
  .strictObject({
    thingId: id,
    partId: id.nullable().default(null),
    practice: z.boolean().default(false),
    /** Reprinted by hand. */
    copy: z.boolean().default(false),
    printerId: id.nullable().default(null),
    /** The device took the job while it had internet, and could not say any more that it printed. */
    takeId: id.nullable().default(null),
  })
  .refine((p) => p.takeId === null || !p.copy, 'A job that was taken knows whether it is a copy');
export type OfflinePrinted = z.output<typeof offlinePrinted>;
