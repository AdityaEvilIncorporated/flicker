import type { OrderLine } from '../common';
import { ordersCalls, type OrderStage, type OrderView } from '../orders';
import { makeFake, no, yes } from './fake';

const CLOSED: readonly OrderStage[] = ['served', 'collected', 'cancelled'];

/** A pretend Orders. Accepted lines need a manager's approval to cancel; any approval id will do. */
export function fakeOrders() {
  const orders = new Map<string, OrderView>();
  const closedSittings = new Set<string>();

  const viewed = (lines: OrderLine[]) => lines.map((line) => ({ ...line, cancelled: null }));
  const addUp = (order: OrderView) => {
    order.totalPaise = order.lines.reduce(
      (sum, l) => sum + (l.cancelled === null ? l.linePaise : 0),
      0,
    );
  };
  const tableClosed = (place: OrderView['place']) =>
    place !== null && closedSittings.has(place.sittingId);

  const fake = makeFake(ordersCalls, {
    takeOrder: ({ orderId, channel, place, note, lines }) => {
      if (orders.has(orderId)) return no('id_used');
      if (tableClosed(place)) return no('table_closed');
      const order: OrderView = {
        orderId,
        channel,
        place,
        stage: 'accepted',
        token: place === null ? `A-${orders.size + 1}` : null,
        markedPaid: false,
        note,
        placedAt: new Date().toISOString(),
        lines: viewed(lines),
        totalPaise: 0,
      };
      addUp(order);
      orders.set(orderId, order);
      return yes({ orderId, stage: order.stage, token: order.token });
    },

    addLines: ({ orderId, lines }) => {
      const order = orders.get(orderId);
      if (!order) return no('not_found');
      if (CLOSED.includes(order.stage)) return no('order_closed');
      if (tableClosed(order.place)) return no('table_closed');
      if (lines.some((l) => order.lines.some((old) => old.lineId === l.lineId))) {
        return no('id_used');
      }
      order.lines.push(...viewed(lines));
      addUp(order);
      return yes({ orderId, lineIds: lines.map((l) => l.lineId) });
    },

    cancelLine: ({ orderId, lineId, reason, approvalId }) => {
      const order = orders.get(orderId);
      const line = order?.lines.find((l) => l.lineId === lineId);
      if (!order || !line) return no('not_found');
      if (CLOSED.includes(order.stage)) return no('order_closed');
      if (line.cancelled === null) {
        if (approvalId === null) return no('needs_approval');
        line.cancelled = { at: new Date().toISOString(), reason };
        addUp(order);
        if (order.lines.every((l) => l.cancelled !== null)) order.stage = 'cancelled';
      }
      return yes({ orderId, lineId });
    },

    listOpenOrders: ({ sittingIds }) =>
      yes({
        orders: structuredClone(
          [...orders.values()].filter(
            (o) =>
              o.place !== null &&
              sittingIds.includes(o.place.sittingId) &&
              !CLOSED.includes(o.stage),
          ),
        ),
      }),

    readOrder: ({ orderId }) => {
      const order = orders.get(orderId);
      return order ? yes(structuredClone(order)) : no('not_found');
    },
  });

  return {
    ...fake,
    setStage(orderId: string, stage: OrderStage) {
      const order = orders.get(orderId);
      if (!order) throw new Error('No such order');
      order.stage = stage;
    },
    /** As when a waiter frees the table: nothing can be added for that party. */
    closeSitting(sittingId: string) {
      closedSittings.add(sittingId);
    },
  };
}
