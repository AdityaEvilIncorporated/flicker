import type { PartProps } from '@flicker/dock-sdk/ui';
import { Button } from '@flicker/ui';
import { CARD, ROW, StageChip } from './common';
import { itemsText, orderHref, PAD_HREF, pieces, rupees } from './model';
import { useOpenOrders } from './orders';
import { Settle } from './Settle';
import { ToBill } from './ToBill';
import type { ShownOrder } from './unsent';

/** On the table card of whoever shows one: this table's open orders, and a new one. */
export default function TableOrders({ context, canChange }: PartProps) {
  const tableId = context['tableId'] ?? '';
  const sittingId = context['sittingId'];
  const all = useOpenOrders();
  // Moved or joined on this device, their orders still name the table and the party of before. And
  // the party before them at this table may have orders that are open.
  const parties = context['sittingIds']?.split(' ') ?? (sittingId ? [sittingId] : []);
  const isTheirs = ({ place }: ShownOrder) =>
    place !== null &&
    (parties.length > 0 ? parties.includes(place.sittingId) : place.placeId === tableId);
  const orders = all.orders?.filter(isTheirs) ?? [];
  return (
    <section aria-label="Orders" className="flex flex-col gap-2">
      {all.error && all.onlyHere && <p role="alert">Could not load the orders.</p>}
      {orders.length > 0 && (
        <ul className={CARD}>
          {orders.map((o) => (
            <li key={o.orderId}>
              <a href={orderHref(o.orderId)} className={ROW}>
                <span className="grow">
                  {itemsText(pieces(o.lines.filter((l) => !l.cancelled)))}, {rupees(o.totalPaise)}
                </span>
                <StageChip order={o} />
              </a>
            </li>
          ))}
        </ul>
      )}
      <ToBill orders={orders} look="table" />
      <Settle orders={orders} reload={all.reload} />
      {canChange && (
        <Button
          shortcut="n"
          onClick={() =>
            (window.location.hash = `${PAD_HREF}/table/${tableId}${sittingId ? `~${sittingId}` : ''}`)
          }
        >
          Take order
        </Button>
      )}
    </section>
  );
}
