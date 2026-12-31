import { useServer, useSignedIn, type PartProps } from '@flicker/dock-sdk/ui';
import { cx } from '@flicker/ui';
import { waitingChange } from '../changes';
import { ORDERS_HREF, PLACES_HREF, QR_PATH, rupees, type Order, type OrderPage } from './model';

function wordsFor(order: Order): string {
  if (waitingChange(order)) return 'Change waits for their OK';
  if (order.disputes.length > 0) return 'They did not order something';
  if (order.status === 'waiting') return 'QR order waiting';
  return over(order) ? 'QR order: not paid' : 'QR order: add dishes';
}

const over = (order: Order) =>
  order.markedPaid || ['served', 'collected', 'cancelled'].includes(order.stage);

/** Its payment is marked here, because Orders does not have it. */
const unpaid = (order: Order) =>
  order.status === 'accepted' &&
  order.storage === 'kept' &&
  order.stage !== 'cancelled' &&
  !order.markedPaid &&
  order.totalPaise > 0;

/**
 * On a table's card: its orders that wait for a yes, the way to add to one that was
 * accepted, and those still to be paid.
 */
export default function TablePart({ context }: PartProps) {
  const { can, orderingOff } = useSignedIn();
  const sittingId = context['sittingId'];
  const { data } = useServer<OrderPage>(`${QR_PATH}/orders?sittingId=${sittingId ?? ''}&limit=20`, {
    live: true,
  });
  if (sittingId === undefined || !data) return null;
  const urgent = data.orders.filter(
    (o) =>
      o.status === 'waiting' ||
      (o.status === 'accepted' && (o.disputes.length > 0 || waitingChange(o) !== undefined)),
  );
  // One way in is enough, and the newest order is the one still open.
  const open = data.orders.find((o) => o.status === 'accepted' && !over(o));
  const shown = data.orders.filter((o) => urgent.includes(o) || o === open || unpaid(o));
  const practice = context['practice'] !== undefined && can('docks.manage') && !orderingOff && (
    <a
      href={`${PLACES_HREF}/practice/${context['tableId'] ?? ''}`}
      className="flex min-h-touch items-center justify-center rounded border border-outline bg-surface-bright px-3 text-label-lg"
    >
      Show the practice code
    </a>
  );
  if (shown.length === 0) return practice || null;
  return (
    <>
      <ul aria-label="QR orders waiting" className="flex flex-col gap-2">
        {shown.map((order) => (
          <li key={order.orderId}>
            <a
              href={`${ORDERS_HREF}/${order.orderId}`}
              className={cx(
                'flex min-h-touch items-center justify-between gap-3 rounded-md border px-3',
                urgent.includes(order)
                  ? 'border-secondary bg-secondary-container text-on-secondary-container'
                  : 'border-outline-variant bg-surface-bright',
              )}
            >
              <span className="text-label-lg">{wordsFor(order)}</span>
              {(order.status === 'waiting' || unpaid(order)) && (
                <span>{rupees(order.totalPaise)}</span>
              )}
            </a>
          </li>
        ))}
      </ul>
      {practice}
    </>
  );
}
