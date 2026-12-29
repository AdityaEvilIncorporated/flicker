import type { PartProps } from '@flicker/dock-sdk/ui';
import { Button } from '@flicker/ui';
import { CARD, ROW, StageChip, useFresh } from './common';
import { itemsText, orderHref, PAD_HREF, pieces, rupees, type Order } from './model';

/** On the table card of whoever shows one: this table's open orders, and a new one. */
export default function TableOrders({ context }: PartProps) {
  const tableId = context['tableId'] ?? '';
  const sittingId = context['sittingId'];
  const { data, error } = useFresh<{ orders: Order[] }>(
    '/api/docks/orders/orders?open=true&limit=200',
  );
  const orders = data?.orders.filter((o) => o.place?.placeId === tableId) ?? [];
  return (
    <section aria-label="Orders" className="flex flex-col gap-2">
      {error && !data && <p role="alert">Could not load the orders.</p>}
      {orders.length > 0 && (
        <ul className={CARD}>
          {orders.map((o) => (
            <li key={o.orderId}>
              <a href={orderHref(o.orderId)} className={ROW}>
                <span className="grow">
                  {itemsText(pieces(o.lines.filter((l) => !l.cancelled)))} · {rupees(o.totalPaise)}
                </span>
                <StageChip stage={o.stage} />
              </a>
            </li>
          ))}
        </ul>
      )}
      <Button
        onClick={() =>
          (window.location.hash = `${PAD_HREF}/table/${tableId}${sittingId ? `~${sittingId}` : ''}`)
        }
      >
        Take order
      </Button>
    </section>
  );
}
