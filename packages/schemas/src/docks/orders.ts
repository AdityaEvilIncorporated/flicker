import { z } from 'zod';
import { change, read, refusal, type Callable } from './call';
import {
  amountPaise,
  channel,
  id,
  ids,
  linesOf,
  moment,
  name,
  note,
  orderLine,
  orderLineView,
} from './common';

export const orderStage = z.enum([
  'draft',
  'waiting',
  'accepted',
  'preparing',
  'ready',
  'served',
  'collected',
  'cancelled',
]);
export type OrderStage = z.infer<typeof orderStage>;

/**
 * Where the food goes. A `table` belongs to Tables; a `spot` is a room, outdoor place or table that
 * QR ordering keeps itself. The sitting is one party's visit, from the dock that owns the place. It
 * stays the same when they move, so orders follow the sitting and not the table.
 */
export const orderPlace = z.strictObject({
  kind: z.enum(['table', 'spot']),
  placeId: id,
  name,
  sittingId: id,
});
export type OrderPlace = z.infer<typeof orderPlace>;

export const orderView = z
  .strictObject({
    orderId: id,
    channel,
    /** Where the party is now. Null for counter, parcel and phone orders. */
    place: orderPlace.nullable(),
    stage: orderStage,
    token: z.string().min(1).max(20).nullable(),
    /** Staff marked it as paid at the counter. A label, not a payment record. */
    markedPaid: z.boolean(),
    note,
    placedAt: moment,
    lines: linesOf(orderLineView),
    /** The lines that are not cancelled, before any tax that comes on top. */
    totalPaise: amountPaise,
  })
  .refine(
    (o) =>
      o.totalPaise ===
      o.lines.reduce((sum, l) => sum + (l.cancelled === null ? l.linePaise : 0), 0),
    'The total does not match the lines',
  );
export type OrderView = z.infer<typeof orderView>;

/** That party has left, or the table is closed. */
const tableClosed = refusal('table_closed');
const notFound = refusal('not_found');
/** Already served, collected or cancelled. */
const orderClosed = refusal('order_closed');

export const ordersCalls = {
  /** Takes an order that staff have accepted. Lines come from Menu's `priceItems`, unchanged. */
  takeOrder: change(
    { orderId: id, channel, place: orderPlace.nullable(), note, lines: linesOf(orderLine) },
    z.strictObject({
      orderId: id,
      stage: orderStage,
      token: z.string().min(1).max(20).nullable(),
    }),
    [tableClosed],
  ),

  /** Adds lines. Nothing already on the order changes. */
  addLines: change(
    { orderId: id, lines: linesOf(orderLine) },
    z.strictObject({ orderId: id, lineIds: ids }),
    [notFound, orderClosed, tableClosed],
  ),

  /**
   * Cancels one whole line. Once the order is accepted this needs `orders.cancel_accepted`, or a
   * manager's approval for that action on this line's id.
   */
  cancelLine: change(
    { orderId: id, lineId: id, reason: name, approvalId: id.nullable() },
    z.strictObject({ orderId: id, lineId: id }),
    [notFound, orderClosed, refusal('needs_approval')],
  ),

  /**
   * Every open order of these sittings; none is left out. Ask with the sitting from Tables' own
   * `readSitting` and its `mergedSittingIds`, or with a spot's sitting.
   */
  listOpenOrders: read(
    { sittingIds: ids.min(1) },
    z.strictObject({ orders: z.array(orderView) }),
    [],
  ),

  /** One order in any stage. For a dock that received an event, which holds only the order's id. */
  readOrder: read({ orderId: id }, orderView, [notFound]),
};
export type OrdersCalls = Callable<typeof ordersCalls>;

/**
 * The record is always the order, so one order's events arrive in turn. They do not say which line:
 * read the order and compare.
 */
export const ordersEvents = [
  'orders.order.accepted',
  'orders.order.lines_added',
  'orders.order.line_cancelled',
  'orders.order.cancelled',
  'orders.order.stage_changed',
  'orders.order.moved',
  'orders.order.marked_paid',
] as const;
