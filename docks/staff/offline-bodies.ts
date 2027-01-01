import { z } from 'zod';

/** What is saved when somebody checks in or out, for the server and for devices without internet. */
export const checkBody = z.strictObject({
  action: z.enum(['in', 'out']),
  /** What the phone scanned. Null on a device that the restaurant checks in at. */
  code: z
    .string()
    .regex(/^[A-Za-z0-9_-]{44}$/)
    .nullable(),
});
export type CheckBody = z.output<typeof checkBody>;
