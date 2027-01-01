import { NOT_STORABLE, phoneNumber, recordId, storable } from '@flicker/schemas';
import { z } from 'zod';
import { appInput, paise, typedLines } from '../offline-bodies';
import { BACK_REASONS, CANCEL_REASONS, cleanApp, cleanNumber, MOST_LINES } from '../rules';

export { addBody, endBody } from '../offline-bodies';

const id = recordId.toLowerCase();
const words = (most: number) => z.string().trim().min(1).max(most).refine(storable, NOT_STORABLE);

/** `id` is for a new record. Somebody who has this number already is used as they are. */
const customer = z
  .strictObject({ id, name: words(120).optional(), phone: phoneNumber.optional() })
  .refine((one) => one.name !== undefined || one.phone !== undefined, 'A name or a number');
export type CustomerTyped = z.output<typeof customer>;
const address = words(400);

export const deliveryInput = z
  .strictObject({
    ...{ app: appInput.nullable(), customer: customer.nullable(), address: address.nullable() },
    ...{ lines: typedLines, totalPaise: paise, collectPaise: paise },
  })
  .refine((one) => one.app !== null || one.customer !== null, 'An app or a customer')
  .refine((one) => one.address === null || one.customer !== null, 'An address needs a customer');
export type DeliveryInput = z.output<typeof deliveryInput>;

/** What is left out stays as it is. */
export const deliveryChange = z
  .strictObject({
    app: appInput.nullable(),
    customer,
    address: address.nullable(),
    totalPaise: paise,
    collectPaise: paise,
  })
  .partial();
export type DeliveryChange = z.output<typeof deliveryChange>;

export const tickInput = z.strictObject({ packed: z.boolean() });
export const stepInput = z.discriminatedUnion('step', [
  z.strictObject({ step: z.literal('sent'), riderStaffId: id.nullable() }),
  z.strictObject({ step: z.literal('delivered'), cashPaise: paise }),
  z.strictObject({ step: z.literal('came_back'), reason: z.enum(BACK_REASONS) }),
  z.strictObject({ step: z.literal('cancelled'), reason: z.enum(CANCEL_REASONS) }),
  z.strictObject({ step: z.literal('reopened') }),
]);
export const phoneInput = z.strictObject({ phone: phoneNumber });

export const handoverInput = z.strictObject({
  staffId: id,
  /** What the screen says they have. If that changed, nothing is saved. */
  heldPaise: paise.min(1),
  countedPaise: paise,
  reason: words(120).nullable(),
});
export type HandoverInput = z.output<typeof handoverInput>;

export const PAYOUT_BYTES = 512 * 1024;
export const payoutInput = z
  .strictObject({
    app: words(40).transform(cleanApp),
    fromDay: z.iso.date(),
    toDay: z.iso.date(),
    lines: z
      .array(
        z.strictObject({
          number: words(60)
            .transform(cleanNumber)
            .pipe(z.string().regex(/^\S{1,40}$/)),
          valuePaise: paise,
          paidPaise: z.int().min(-1_000_000_000).max(1_000_000_000).nullable(),
        }),
      )
      .min(1)
      .max(MOST_LINES)
      .refine((all) => new Set(all.map((one) => one.number)).size === all.length, 'Each once'),
  })
  .refine((one) => one.toDay >= one.fromDay, 'The days are the wrong way round');
export type PayoutInput = z.output<typeof payoutInput>;
