import { z } from 'zod';
import { change, finishing, read, readWhenOn, refusal, type Callable } from './call';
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
  orderStage,
} from './common';
import { changeList, changesAfter, changesLimit, daySpan, hourCount, soldItem } from './sums';

/**
 * Where the food goes. A `table` belongs to Tables; a `spot` is a room, outdoor place or table that
 * QR ordering keeps itself. The sitting is one party's visit, from the dock that owns the place. It
 * stays the same when they move, so orders follow the sitting and not the table. Orders learns that it
 * ended from `tables.sitting.ended` or `qr.sitting.ended`.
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
    /** When somebody last said that it was served or collected, while it is. */
    handedOverAt: moment.optional(),
    /**
     * When it was begun, by the server's clock, or on the device if it was made without internet. A
     * held order is begun long before it is placed, and a guest's order when the guest sent it.
     */
    begunAt: moment.optional(),
    /** Made to try things out. It never counts in a bill, a report, stock or a token number. */
    practice: z.boolean().optional(),
    /** Of the device that took it. Null when that was no device of the restaurant, as with a diner. */
    outletId: id.nullable().optional(),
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
/** Already served, collected or cancelled: nothing can be added or cancelled. It may be unpaid. */
const orderClosed = refusal('order_closed');

/**
 * Orders of one party that could be billed, as Orders' screens hand them to whoever makes bills. Also
 * what is only on that device, so it works without internet. In the slot `orders.to-bill`, as JSON in
 * `parties`.
 */
export interface PartyToBill {
  /** What staff call it, such as a table's name or a token. */
  readonly label: string;
  readonly orders: readonly {
    readonly orderId: string;
    /** Something about it is on this device only. */
    readonly unsent: boolean;
    /** Without those that were cancelled. */
    readonly lines: readonly Pick<
      z.infer<typeof orderLine>,
      | 'lineId'
      | 'name'
      | 'variantName'
      | 'choices'
      | 'amount'
      | 'unitPaise'
      | 'linePaise'
      | 'taxClass'
    >[];
  }[];
}

export const ordersCalls = {
  /**
   * Takes an accepted order. Lines come from Menu's `priceItems`, unchanged. A diner's request may
   * lead here when the restaurant only checks the first order of a visit.
   */
  takeOrder: change(
    ['staff', 'diner', 'event'],
    {
      orderId: id,
      channel,
      place: orderPlace.nullable(),
      note,
      lines: linesOf(orderLine),
      /**
       * When the guest sent it, if staff say yes later. Billing goes by it while it is read-only, so
       * give only a time that the server knows or has checked. Later than now counts as now.
       */
      begunAt: moment.optional(),
      /** From a practice code. At a table, Tables says whether it is a practice one. */
      practice: z.boolean().optional(),
    },
    z.strictObject({
      orderId: id,
      stage: orderStage,
      token: z.string().min(1).max(20).nullable(),
    }),
    [tableClosed],
  ),

  /**
   * Adds lines. Nothing already on the order changes. `order_full` means that it would pass
   * `MAX_LINES`: start another order for the same sitting.
   */
  addLines: change(
    ['staff', 'diner', 'event'],
    { orderId: id, lines: linesOf(orderLine) },
    z.strictObject({ orderId: id, lineIds: ids }),
    [notFound, orderClosed, tableClosed, refusal('order_full')],
  ),

  /**
   * Cancels one whole line. Once the order is accepted this needs `orders.cancel_accepted`, or a
   * manager's approval for that action, this line's id and its `linePaise`. A line that is already
   * cancelled gets a yes, also from a second device. Cancelling the last line cancels the order.
   */
  cancelLine: finishing(
    change(
      ['staff'],
      { orderId: id, lineId: id, reason: name, approvalId: id.nullable() },
      z.strictObject({ orderId: id, lineId: id }),
      [notFound, orderClosed, refusal('needs_approval')],
    ),
  ),

  /**
   * Marks an order as paid, or a part of it, because a bill with it was paid. `amountPaise` is what the
   * bill has of its lines, before tax. What is marked already is not marked again, so an order that
   * staff marked before stays as it is, and so does a cancelled one. The mark has the id `changeId`.
   */
  markPaid: finishing(
    change(
      ['staff', 'event'],
      { orderId: id, amountPaise, method: z.enum(['cash', 'upi', 'card']).nullable() },
      z.strictObject({ orderId: id, markedPaid: z.boolean() }),
      [notFound],
    ),
  ),

  /**
   * The bill is open again, because a payment was taken back: these marks, each the `changeId` of a
   * `markPaid`, do not count any more. One that is not there is passed over. What staff marked
   * themselves stays.
   */
  undoPaid: finishing(
    change(
      ['staff', 'event'],
      { orderId: id, markIds: ids.min(1) },
      z.strictObject({ orderId: id, markedPaid: z.boolean() }),
      [notFound],
    ),
  ),

  /**
   * Every order of these sittings that `isOpenOrder` calls open, so also a served one that is not
   * paid. None is left out. Ask with the sitting from Tables' own
   * `readSitting` and its `mergedSittingIds`, or with a spot's sitting.
   */
  listOpenOrders: read(
    ['staff', 'diner', 'event'],
    z.strictObject({ sittingIds: ids.min(1) }),
    z.strictObject({ orders: z.array(orderView) }),
    [],
  ),

  /**
   * Every order of one sitting in any stage, also paid, cancelled and practice ones. For a dock that
   * looks at a whole meal. An order that was closed before its party joined another stays with the
   * sitting it had.
   */
  listSittingOrders: read(
    ['staff', 'diner'],
    z.strictObject({ sittingId: id }),
    z.strictObject({ orders: z.array(orderView) }),
    [],
  ),

  /** One order in any stage. For a dock that received an event, which holds only the order's id. */
  readOrder: read(['staff', 'diner', 'event'], z.strictObject({ orderId: id }), orderView, [
    notFound,
  ]),

  /**
   * Whether orders are taken here now. `not_available` when Orders is off or not there, although it
   * still reads old ones. For a dock that asks for an order, and otherwise lets staff type.
   */
  isTakingOrders: readWhenOn(
    ['staff'],
    z.strictObject({}),
    z.strictObject({ taking: z.literal(true) }),
    [],
  ),

  /**
   * Orders by the day they were placed, for reports: accepted ones, without practice and without what
   * was cancelled. Amounts are as ordered, before discount and before tax that comes on top.
   */
  sumOrderDays: read(
    ['staff', 'event'],
    daySpan,
    z.strictObject({
      rows: z.array(
        z.strictObject({ day: z.iso.date(), channel, orders: z.int().min(1), amountPaise }),
      ),
    }),
    [],
  ),
  sumOrderItems: read(
    ['staff', 'event'],
    daySpan,
    z.strictObject({ items: z.array(soldItem) }),
    [],
  ),
  sumOrderHours: read(
    ['staff', 'event'],
    daySpan,
    z.strictObject({ hours: z.array(hourCount) }),
    [],
  ),
  /** Dishes cancelled on these days after staff had taken the order. */
  listCancelledItems: read(
    ['staff', 'event'],
    z.strictObject({ span: daySpan, after: changesAfter, limit: changesLimit }),
    changeList,
    [],
  ),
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
