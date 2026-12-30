import { kitchenCalls, type ItemState, type KitchenItem } from '../kitchen';
import { makeFake, no, yes } from './fake';

/** A pretend Kitchen. */
export function fakeKitchen() {
  const items = new Map<string, KitchenItem & { course: number | null }>();
  const tickets = new Set<string>();
  const labels = new Map<string, string>();
  const ofCourse = (orderId: string, course: number) =>
    [...items.values()].filter((i) => i.orderId === orderId && i.course === course);

  const elsewhere = (orderId: string, lineId: string) =>
    (items.get(lineId)?.orderId ?? orderId) !== orderId;

  const fake = makeFake(kitchenCalls, {
    takeTicket: ({ ticketId, orderId, label, lines }) => {
      if (tickets.has(ticketId) || lines.some((l) => elsewhere(orderId, l.lineId))) {
        return no('id_used');
      }
      tickets.add(ticketId);
      labels.set(orderId, label);
      for (const { lineId, hold, course } of lines) {
        if (!items.has(lineId)) {
          items.set(lineId, { orderId, lineId, state: 'new', held: hold, course });
        }
      }
      return yes({ ticketId });
    },

    cancelLines: ({ orderId, lineIds }) => {
      if (lineIds.some((lineId) => elsewhere(orderId, lineId))) return no('id_used');
      for (const lineId of lineIds) {
        const course = items.get(lineId)?.course ?? null;
        items.set(lineId, { orderId, lineId, state: 'cancelled', held: false, course });
      }
      return yes({ lineIds });
    },

    renameOrders: ({ orderIds, label }) => {
      for (const orderId of orderIds) if (labels.has(orderId)) labels.set(orderId, label);
      return yes({ orderIds });
    },

    holdCourse: ({ orderId, course }) => {
      const found = ofCourse(orderId, course).filter((i) => i.state !== 'cancelled');
      if (found.length === 0) return no('not_found');
      const started = found.filter((i) => i.state !== 'new');
      if (started.length > 0) {
        return no('already_started', { lineIds: started.map((i) => i.lineId) });
      }
      for (const item of found) item.held = true;
      return yes({ lineIds: found.map((i) => i.lineId) });
    },

    releaseCourse: ({ orderId, course }) => {
      const found = ofCourse(orderId, course);
      if (found.length === 0) return no('not_found');
      for (const item of found) item.held = false;
      return yes({ lineIds: found.map((i) => i.lineId) });
    },

    readItemStates: ({ orderIds }) =>
      yes({
        items: [...items.values()]
          .filter((i) => orderIds.includes(i.orderId))
          .map(({ orderId, lineId, state, held }) => ({ orderId, lineId, state, held })),
      }),
  });

  return {
    ...fake,
    /** What the cook calls this order. */
    labelOf: (orderId: string) => labels.get(orderId),
    /** As when a cook taps an item. */
    setState(lineId: string, state: ItemState) {
      const item = items.get(lineId);
      if (!item) throw new Error('The kitchen does not have this line');
      item.state = state;
    },
  };
}
