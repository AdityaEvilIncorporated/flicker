import { z } from 'zod';
import { id, moment } from './common';

/**
 * That a guest was here, as a dock that knows its guests tells another one, such as Follow-ups. It says
 * nothing about the bill.
 */
export const guestVisit = z.strictObject({
  customerId: id,
  at: moment,
  /** False once it was taken back: the bill was cancelled, or it was noted for the wrong guest. */
  counts: z.boolean(),
});
export type GuestVisit = z.infer<typeof guestVisit>;
