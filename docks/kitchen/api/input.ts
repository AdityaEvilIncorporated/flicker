import { z } from 'zod';
import { cookState, course, id, listOf, name, note, typedLines } from '../offline-bodies';

export { id } from '../offline-bodies';

export const MAX_STATIONS = 30;
/** With removed ones, which stay for ever because old tickets name them. */
export const MOST_STATIONS_KEPT = 300;
/** The target of a station nobody has set. */
export const DEFAULT_TARGET_MINUTES = 15;
export const MAX_EXTRA_MINUTES = 240;

const idList = listOf(id, (v) => v, 500);

const station = {
  name,
  targetMinutes: z.int().min(1).max(240),
  screen: z.boolean(),
  slip: z.boolean(),
  spoken: z.boolean(),
};
export const newStationInput = z.strictObject({ id, ...station });
/** Only what is named changes, so two managers editing at once both keep their change. */
export const stationInput = z
  .strictObject({ ...station, position: z.int().min(0).max(1000) })
  .partial()
  .refine((s) => Object.keys(s).length > 0, 'Nothing to change');

export const routingInput = z.strictObject({
  routes: listOf(
    z.strictObject({
      kind: z.enum(['item', 'category']),
      targetId: id,
      /** Null goes back to the category's station, or to the main one. */
      stationId: id.nullable(),
    }),
    (r) => r.targetId,
    1000,
  ),
});

export const typedTicketInput = z.strictObject({
  id,
  /** A new order, or more for one that was typed here before. */
  to: z.union([
    z.strictObject({ label: name }),
    /** To try things out. Marked as practice everywhere, and never counted. */
    z.strictObject({ practice: z.literal(true) }),
    z.strictObject({ orderId: id }),
  ]),
  note,
  lines: typedLines,
});

export const cancelInput = z.strictObject({ lineIds: idList, reason: name });
export const courseInput = z.strictObject({ course });

export const moveInput = z.strictObject({
  to: cookState,
  /** `from` is what the screen showed. If somebody else was first, the tap is refused. */
  items: listOf(z.strictObject({ itemId: id, from: cookState }), (i) => i.itemId, 500),
});
export const moreTimeInput = z.strictObject({ itemIds: idList, minutes: z.int().min(1).max(60) });
export const problemInput = z.strictObject({
  itemIds: idList,
  /** Null: it is solved. */
  problem: z.strictObject({ note }).nullable(),
});
export const ticketsInput = z.strictObject({ ticketIds: idList });
export const slipsInput = z.strictObject({ slipIds: idList });
export const soldOutInput = z.strictObject({
  targetId: id,
  soldOut: z.boolean(),
  /** When the person tapped, by the clock of their device. */
  markedAt: z.iso.datetime(),
});
