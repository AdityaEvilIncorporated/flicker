import { z } from 'zod';
import { change, finishing, read, readWhenOn, refusal, type Callable } from './call';
import { amountPaise, id, ids, moment, name } from './common';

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
  /** How far a bill is paid, with everything paid on the bills it corrects, and what is on an account. */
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
    ['staff', 'diner', 'event'],
    z.strictObject({}),
    z.strictObject({ taking: z.literal(true) }),
    [],
  ),

  /**
   * How far a bill is settled, and how much of that is on a customer's account and not paid yet. Ask
   * with any bill of a correction: the answer is about the one that counts.
   */
  readAccount: read(
    ['staff', 'event'],
    z.strictObject({ billId: id }),
    z.strictObject({
      billId: id,
      number: z.string().min(1).max(30),
      isVoid: z.boolean(),
      duePaise: amountPaise,
      onAccountPaise: amountPaise,
      /** Settled for more than the bill comes to now, after a refund or a void. */
      overPaise: amountPaise,
    }),
    [refusal('not_found')],
  ),

  /**
   * A customer pays this part of a bill later, and another dock keeps account of it. Nothing is to pay
   * now, so the bill counts as paid. No money moved: it is in none of the sums here.
   */
  putOnAccount: change(
    ['staff'],
    { billId: id, amountPaise: amountPaise.min(1), duePaise: amountPaise },
    z.strictObject({ billId: id, duePaise: amountPaise }),
    [
      refusal('not_found'),
      refusal('bill_void'),
      /** `duePaise` is not what is to pay now. */
      refusal('due_changed', { duePaise: amountPaise }),
      refusal('more_than_due'),
    ],
  ),

  /** Takes some of it off again: a mistake, or the bill is less now. */
  takeOffAccount: finishing(
    change(
      ['staff', 'event'],
      { billId: id, amountPaise: amountPaise.min(1) },
      z.strictObject({ billId: id, duePaise: amountPaise }),
      [refusal('not_found'), refusal('more_than_on_account')],
    ),
  ),

  /**
   * Cash that went in or out of a drawer for something that is no bill, such as prepaid credit. The dock
   * that asks keeps account of what it was for. It is only in `listCash`, so that the drawer is right:
   * it is no payment, and in none of the sums. `undoes` is the `changeId` of cash that was recorded by
   * mistake: all of it leaves the drawer where it was counted. Without it, it moves at the device of
   * whoever asks. Nothing happens if that cash was never recorded, as when Payments was off.
   */
  recordCash: finishing(
    change(
      ['staff'],
      { amountPaise: amountPaise.min(1), way: z.enum(['in', 'out']), undoes: id.optional() },
      z.strictObject({}),
      [],
    ),
  ),

  /**
   * Money that moved in a time, by who had it, where and how. For a cash drawer give its devices.
   * What came into it is `takenPaise - reversedPaise - returnedPaise` of cash.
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

  /**
   * Cash that moved, each time once, in the order in which the server heard of it, so a payment from a
   * device without internet comes late. For a dock that keeps account of where the cash is. Go on with
   * `savedAt` and `moveId` of the last one. Ask again a few minutes back too: what was being saved at
   * the same moment may turn up behind it.
   */
  listCash: read(
    ['staff', 'event'],
    z.strictObject({
      after: z.strictObject({ savedAt: moment, moveId: id.nullable() }),
      limit: z.int().min(1).max(500),
    }),
    z.strictObject({
      moves: z.array(
        z.strictObject({
          /** Of the payment, of its reversal, of the money given back, or of other cash. */
          moveId: id,
          kind: z.enum(['taken', 'reversed', 'returned']),
          /** The payment that was taken back. Null otherwise. */
          paymentId: id.nullable(),
          /** Who took it, took it back or gave it back. Null for an owner without a device. */
          staffId: id.nullable(),
          deviceId: id.nullable(),
          amountPaise,
          at: moment,
          savedAt: moment,
        }),
      ),
    }),
    [],
  ),

  /** Bills on which something is still to pay, the newest first. */
  listUnpaid: read(
    ['staff', 'event'],
    z.strictObject({ limit: z.int().min(1).max(50) }),
    z.strictObject({
      bills: z.array(
        z.strictObject({
          billId: id,
          number: z.string().min(1).max(30),
          label: name.nullable(),
          issuedAt: moment,
          duePaise: amountPaise,
        }),
      ),
      total: z.int().min(0),
      totalPaise: amountPaise,
    }),
    [],
  ),

  /** What moved by day in India and by way of paying, for reports. */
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
