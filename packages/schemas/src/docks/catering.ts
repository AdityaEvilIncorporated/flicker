import { z } from 'zod';
import { read, type Callable } from './call';
import { amountPaise, id, moment } from './common';

/**
 * What Catering (D22) tells other docks. Advances and balances are written down there and nowhere
 * else, so whoever counts a drawer has to ask for the cash here too.
 */
export const cateringCalls = {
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
          /** An entry that was taken back is here a second time, the other way round. */
          kind: z.enum(['taken', 'returned']),
          staffId: id.nullable(),
          deviceId: id.nullable(),
          amountPaise,
          savedAt: moment,
        }),
      ),
    }),
    [],
  ),
};
export type CateringCalls = Callable<typeof cateringCalls>;
