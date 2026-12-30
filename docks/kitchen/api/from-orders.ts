import { ordersCalls, toTicketLine, type CallAnswer, type OrderView } from '@flicker/schemas';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { kitchenManifest } from '../manifest';
import type { Work } from './store';
import { cancelLines, renameOrder, serveOrder, takeTicket } from './tickets';

/** What the cook calls out for an order from Orders. */
export function labelOf({ place, token, channel }: OrderView): string {
  if (place !== null) return place.name;
  const kind = { dine_in: 'Counter', parcel: 'Parcel', delivery: 'Delivery' }[channel];
  if (token === null) return kind;
  return channel === 'dine_in' ? token : `${kind} ${token}`;
}

/**
 * Brings the kitchen up to date with one order. It reads the order as it is now and never trusts
 * what the event was about, so events may come late, twice or in any order.
 */
export async function followOrder(
  work: Work,
  order: OrderView,
  /** A cook already works on it: it was handed to them by QR, also if it still waits for payment. */
  { cooking = false }: { cooking?: boolean } = {},
): Promise<void> {
  const { orderId, stage } = order;
  // Nobody has said yes to it yet.
  if (stage === 'draft' || (stage === 'waiting' && !cooking)) return;

  const lines = order.lines.filter((l) => l.cancelled === null).map(toTicketLine);
  const over = stage === 'served' || stage === 'collected' || stage === 'cancelled';
  // Before cancelling, so that an order with something new in it is not called ready in between.
  // Once it was handed over, what the kitchen never got was made without it.
  if (!over && lines.length > 0) {
    const taken = await takeTicket(work, {
      ticketId: work.changeId,
      orderId,
      label: labelOf(order),
      typed: false,
      note: order.note,
      lines,
    });
    if (taken === 'id_used') throw new Error('A line of this order belongs to another order');
  }

  const reasons = new Map<string, string[]>();
  for (const line of order.lines) {
    const reason = line.cancelled?.reason ?? (stage === 'cancelled' ? 'Order cancelled' : null);
    if (reason !== null) reasons.set(reason, [...(reasons.get(reason) ?? []), line.lineId]);
  }
  for (const [reason, lineIds] of reasons) {
    const done = await cancelLines(work, { orderId, lineIds, reason });
    if (done === 'id_used') throw new Error('A line of this order belongs to another order');
  }

  if (over) await renameOrder(work, orderId, labelOf(order));
  if (stage === 'served' || stage === 'collected') await serveOrder(work, orderId);
}

export function createKitchenConsumer(now: () => Date = () => new Date()) {
  const follow = async ({ tx, session, event, callDock }: EventHandlerContext): Promise<void> => {
    const answer: CallAnswer<typeof ordersCalls.readOrder> = await callDock(
      'orders',
      ordersCalls,
    ).readOrder({ orderId: event.recordId });
    // Thrown, so that it is tried again. An order must not go missing without a trace.
    if (!answer.ok) throw new Error(`Orders did not show the order: ${answer.refusal.reason}`);
    const work = { tx, session, now: now(), changeId: event.id, staffId: null };
    await followOrder(work, answer.value);
  };
  return defineEventConsumer(kitchenManifest, {
    'orders.order.accepted': follow,
    'orders.order.lines_added': follow,
    'orders.order.line_cancelled': follow,
    'orders.order.cancelled': follow,
    'orders.order.stage_changed': follow,
    'orders.order.moved': follow,
  });
}

/** Pass it to the server beside the dock. */
export const kitchenConsumer = createKitchenConsumer();
