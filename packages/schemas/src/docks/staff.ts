import { z } from 'zod';
import { read, type Callable } from './call';
import { amountPaise, id } from './common';

/** What Staff (D12) tells other docks. Hours and tips only: what somebody is paid is not kept. */

const days = z.strictObject({ fromDay: z.iso.date(), toDay: z.iso.date() });

export const staffCalls = {
  /** What each person worked on these days in India. A stay counts on the day on which it began. */
  listHours: read(
    ['staff', 'event'],
    days,
    z.strictObject({
      hours: z.array(
        z.strictObject({
          staffId: id,
          day: z.iso.date(),
          minutes: z.int().min(0),
          /** Stays without a check-out. They are not in `minutes`. */
          open: z.int().min(0),
        }),
      ),
    }),
    [],
  ),

  /** The tips of these days as they were shared out last. */
  listTips: read(
    ['staff', 'event'],
    days,
    z.strictObject({
      tips: z.array(
        z.strictObject({
          tipId: id,
          day: z.iso.date(),
          upiPaise: amountPaise,
          cashPaise: amountPaise,
          shares: z.array(z.strictObject({ staffId: id, amountPaise })),
        }),
      ),
    }),
    [],
  ),
};
export type StaffCalls = Callable<typeof staffCalls>;
