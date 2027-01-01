import { Button, usePageHead, useWayBack } from '@flicker/ui';
import { CircleCheckBig } from 'lucide-react';
import { useState } from 'react';
import { CARD, Notes, StageChip, usePaidOnBill, useSteps, Waiting } from './common';
import { StatusLink } from '../preorders/links';
import { orderHref, PAD_HREF, rupees } from './model';
import { useOrder } from './orders';
import { ToBill } from './ToBill';

/** What happened to the order just sent: the token to call out, and the money. */
export function Sent({ orderId, can }: { orderId: string; can: (p: string) => boolean }) {
  const { order, error, reload } = useOrder(orderId);
  const { pay, busy } = useSteps(reload);
  const onBill = usePaidOnBill() && order?.practice !== true;
  usePageHead({ title: order?.place?.name });
  // Of an order taken at a table: the page of that table.
  const back = useWayBack();
  const table = order?.place && typeof back.to === 'string' && back.to.startsWith('#/d/');
  // The sum first shown here. A later one is only taken once the person has seen it.
  const [seen, setSeen] = useState<number>();
  if (!order) return <Waiting error={error} reload={reload} what="the order" />;
  if (seen === undefined) setSeen(order.totalPaise);
  // From the owner's setup list, and not at a practice table.
  const fromSetup = order.practice && !order.place;
  const amount = seen ?? order.totalPaise;
  const due = amount - order.markedPaidPaise;
  return (
    <div className="flex flex-col gap-3">
      <div className={`${CARD} divide-y-0 p-6 text-center`}>
        <CircleCheckBig aria-hidden className="mx-auto size-10 text-primary" />
        <h2 className="mt-2 text-heading">
          {order.practice ? 'Practice order sent' : 'Order taken'}
        </h2>
        {order.practice && (
          <p className="mt-2 text-on-surface-variant">Not a real order. It is never counted.</p>
        )}
        {order.token ? (
          <p className="mt-2 text-on-surface-variant">
            Token{' '}
            <span className="block figure text-[5rem]/[5.25rem] text-on-surface">
              {order.token}
            </span>
          </p>
        ) : (
          order.place && <p className="figure mt-2 text-[5rem]/[5.25rem]">{order.place.name}</p>
        )}
        <p className="mt-2 text-heading">{rupees(order.totalPaise)}</p>
        <p className="mt-2 flex justify-center">
          {order.markedPaid ? (
            <span className="text-label-lg">Marked as paid</span>
          ) : (
            <StageChip order={order} />
          )}
        </p>
      </div>
      {order.where === 'device' && (
        <div className="rounded bg-secondary-container p-3 text-on-secondary-container">
          <p className="text-label-lg">Not sent yet</p>
          <p>
            It is saved on this device and sent by itself later. The kitchen has not heard of it, so
            tell them now.
          </p>
          <a href="#/records/send" className="flex min-h-touch items-center underline">
            Pass it to another device by QR
          </a>
        </div>
      )}
      <Notes order={order} />
      {onBill && !order.place && <ToBill orders={[order]} look="order" />}
      {!onBill && !order.markedPaid && amount !== order.totalPaise && (
        <Button look="urgent" onClick={() => setSeen(order.totalPaise)}>
          The total is now {rupees(order.totalPaise)}. Show it
        </Button>
      )}
      {!onBill &&
        !order.markedPaid &&
        amount === order.totalPaise &&
        !order.place &&
        (order.where === undefined || order.where === 'device') &&
        can('payments.collect') && (
          <Button shortcut="p" busy={busy} onClick={() => void pay(order, amount, due)}>
            Mark {rupees(due)} as paid
          </Button>
        )}
      {order.place && table && (
        <Button shortcut="Escape" onClick={back.go}>
          Back to {order.place.name}
        </Button>
      )}
      <Button
        shortcut="n"
        look={!table && (order.markedPaid || order.place) ? 'primary' : 'secondary'}
        onClick={() => (window.location.hash = fromSetup ? '#/setup' : PAD_HREF)}
      >
        {fromSetup ? 'Done' : 'New order'}
      </Button>
      {!order.place && !order.practice && order.where === undefined && (
        <StatusLink orderId={orderId} />
      )}
      <a href={orderHref(orderId)} className="min-h-touch py-3 text-center text-primary">
        See the order
      </a>
    </div>
  );
}
