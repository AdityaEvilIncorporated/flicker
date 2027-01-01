import { isOpenOrder, MAX_LINES, type OrderLine, type OrderStage } from '../common';
import { ordersCalls, type OrderView } from '../orders';
import type { CallAnswer } from '../call';
import type { ChangeEntry, HourCount, SoldItem } from '../sums';
import { makeFake, no, pageOfChanges, yes } from './fake';

type Days = Extract<CallAnswer<(typeof ordersCalls)['sumOrderDays']>, { ok: true }>['value'];

const CLOSED: readonly OrderStage[] = ['served', 'collected', 'cancelled'];

/** A pretend Orders. Accepted lines need a manager's approval to cancel; any approval id will do. */
export function fakeOrders() {
  const orders = new Map<string, OrderView>();
  const closedSittings = new Set<string>();
  const marked = new Map<string, number>();
  /** What it adds up for reports, whatever was asked. */
  const report = {
    days: [] as Days['rows'],
    items: [] as SoldItem[],
    hours: [] as HourCount[],
    cancelled: [] as ChangeEntry[],
  };
  const marks = new Map<string, { orderId: string; paise: number }>();
  const paidOf = (orderId: string) =>
    [...marks.values()].reduce((sum, m) => sum + (m.orderId === orderId ? m.paise : 0), 0);

  const viewed = (lines: OrderLine[], addedWith: string) =>
    lines.map((line) => ({ ...line, cancelled: null, added: { with: addedWith, offline: false } }));
  const knownLine = (lines: OrderLine[]) =>
    lines.some((l) => [...orders.values()].some((o) => o.lines.some((x) => x.lineId === l.lineId)));
  const addUp = (order: OrderView) => {
    order.totalPaise = order.lines.reduce(
      (sum, l) => sum + (l.cancelled === null ? l.linePaise : 0),
      0,
    );
  };
  const tableClosed = (place: OrderView['place']) =>
    place !== null && closedSittings.has(place.sittingId);

  const fake = makeFake(ordersCalls, {
    takeOrder: ({ orderId, channel, place, note, lines, begunAt, practice }) => {
      if (orders.has(orderId) || knownLine(lines)) return no('id_used');
      if (tableClosed(place)) return no('table_closed');
      const now = new Date().toISOString();
      const order: OrderView = {
        orderId,
        channel,
        place,
        stage: 'accepted',
        token: place === null ? `A-${orders.size + 1}` : null,
        markedPaid: false,
        note,
        placedAt: now,
        begunAt: begunAt !== undefined && Date.parse(begunAt) < Date.parse(now) ? begunAt : now,
        ...(practice ? { practice } : {}),
        lines: viewed(lines, orderId),
        totalPaise: 0,
      };
      addUp(order);
      orders.set(orderId, order);
      return yes({ orderId, stage: order.stage, token: order.token });
    },

    addLines: ({ changeId, orderId, lines }) => {
      const order = orders.get(orderId);
      if (!order) return no('not_found');
      if (CLOSED.includes(order.stage)) return no('order_closed');
      if (tableClosed(order.place)) return no('table_closed');
      if (knownLine(lines)) return no('id_used');
      if (order.lines.length + lines.length > MAX_LINES) return no('order_full');
      order.lines.push(...viewed(lines, changeId));
      addUp(order);
      return yes({ orderId, lineIds: lines.map((l) => l.lineId) });
    },

    cancelLine: ({ orderId, lineId, reason, approvalId }) => {
      const order = orders.get(orderId);
      const line = order?.lines.find((l) => l.lineId === lineId);
      if (!order || !line) return no('not_found');
      if (line.cancelled === null) {
        if (CLOSED.includes(order.stage)) return no('order_closed');
        if (approvalId === null) return no('needs_approval');
        line.cancelled = { at: new Date().toISOString(), reason };
        addUp(order);
        if (order.lines.every((l) => l.cancelled !== null)) order.stage = 'cancelled';
      }
      return yes({ orderId, lineId });
    },

    markPaid: ({ changeId, orderId, amountPaise }) => {
      const order = orders.get(orderId);
      if (!order) return no('not_found');
      const left = order.markedPaid ? 0 : order.totalPaise - paidOf(orderId);
      if (left > 0) marks.set(changeId, { orderId, paise: Math.min(left, amountPaise) });
      if (paidOf(orderId) >= order.totalPaise) order.markedPaid = true;
      return yes({ orderId, markedPaid: order.markedPaid });
    },

    undoPaid: ({ orderId, markIds }) => {
      const order = orders.get(orderId);
      if (!order) return no('not_found');
      const undone = markIds.filter((id) => marks.get(id)?.orderId === orderId);
      for (const id of undone) marks.delete(id);
      if (undone.length > 0) order.markedPaid = paidOf(orderId) >= order.totalPaise;
      return yes({ orderId, markedPaid: order.markedPaid });
    },

    listOpenOrders: ({ sittingIds }) =>
      yes({
        orders: structuredClone(
          [...orders.values()].filter(
            (o) => o.place !== null && sittingIds.includes(o.place.sittingId) && isOpenOrder(o),
          ),
        ),
      }),

    listSittingOrders: ({ sittingId }) =>
      yes({
        orders: structuredClone(
          [...orders.values()].filter((o) => o.place?.sittingId === sittingId),
        ),
      }),

    readOrder: ({ orderId }) => {
      const order = orders.get(orderId);
      return order ? yes(structuredClone(order)) : no('not_found');
    },

    isTakingOrders: () => yes({ taking: true }),
    sumOrderDays: () => yes({ rows: report.days }),
    sumOrderItems: () => yes({ items: report.items }),
    sumOrderHours: () => yes({ hours: report.hours }),
    listCancelledItems: ({ after, limit }) => yes(pageOfChanges(report.cancelled, after, limit)),
  });

  return {
    ...fake,
    report,
    markPractice(orderId: string) {
      const order = orders.get(orderId);
      if (!order) throw new Error('No such order');
      order.practice = true;
    },
    /** As when a device that had no internet took it, and at which outlet. */
    madeOffline(orderId: string) {
      const order = orders.get(orderId);
      if (!order) throw new Error('No such order');
      for (const line of order.lines) if (line.added) line.added.offline = true;
    },
    setOutlet(orderId: string, outletId: string) {
      const order = orders.get(orderId);
      if (!order) throw new Error('No such order');
      order.outletId = outletId;
    },
    /** `handedOverAt`: when somebody said that it was served or collected. */
    setStage(orderId: string, stage: OrderStage, handedOverAt?: Date) {
      const order = orders.get(orderId);
      if (!order) throw new Error('No such order');
      order.stage = stage;
      delete order.handedOverAt;
      if (handedOverAt !== undefined) order.handedOverAt = handedOverAt.toISOString();
    },
    /** As when staff tap "Paid at the counter". */
    markPaid(orderId: string) {
      const order = orders.get(orderId);
      if (!order) throw new Error('No such order');
      order.markedPaid = true;
    },
    /** As when one party joins another: its open orders go with it. */
    mergeSittings(from: string, into: string) {
      for (const order of orders.values()) {
        if (order.place?.sittingId === from && isOpenOrder(order)) order.place.sittingId = into;
      }
    },
    /** As when a waiter frees the table: nothing can be added for that party. */
    closeSitting(sittingId: string) {
      closedSittings.add(sittingId);
    },
  };
}
