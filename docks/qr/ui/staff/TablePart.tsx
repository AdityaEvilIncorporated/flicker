import { useServer, type PartProps } from '@flicker/dock-sdk/ui';
import { ORDERS_HREF, QR_PATH, rupees, type OrderPage } from './model';

/** On a table's card: its orders that wait for a yes. */
export default function TablePart({ context }: PartProps) {
  const sittingId = context['sittingId'];
  const { data } = useServer<OrderPage>(
    `${QR_PATH}/orders?status=waiting&sittingId=${sittingId ?? ''}&limit=10`,
    { live: true },
  );
  if (sittingId === undefined || !data || data.orders.length === 0) return null;
  return (
    <ul aria-label="QR orders waiting" className="flex flex-col gap-2">
      {data.orders.map((order) => (
        <li key={order.orderId}>
          <a
            href={`${ORDERS_HREF}/${order.orderId}`}
            className="flex min-h-touch items-center justify-between gap-3 rounded-md border border-secondary bg-secondary-container px-3 text-on-secondary-container"
          >
            <span className="text-label-lg">QR order waiting</span>
            <span>{rupees(order.totalPaise)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
