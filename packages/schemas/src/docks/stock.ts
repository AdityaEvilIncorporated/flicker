import { z } from 'zod';
import { read, type Callable } from './call';
import { amountPaise, id, name } from './common';

/** What Stock (D10) tells other docks: what was bought, for whoever adds up what was spent. */
export const stockCalls = {
  /** The purchases with a bill of these days in India. One that was taken back is left out. */
  listPurchases: read(
    ['staff', 'event'],
    z.strictObject({ fromDay: z.iso.date(), toDay: z.iso.date() }),
    z.strictObject({
      purchases: z.array(
        z.strictObject({
          purchaseId: id,
          day: z.iso.date(),
          supplier: name,
          billNumber: z.string().min(1).max(40).nullable(),
          totalPaise: amountPaise,
        }),
      ),
    }),
    [],
  ),
};
export type StockCalls = Callable<typeof stockCalls>;
