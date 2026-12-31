import {
  isOpenOrder,
  kitchenLabel,
  ordersCalls,
  printingCalls,
  toTicketLine,
  type CallAnswer,
  type OrderView,
} from '@flicker/schemas';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { kitchenManifest } from '../manifest';
import type { Work } from './store';
import { cancelLines, renameOrder, serveOrder, takeTicket } from './tickets';

const OVER: readonly OrderView['stage'][] = ['served', 'collected', 'cancelled'];

/**
 * Lines that Orders is done with. The kitchen may never have got them, when all of it happened
 * without internet, and then there is nothing left to do for a tap about them.
 */
export function endedLines(order: OrderView | undefined): readonly OrderView['lines'][number][] {
  if (order === undefined) return [];
  const over = OVER.includes(order.stage);
  return order.lines.filter((l) => over || l.cancelled !== null);
}

/** Handed over and paid. What a cook takes back is made, but the order stays closed. */
export const isClosed = (order: OrderView | undefined): boolean =>
  order !== undefined && order.stage !== 'cancelled' && !isOpenOrder(order);

/**
 * Brings the kitchen up to date with one order. It reads the order as it is now and never trusts
 * what the event was about, so events may come late, twice or in any order. With `mayBegin` false the
 * kitchen is read-only and gets no new ticket, but still hears what is cancelled or served.
 */
export async function followOrder(
  work: Work,
  order: OrderView,
  /** A cook already works on it: it was handed to them by QR, also if it still waits for payment. */
  { cooking = false, mayBegin = true }: { cooking?: boolean; mayBegin?: boolean } = {},
): Promise<void> {
  const { orderId, stage } = order;
  // Nobody has said yes to it yet.
  if (stage === 'draft' || (stage === 'waiting' && !cooking)) return;

  const lines = order.lines
    .filter((l) => l.cancelled === null)
    .map((l) => ({ ...toTicketLine(l), added: l.added }));
  const outletId = order.outletId ?? null;
  const over = OVER.includes(stage);
  // Before cancelling, so that an order with something new in it is not called ready in between.
  // Once it was handed over, what the kitchen never got was made without it.
  if (!over && mayBegin && lines.length > 0) {
    const taken = await takeTicket(work, {
      ticketId: work.changeId,
      orderId,
      label: kitchenLabel(order),
      typed: false,
      practice: order.practice === true,
      note: order.note,
      outletId,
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
    const done = await cancelLines(work, { orderId, lineIds, reason, outletId });
    if (done === 'id_used') throw new Error('A line of this order belongs to another order');
  }

  if (stage === 'served' || stage === 'collected') {
    const { handedOverAt: at } = order;
    await serveOrder(work, orderId, at === undefined ? undefined : new Date(at));
  }
  // Last: it holds the order's row, and a cook's tap takes the kitchen's lock before that.
  if (over) await renameOrder(work, orderId, kitchenLabel(order));
}

export function createKitchenConsumer(now: () => Date = () => new Date()) {
  const follow = async ({
    tx,
    session,
    event,
    callDock,
    mayBegin,
  }: EventHandlerContext): Promise<void> => {
    const answer: CallAnswer<typeof ordersCalls.readOrder> = await callDock(
      'orders',
      ordersCalls,
    ).readOrder({ orderId: event.recordId });
    // Thrown, so that it is tried again. An order must not go missing without a trace.
    if (!answer.ok) throw new Error(`Orders did not show the order: ${answer.refusal.reason}`);
    const work = {
      tx,
      session,
      now: now(),
      changeId: event.id,
      staffId: null,
      printing: callDock('printing', printingCalls),
    };
    await followOrder(work, answer.value, { mayBegin });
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
