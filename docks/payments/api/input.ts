import { pageInput } from '@flicker/dock-sdk';
import { recordId } from '@flicker/schemas';
import { z } from 'zod';
import { METHODS, paise } from '../offline-bodies';

export { newPayment } from '../offline-bodies';

const reason = z.string().trim().min(1).max(120);

export const reverseInput = z.strictObject({ reason, approvalId: recordId.nullable() });
export const returnInput = z.strictObject({ method: z.enum(METHODS), amountPaise: paise });

/** What a guest is about to pay. `duePaise` is what their screen said is to pay on the bill. */
export const claimInput = z.strictObject({
  billId: recordId,
  amountPaise: paise,
  duePaise: paise,
  shareIndex: z.int().min(0).max(499).nullable(),
});
/** `more`: the guest paid it on top of what was to pay, such as a second time. */
export const confirmInput = z.strictObject({ more: z.boolean() });
export const answerInput = z.strictObject({ outcome: z.enum(['not_arrived', 'counted']) });

export const settingsInput = z.strictObject({
  upiId: z
    .string()
    .trim()
    .max(320)
    .regex(/^[A-Za-z0-9._-]{2,255}@[A-Za-z][A-Za-z0-9.-]{1,63}$/)
    .nullable(),
});

export const dayInput = z.strictObject({ day: z.iso.date() });
export const listInput = pageInput.extend({ day: z.iso.date().optional() });
/** `open`: something is still to pay. `over`: guests get money back. */
export const billsInput = pageInput.extend({ show: z.enum(['open', 'over']) });
