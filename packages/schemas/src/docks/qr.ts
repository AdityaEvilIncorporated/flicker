import { z } from 'zod';
import { read, type Callable } from './call';
import { amountPaise, id, ids, moment, note, orderStage } from './common';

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

export const qrCalls = {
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
};
export type QrCalls = Callable<typeof qrCalls>;

/**
 * The record is what the name's second word says. The last two order events are only for kept orders.
 * `qr.sitting.ended` is for spots; Tables ends the sittings of its own tables.
 */
export const qrEvents = [
  'qr.order.sent',
  'qr.order.accepted',
  'qr.order.rejected',
  'qr.order.withdrawn',
  'qr.order.stage_changed',
  'qr.order.marked_paid',
  'qr.call.opened',
  'qr.call.taken',
  'qr.call.closed',
  'qr.sitting.ended',
] as const;
