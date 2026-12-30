import { displayName, MAX_LINES, recordId, ticketLine } from '@flicker/schemas';
import { z } from 'zod';

/** Lower case, as Postgres gives it back, so that one id is always one text. */
export const id = recordId.toLowerCase();

export const MAX_STATIONS = 30;
/** The target of a station nobody has set. */
export const DEFAULT_TARGET_MINUTES = 15;
export const MAX_EXTRA_MINUTES = 240;

// Postgres cannot store the character U+0000.
const storable = (text: string) => !text.includes('\0');
const name = displayName.refine(storable);
const note = z.string().trim().min(1).max(300).refine(storable).nullable();
const course = z.int().min(1).max(9);

function listOf<T extends z.ZodType>(entry: T, key: (e: z.output<T>) => string, max: number) {
  return z
    .array(entry)
    .min(1)
    .max(max)
    .refine((list) => new Set(list.map(key)).size === list.length, 'The same one is there twice');
}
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

const typedLine = z
  .strictObject({
    lineId: id,
    name,
    amount: ticketLine.shape.amount,
    note,
    /** Null: the main station. */
    stationId: id.nullable(),
    course: course.nullable(),
    hold: z.boolean(),
  })
  .refine((l) => !l.hold || l.course !== null, 'Only a line with a course can be held');
export type TypedLine = z.infer<typeof typedLine>;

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
  lines: listOf(typedLine, (l) => l.lineId, MAX_LINES),
});

export const cancelInput = z.strictObject({ lineIds: idList, reason: name });
export const courseInput = z.strictObject({ course });

export const cookState = z.enum(['new', 'preparing', 'ready', 'served']);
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
