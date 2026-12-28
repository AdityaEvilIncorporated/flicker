import { z } from 'zod';
import { read, type Callable } from './call';
import { amountPaise, id, ids, moment, note } from './common';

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

export const qrCalls = {
  /**
   * Every open call and waiting order of these sittings, and of diners at these places who have no
   * sitting yet. Diners who moved are found by their sitting, never at their old table.
   */
  listOpen: read(
    { sittingIds: ids, placeIds: ids },
    z.strictObject({ calls: z.array(openCall), waitingOrders: z.array(waitingOrder) }),
    [],
  ),
};
export type QrCalls = Callable<typeof qrCalls>;

/** The record is the order or the call. */
export const qrEvents = [
  'qr.order.sent',
  'qr.order.accepted',
  'qr.order.rejected',
  'qr.order.withdrawn',
  'qr.call.opened',
  'qr.call.taken',
  'qr.call.closed',
] as const;
