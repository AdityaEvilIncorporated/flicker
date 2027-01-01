import { z } from 'zod';
import { read, readWhenOn, refusal, type Callable } from './call';
import { amountPaise, id, ids, moment } from './common';

/** What Payments (D04) tells other docks about money from guests. */

export const paidBy = z.enum(['cash', 'upi', 'card']);

const window = {
  /** From this moment on. */
  from: moment,
  /** Up to and without this one. */
  to: moment,
};
/** By when the money moved: a payment from a device without internet counts when it was taken. */
const sums = {
  /** Also what was reversed since. */
  takenPaise: amountPaise,
  takenCount: z.int().min(0),
  /** Recorded by mistake and taken back in this time, whenever it was recorded. */
  reversedPaise: amountPaise,
  reversedCount: z.int().min(0),
  /** Given back to guests. */
  returnedPaise: amountPaise,
};

export const paymentsCalls = {
  /** How far a bill is paid, with everything paid on the bills it corrects. */
  readPaid: read(
    ['staff', 'event'],
    z.strictObject({ billId: id }),
    z.strictObject({
      /** What the bill comes to now, less refunds. */
      owedPaise: amountPaise,
      paidPaise: amountPaise,
      /** `paidPaise` reaches what is owed. A bill of nothing is paid. */
      isPaid: z.boolean(),
      methods: z.array(paidBy),
    }),
    [refusal('not_found')],
  ),

  /**
   * Whether payments are recorded here now. `not_available` when Payments is off or not there, although
   * it still reads old ones. For a dock that waits until a bill is paid.
   */
  isTakingPayments: readWhenOn(
    ['staff', 'event'],
    z.strictObject({}),
    z.strictObject({ taking: z.literal(true) }),
    [],
  ),

  /**
   * Money that moved in a time, by who had it, where and how. For a cash drawer give its devices.
   * What is in the drawer is `takenPaise - reversedPaise - returnedPaise` of cash.
   */
  sumMoves: read(
    ['staff', 'event'],
    z.strictObject({ ...window, deviceIds: ids.nullable(), staffIds: ids.nullable() }),
    z.strictObject({
      rows: z.array(
        z.strictObject({
          /** Who took it, reversed it or gave it back. Null for an owner without a device. */
          staffId: id.nullable(),
          deviceId: id.nullable(),
          method: paidBy,
          ...sums,
        }),
      ),
    }),
    [],
  ),

  /** The same by day in India, for reports. */
  sumDays: read(
    ['staff', 'event'],
    z.strictObject({ fromDay: z.iso.date(), toDay: z.iso.date() }),
    z.strictObject({
      rows: z.array(z.strictObject({ day: z.iso.date(), method: paidBy, ...sums })),
    }),
    [],
  ),
};
export type PaymentsCalls = Callable<typeof paymentsCalls>;

/** The record is the bill that counts. Sent once it is paid, and again if it was open in between. */
export const paymentsEvents = ['payments.bill.paid'] as const;
