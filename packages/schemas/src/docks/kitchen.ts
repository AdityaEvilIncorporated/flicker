import { z } from 'zod';
import { change, finishing, read, refusal, type Callable } from './call';
import { id, ids, linesOf, name, note, ticketLine } from './common';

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
export const kitchenEvents = ['kitchen.order.items_changed', 'kitchen.order.ready'] as const;
