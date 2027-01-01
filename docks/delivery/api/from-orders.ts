import { billingCalls, ordersCalls, type OrderLineView, type OrderView } from '@flicker/schemas';
import { businessDate } from '@flicker/money';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { and, eq, inArray } from 'drizzle-orm';
import * as t from '../db/schema';
import { deliveryManifest } from '../manifest';
import { addStep, deliveryOf, findDelivery, linesOf, lockDeliveries, type Act } from './store';

const cut = (text: string, most: number) => text.slice(0, most);

function lineOf(line: OrderLineView) {
  const choices = line.choices.map((one) =>
    one.count === 1 ? one.name : `${one.count} ${one.name}`,
  );
  const details = [...choices, ...(line.note === null ? [] : [line.note])].join(', ');
  const variant = line.variantName === null ? '' : `, ${line.variantName}`;
  return {
    name: cut(`${line.name}${variant}`, 300),
    details: details === '' ? null : cut(details, 2_000),
    unit: line.amount.unit,
    quantity: line.amount.unit === 'piece' ? line.amount.count : line.amount.grams,
  };
}

/**
 * Brings a delivery up to date with its order. It reads the order as it is now, so messages may come
 * late, twice or in any order. With `mayBegin` false nothing new is put in the log.
 */
export async function followOrder(
  act: Omit<Act, 'log'>,
  order: OrderView,
  mayBegin = true,
  /** Asked once it is this one's turn, or a bill made meanwhile would be forgotten again. */
  billed: () => Promise<Billed> = () => Promise.resolve(NOT_BILLED),
): Promise<void> {
  if (order.channel !== 'delivery' || order.practice === true) return;
  // Nobody has said yes to it yet.
  if (order.stage === 'draft' || order.stage === 'waiting') return;
  const { tx, session, at } = act;
  const { tenantId } = session;
  const whole: Act = { ...act, log: () => Promise.resolve() };
  await lockDeliveries(act);
  const id = order.orderId;
  const isCancelled = (line: OrderLineView) =>
    line.cancelled !== null || order.stage === 'cancelled';
  const now = {
    totalPaise: order.totalPaise,
    orderPaid: order.markedPaid && order.totalPaise > 0,
    orderLabel: order.token,
    ...(await billed()),
  };
  const before = await findDelivery(act, id);
  if (before === undefined) {
    // It was cancelled before anybody heard of it.
    if (!mayBegin || order.lines.every(isCancelled)) return;
    const takenAt = new Date(order.placedAt);
    await tx.insert(t.deliveries).values({
      ...{ tenantId, id, orderId: id, ...now, takenAt, day: businessDate(takenAt) },
    });
  } else {
    await tx
      .update(t.deliveries)
      .set(now)
      .where(and(eq(t.deliveries.tenantId, tenantId), eq(t.deliveries.id, id)));
  }

  const l = t.lines;
  const known = new Map(((await linesOf(act, [id])).get(id) ?? []).map((one) => [one.id, one]));
  const fresh = order.lines.filter((one) => !known.has(one.lineId));
  if (fresh.length > 0) {
    await tx.insert(l).values(
      fresh.map((line, n) => ({
        ...{ tenantId, id: line.lineId, deliveryId: id, position: known.size + n },
        ...{ ...lineOf(line), cancelledAt: isCancelled(line) ? at : null },
      })),
    );
  }
  const gone = order.lines.filter(
    (one) => isCancelled(one) && known.get(one.lineId)?.cancelledAt === null,
  );
  if (gone.length > 0) {
    await tx
      .update(l)
      .set({ cancelledAt: at })
      .where(
        and(
          eq(l.tenantId, tenantId),
          inArray(
            l.id,
            gone.map((one) => one.lineId),
          ),
        ),
      );
  }
  const delivery = await deliveryOf(act, id);
  // One that has left is for people to bring back.
  if (order.lines.every(isCancelled) && (delivery.stage === 'new' || delivery.stage === 'packed')) {
    await addStep(whole, delivery, 'cancelled', { reason: 'in_orders' });
  }
  tellScreens(session, deliveryManifest, id);
}

/** What the bills come to, and what the lines on them came to before discount and tax on top. */
type Billed = Pick<typeof t.deliveries.$inferSelect, 'billPaise' | 'billedLinesPaise'>;
const NOT_BILLED: Billed = { billPaise: null, billedLinesPaise: null };

/**
 * What the bills of this order come to. Nothing without a bill, and for a bill together with other
 * orders, because nobody can say which part of it is paid at this door.
 */
async function billedFor(
  callDock: EventHandlerContext['callDock'],
  orderId: string,
): Promise<Billed> {
  const answer = await callDock('billing', billingCalls).listOrderBills({ orderId });
  // Billing is not there, or has never been on.
  if (!answer.ok || answer.value.bills.length === 0) return NOT_BILLED;
  const { bills } = answer.value;
  if (bills.some((bill) => bill.orderIds.length !== 1)) return NOT_BILLED;
  return {
    billPaise: bills.reduce((sum, bill) => sum + bill.payablePaise - bill.refundedPaise, 0),
    billedLinesPaise: bills
      .flatMap((bill) => bill.orders)
      .reduce((sum, order) => sum + order.linesPaise, 0),
  };
}

/** A bill was made, voided or given back, so the sum to collect may be another one. */
async function followBill(context: EventHandlerContext): Promise<void> {
  const { tx, session, event, callDock } = context;
  const answer = await callDock('billing', billingCalls).readBill({ billId: event.recordId });
  if (!answer.ok) throw new Error(`Billing did not show the bill: ${answer.refusal.reason}`);
  await lockDeliveries({ tx, session });
  for (const orderId of answer.value.orderIds) {
    const delivery = await findDelivery({ tx, session }, orderId);
    // Not in the log yet, or never: it asks for its bill when it comes.
    if (delivery === undefined) continue;
    const billed = await billedFor(callDock, orderId);
    if (
      billed.billPaise === delivery.billPaise &&
      billed.billedLinesPaise === delivery.billedLinesPaise
    ) {
      continue;
    }
    await tx
      .update(t.deliveries)
      .set(billed)
      .where(and(eq(t.deliveries.tenantId, session.tenantId), eq(t.deliveries.id, orderId)));
    tellScreens(session, deliveryManifest, orderId);
  }
}

export function createDeliveryConsumer(now: () => Date = () => new Date()) {
  const follow = async ({
    tx,
    session,
    event,
    callDock,
    mayBegin,
  }: EventHandlerContext): Promise<void> => {
    const answer = await callDock('orders', ordersCalls).readOrder({ orderId: event.recordId });
    // Thrown, so that it is tried again. An order must not go missing without a trace.
    if (!answer.ok) throw new Error(`Orders did not show the order: ${answer.refusal.reason}`);
    await followOrder(
      {
        ...{ tx, session, changeId: event.id, at: now() },
        ...{ staffId: null, deviceId: null, offline: false },
      },
      answer.value,
      mayBegin,
      () => billedFor(callDock, event.recordId),
    );
  };
  return defineEventConsumer(deliveryManifest, {
    'orders.order.accepted': follow,
    'orders.order.lines_added': follow,
    'orders.order.line_cancelled': follow,
    'orders.order.cancelled': follow,
    'orders.order.marked_paid': follow,
    'billing.bill.issued': followBill,
    'billing.bill.changed': followBill,
  });
}

/** Pass it to the server beside the dock. */
export const deliveryConsumer = createDeliveryConsumer();
