import { z } from 'zod';
import { change, finishing, read, refusal, type Callable } from './call';
import { id, ids, linesOf, name, note, ticketLine, type Channel, type TicketLine } from './common';

export const itemState = z.enum(['new', 'preparing', 'ready', 'served', 'cancelled']);
export type ItemState = z.infer<typeof itemState>;

export const kitchenItem = z.strictObject({
  orderId: id,
  lineId: id,
  /** For a combo: the state of its slowest part. */
  state: itemState,
  /** Waiting for its course to be released. */
  held: z.boolean(),
});
export type KitchenItem = z.infer<typeof kitchenItem>;

const notFound = refusal('not_found');
const course = z.int().min(1).max(9);

export const kitchenCalls = {
  /**
   * Gives the kitchen an order, or lines added to one. A line it already has is not made twice, even
   * when it comes once by event and once by this call. A line of another order is `id_used`.
   */
  takeTicket: change(
    ['staff', 'diner', 'event'],
    {
      ticketId: id,
      orderId: id,
      /** What the cook calls out: a table's name or a token. */
      label: name,
      note,
      lines: linesOf(ticketLine),
      /** Made to try things out. The board marks it, and it has no number. */
      practice: z.boolean().optional(),
    },
    z.strictObject({ ticketId: id }),
    [],
  ),

  /**
   * Stops lines, for a dock that keeps its own orders. Lines on Orders are cancelled there, and the
   * kitchen hears of it by event. A cancelled line stays cancelled: if its ticket arrives only
   * afterwards, it is not made. So a line the kitchen does not know yet is a yes too.
   */
  cancelLines: finishing(
    change(
      ['staff', 'event'],
      { orderId: id, lineIds: ids.min(1), reason: name },
      z.strictObject({ lineIds: ids }),
      [],
    ),
  ),

  /**
   * What the cook calls these orders from now on, after their party moved. For a dock that keeps its
   * own orders: those of Orders are followed by event. One the kitchen does not have
   * changes nothing.
   */
  renameOrders: finishing(
    change(
      ['staff', 'event'],
      { orderIds: ids.min(1), label: name },
      z.strictObject({ orderIds: ids }),
      [],
    ),
  ),

  /** Keeps a course back. Refused once any of it is being made. */
  holdCourse: finishing(
    change(['staff'], { orderId: id, course }, z.strictObject({ lineIds: ids }), [
      notFound,
      refusal('already_started', { lineIds: ids }),
    ]),
  ),

  /** Lets the kitchen start a course. */
  releaseCourse: finishing(
    change(['staff'], { orderId: id, course }, z.strictObject({ lineIds: ids }), [notFound]),
  ),

  /** Every item of these orders. An order the kitchen has not received has none. */
  readItemStates: read(
    ['staff', 'diner', 'event'],
    z.strictObject({ orderIds: ids.min(1) }),
    z.strictObject({ items: z.array(kitchenItem) }),
    [],
  ),
};
export type KitchenCalls = Callable<typeof kitchenCalls>;

/** The record is the order. Read its item states to see what changed. */
export const kitchenEvents = [
  'kitchen.order.items_changed',
  'kitchen.order.ready',
  /** Something was not served after all. Whoever keeps the order opens it again. */
  'kitchen.order.recalled',
] as const;

/**
 * How far an order is once something of it was taken back, from the state of each line that is still
 * wanted. Undefined: all of it is served by now, or nothing is wanted, so there is nothing to open.
 */
export function stageAfterRecall(
  states: readonly (ItemState | undefined)[],
): 'accepted' | 'preparing' | 'ready' | undefined {
  if (states.every((s) => s === 'served')) return undefined;
  if (states.every((s) => s === 'ready' || s === 'served')) return 'ready';
  const begun = states.some((s) => s === 'preparing' || s === 'ready' || s === 'served');
  return begun ? 'preparing' : 'accepted';
}

/** What the cook calls out for an order. */
export function kitchenLabel({
  place,
  token,
  channel,
  practice,
}: {
  readonly place: { readonly name: string } | null;
  readonly token: string | null;
  readonly channel: Channel;
  readonly practice?: boolean | undefined;
}): string {
  if (place !== null) return place.name;
  if (practice === true) return 'Practice';
  const kind = { dine_in: 'Counter', parcel: 'Parcel', delivery: 'Delivery' }[channel];
  if (token === null) return kind;
  return channel === 'dine_in' ? token : `${kind} ${token}`;
}

/**
 * What a record that a device saved without internet means for the cook. The dock that owns the record
 * says it, in `forKitchen` of its `ui/records.ts`, so that the kitchen's board can show an order that
 * came by QR before the server has it.
 */
export interface KitchenNews {
  readonly orderId: string;
  /** What the cook calls out. Undefined when the record does not say. */
  readonly label?: string | undefined;
  readonly note?: string | null;
  /** To be made. */
  readonly lines?: readonly TicketLine[];
  readonly cancelled?: { readonly lineIds: readonly string[]; readonly reason: string };
  /** False for an order at the counter that may still have to be paid, true once someone paid. */
  readonly paid?: boolean;
  /** Everything was handed over. */
  readonly over?: true;
}
export type ForKitchen = Readonly<
  Record<string, (record: { readonly id: string; readonly body: unknown }) => KitchenNews>
>;
