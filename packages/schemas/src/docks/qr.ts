import { z } from 'zod';
import { chosenItem } from './menu';
import { change, read, refusal, type Callable } from './call';
import {
  amountPaise,
  id,
  ids,
  linesOf,
  MAX_LINES,
  moment,
  name,
  note,
  orderLine,
  orderStage,
} from './common';
import { changeList, changesAfter, changesLimit, daySpan } from './sums';

export const callReason = z.enum(['water', 'order_help', 'bill', 'clean', 'other']);
export type CallReason = z.infer<typeof callReason>;

/** Where diners are. `sittingId` is null until their table has a sitting. */
const at = { placeId: id, sittingId: id.nullable() };

export const openCall = z.strictObject({
  callId: id,
  ...at,
  reason: callReason,
  note,
  openedAt: moment,
  /** Set once someone tapped "I've got it". */
  takenByStaffId: id.nullable(),
});
export type OpenCall = z.infer<typeof openCall>;

/** Sent by diners, not yet accepted by staff. */
export const waitingOrder = z.strictObject({
  /** Becomes the order's id when staff accept it. */
  orderId: id,
  ...at,
  sentAt: moment,
  lineCount: z.int().min(1).max(200),
  /** As Menu priced it when it was sent, before any tax that comes on top. */
  totalPaise: amountPaise,
});
export type WaitingOrder = z.infer<typeof waitingOrder>;

/**
 * An accepted order that QR ordering keeps itself because Orders was off. An order is here or in
 * Orders, never in both.
 */
export const keptOrder = z.strictObject({
  orderId: id,
  ...at,
  acceptedAt: moment,
  stage: orderStage,
  /** Staff marked it as paid at the counter. A label, not a payment record. */
  markedPaid: z.boolean(),
  /** The lines that are not cancelled, before any tax that comes on top. */
  totalPaise: amountPaise,
});
export type KeptOrder = z.infer<typeof keptOrder>;

/** Dishes that staff want on an accepted order, and what became of it. */
export const guestQuestion = z.strictObject({
  changeId: id,
  /** `agreed` and `confirmed_at_table`: they are on the order. `closed`: the order was over first. */
  status: z.enum(['waiting', 'agreed', 'confirmed_at_table', 'declined', 'withdrawn', 'closed']),
  lines: linesOf(orderLine),
  totalPaise: amountPaise,
  askedAt: moment,
});
export type GuestQuestion = z.infer<typeof guestQuestion>;

export const qrCalls = {
  /**
   * What the guests were asked to add to these orders, oldest first. An order that did not come by QR,
   * or that QR ordering keeps itself, is left out: nobody has to be asked about it.
   */
  readQuestions: read(
    ['staff'],
    z.strictObject({ orderIds: ids }),
    z.strictObject({
      orders: z.array(z.strictObject({ orderId: id, questions: z.array(guestQuestion) })),
    }),
    [],
  ),

  /**
   * For Orders: asks the guests of an accepted QR order whether these dishes may go on it. Nothing is
   * on the order until they say yes or staff record "Confirmed at table". QR ordering then gives the
   * lines to `ordersCalls.addLines`, unchanged and with the same `changeId`. Orders first makes sure
   * that the order still takes more, because it cannot be asked back. Several questions may wait.
   */
  askGuests: change(
    ['staff'],
    {
      orderId: id,
      lines: linesOf(orderLine),
      /** What was chosen of dishes with sizes or extras, by id. A line has only their names. */
      picked: z
        .array(
          z.strictObject({
            lineId: id,
            variantId: id.nullable(),
            choices: chosenItem.shape.choices,
          }),
        )
        .max(MAX_LINES),
    },
    z.strictObject({ orderId: id }),
    [refusal('not_found'), refusal('order_closed'), refusal('table_closed')],
  ),

  /**
   * Every open call, waiting order and kept order that `isOpenOrder` calls open, of these sittings and
   * of diners at these places who have no sitting yet. None is left out. Diners who moved are found by their sitting, never at their old table.
   */
  listOpen: read(
    ['staff', 'event'],
    z.strictObject({ sittingIds: ids, placeIds: ids }),
    z.strictObject({
      calls: z.array(openCall),
      waitingOrders: z.array(waitingOrder),
      keptOrders: z.array(keptOrder),
    }),
    [],
  ),

  /**
   * For a page on a guest's phone: which orders are their party's, whoever took them. It is about the
   * visit that asks and nobody else's, so a dock can only learn of the table that its guest sits at.
   * The request ends with `VISIT_ENDED` once the party has left. Confirm the visit itself first.
   */
  readTable: read(
    ['diner'],
    z.strictObject({}),
    z.strictObject({
      /** What staff call the place. */
      placeName: name,
      /** Empty for a code that is only to try things out. */
      orderIds: ids,
    }),
    [],
  ),

  /**
   * The phones that show these orders, to tell them to look again. It may name one too many, so
   * send them nothing but that.
   */
  listPhones: read(
    ['staff', 'diner', 'event'],
    z.strictObject({ orderIds: ids }),
    z.strictObject({ visitIds: z.array(id) }),
    [],
  ),

  /** What staff recorded as "Confirmed at table" instead of the guest saying yes on their phone. */
  listConfirmedAtTable: read(
    ['staff', 'event'],
    z.strictObject({ span: daySpan, after: changesAfter, limit: changesLimit }),
    changeList,
    [],
  ),
};
export type QrCalls = Callable<typeof qrCalls>;

/**
 * The record is what the name's second word says. `stage_changed` and `marked_paid`
 * are only for kept orders. `question_changed`: staff asked the guests of an order that Orders has
 * something, or it was answered: see `readQuestions`.
 * `qr.sitting.ended` is for spots; Tables ends the sittings of its own tables.
 */
export const qrEvents = [
  'qr.order.sent',
  'qr.order.accepted',
  'qr.order.rejected',
  'qr.order.withdrawn',
  'qr.order.stage_changed',
  'qr.order.marked_paid',
  'qr.order.question_changed',
  'qr.call.opened',
  'qr.call.taken',
  'qr.call.closed',
  'qr.sitting.ended',
] as const;
