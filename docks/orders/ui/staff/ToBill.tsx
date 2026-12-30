import { DockSlot } from '@flicker/dock-sdk/ui';
import type { PartyToBill } from '@flicker/schemas';
import { Waiting } from './common';
import { orderTitle } from './model';
import { useOpenOrders } from './orders';
import { isStopped, type ShownOrder } from './unsent';

type Line = PartyToBill['orders'][number]['lines'][number];

/** Orders of one party together. Held, cancelled and practice orders get no bill. */
export function partiesOf(orders: readonly ShownOrder[]): PartyToBill[] {
  const parties = new Map<string, ShownOrder[]>();
  for (const order of orders) {
    const { stage, practice, place, orderId } = order;
    if (practice || stage === 'draft' || stage === 'cancelled' || isStopped(order)) continue;
    const key = place?.sittingId ?? orderId;
    parties.set(key, [...(parties.get(key) ?? []), order]);
  }
  return [...parties.values()].flatMap((all) => {
    const [first] = all;
    if (!first) return [];
    // Oldest first, as the guests ordered.
    const inTurn = [...all].reverse();
    return {
      label: orderTitle(first),
      orders: inTurn.map(({ orderId, unsent, lines }) => ({
        orderId,
        unsent,
        lines: lines
          .filter((l) => l.cancelled === null)
          .map((l) => {
            // The server and the device both have the price and the tax with each line.
            const { lineId, name, variantName, choices, amount, unitPaise, linePaise, taxClass } =
              l as typeof l & Line;
            return { lineId, name, variantName, choices, amount, unitPaise, linePaise, taxClass };
          }),
      })),
    };
  });
}

/** Where Billing, if it is on, offers to bill these orders. */
export function ToBill({
  orders,
  look,
}: {
  orders: readonly ShownOrder[];
  look: 'list' | 'order' | 'table';
}) {
  const parties = partiesOf(orders);
  if (parties.length === 0 && look !== 'list') return null;
  return <DockSlot name="orders.to-bill" context={{ look, parties: JSON.stringify(parties) }} />;
}

/** On the screen of whoever makes bills: every open order. */
export default function OpenToBill() {
  const { orders, error, reload } = useOpenOrders();
  if (!orders) return <Waiting error={error} reload={reload} what="the orders" />;
  return <ToBill orders={orders} look="list" />;
}
