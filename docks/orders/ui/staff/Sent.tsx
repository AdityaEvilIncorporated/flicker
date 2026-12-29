import { Button } from '@flicker/ui';
import { CircleCheckBig } from 'lucide-react';
import { useState } from 'react';
import { CARD, StageChip, useFresh, useSave, Waiting } from './common';
import { StatusLink } from '../preorders/links';
import { orderHref, PAD_HREF, rupees, type Order } from './model';

/** What happened to the order just sent: the token to call out, and the money. */
export function Sent({ orderId, can }: { orderId: string; can: (p: string) => boolean }) {
  const { data, error, reload } = useFresh<{ order: Order }>(`/api/docks/orders/orders/${orderId}`);
  const { change, busy } = useSave();
  // The sum first shown here. A later one is only taken once the person has seen it.
  const [seen, setSeen] = useState<number>();
  if (!data) return <Waiting error={error} reload={reload} what="the order" />;
  const { order } = data;
  if (seen === undefined) setSeen(order.totalPaise);
  const amount = seen ?? order.totalPaise;
  const due = amount - order.markedPaidPaise;
  return (
    <div className="flex flex-col gap-3">
      <div className={`${CARD} divide-y-0 p-6 text-center`}>
        <CircleCheckBig aria-hidden className="mx-auto size-10 text-primary" />
        <h2 className="mt-2 text-heading">Order taken</h2>
        {order.token ? (
          <p className="mt-2 text-on-surface-variant">
            Token <span className="block text-display text-on-surface">{order.token}</span>
          </p>
        ) : (
          order.place && <p className="mt-2 text-title">{order.place.name}</p>
        )}
        <p className="mt-2 text-title">{rupees(order.totalPaise)}</p>
        <p className="mt-2 flex justify-center">
          {order.markedPaid ? (
            <span className="text-label-lg">Marked as paid</span>
          ) : (
            <StageChip stage={order.stage} />
          )}
        </p>
      </div>
      {!order.markedPaid && amount !== order.totalPaise && (
        <Button look="urgent" onClick={() => setSeen(order.totalPaise)}>
          The total is now {rupees(order.totalPaise)}. Show it
        </Button>
      )}
      {!order.markedPaid &&
        amount === order.totalPaise &&
        !order.place &&
        can('payments.collect') && (
          <Button
            busy={busy}
            onClick={() =>
              void change(`/orders/${orderId}/paid`, { totalPaise: amount }, () => reload()).then(
                (done) => done && reload(),
              )
            }
          >
            Mark {rupees(due)} as paid
          </Button>
        )}
      <Button
        look={order.markedPaid || order.place ? 'primary' : 'secondary'}
        onClick={() => (window.location.hash = PAD_HREF)}
      >
        New order
      </Button>
      {!order.place && <StatusLink orderId={orderId} />}
      <a href={orderHref(orderId)} className="min-h-touch py-3 text-center text-primary">
        See the order
      </a>
    </div>
  );
}
