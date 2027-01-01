import { z } from 'zod';
import { read, type Callable } from './call';
import { amountPaise, id, moment, note } from './common';

/** What Shifts (D09) tells other docks about the cash in the drawers. */

/** Below 0 when something is missing. */
const plusOrMinus = z.int().min(-1_000_000_000_000).max(1_000_000_000_000);
const days = z.strictObject({ fromDay: z.iso.date(), toDay: z.iso.date() });

/** `paid`: for something small, such as milk. `added`: change brought. `safe`: put away or banked. */
export const pettyCashKind = z.enum(['paid', 'added', 'safe']);

export const shiftsCalls = {
  /** The shifts that were closed on these days in India, the oldest first. At most 92 days at once. */
  listClosedShifts: read(
    ['staff', 'event'],
    days,
    z.strictObject({
      shifts: z.array(
        z.strictObject({
          shiftId: id,
          deviceId: id,
          outletId: id.nullable(),
          openedAt: moment,
          closedAt: moment,
          day: z.iso.date(),
          openedBy: id,
          /** Null for an owner without a device. */
          closedBy: id.nullable(),
          openingPaise: amountPaise,
          countedPaise: amountPaise,
          /** Null when nobody knows the cash sales, because Payments was off and nobody typed them. */
          expectedPaise: plusOrMinus.nullable(),
          /** Below 0 when the drawer was short. */
          differencePaise: plusOrMinus.nullable(),
          reason: note,
        }),
      ),
    }),
    [],
  ),

  /**
   * Petty cash of these days, the oldest first, without what was taken back. Accounts takes each `paid`
   * one as an expense once, by its id. One can still be taken back until its shift is closed.
   */
  listPettyCash: read(
    ['staff', 'event'],
    days,
    z.strictObject({
      moves: z.array(
        z.strictObject({
          moveId: id,
          shiftId: id,
          kind: pettyCashKind,
          amountPaise,
          reason: z.string().min(1).max(120),
          staffId: id.nullable(),
          at: moment,
          day: z.iso.date(),
          /** Its shift is closed, so it stays as it is. */
          isFinal: z.boolean(),
        }),
      ),
    }),
    [],
  ),
};
export type ShiftsCalls = Callable<typeof shiftsCalls>;
