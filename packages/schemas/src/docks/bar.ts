import { z } from 'zod';
import { read, readWhenOn, type Callable } from './call';
import { amountPaise, id, moment } from './common';
import { paidBy } from './payments';

/**
 * What Bar (D20) tells other docks about money for alcohol. It is outside GST and never in Billing or
 * Payments, so whoever counts a drawer or a day has to ask for it here too.
 */
export const barCalls = {
  /** Whether the bar takes money here now. `not_available` when it is off, although it still reads old bills. */
  isTakingPayments: readWhenOn(
    ['staff', 'event'],
    z.strictObject({}),
    z.strictObject({ taking: z.literal(true) }),
    [],
  ),

  /** Cash in the order in which it was saved. Go on with `savedAt` and `moveId` of the last one. */
  listCash: read(
    ['staff', 'event'],
    z.strictObject({
      after: z.strictObject({ savedAt: moment, moveId: id.nullable() }),
      limit: z.int().min(1).max(500),
    }),
    z.strictObject({
      moves: z.array(
        z.strictObject({
          moveId: id,
          kind: z.enum(['taken', 'returned']),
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

  /** What moved by day in India and by way of paying. */
  sumDays: read(
    ['staff', 'event'],
    z.strictObject({ fromDay: z.iso.date(), toDay: z.iso.date() }),
    z.strictObject({
      rows: z.array(
        z.strictObject({
          day: z.iso.date(),
          method: paidBy,
          takenPaise: amountPaise,
          returnedPaise: amountPaise,
        }),
      ),
    }),
    [],
  ),
};
export type BarCalls = Callable<typeof barCalls>;
