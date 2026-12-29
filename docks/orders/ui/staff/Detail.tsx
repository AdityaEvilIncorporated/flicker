import { Button, Dialog, useToast } from '@flicker/ui';
import { X } from 'lucide-react';
import { useState } from 'react';
import { StatusLink } from '../preorders/links';
import { myToken } from './cart';
import {
  CARD,
  FOOT,
  Header,
  problemText,
  Refresh,
  send,
  StageChip,
  useDocks,
  useFresh,
  useMe,
  useSave,
  Waiting,
} from './common';
import {
  amountText,
  clockText,
  FINISHED,
  lineName,
  OPEN_HREF,
  orderHref,
  orderTitle,
  PAD_HREF,
  rupees,
  type Order,
  type Stage,
} from './model';

export function Detail({ orderId, canChange }: { orderId: string; canChange: boolean }) {
  const { data, error, reload } = useFresh<{ order: Order; guestName: string | null }>(
    `/api/docks/orders/orders/${orderId}`,
  );
  const { can } = useMe();
  const { change, run, busy } = useSave();
  const toast = useToast();
  const docks = useDocks();
  // The sum as it was when asked: it must not change under the finger.
  const [asking, setAsking] = useState<{ totalPaise: number; due: number }>();
  if (!data) return <Waiting error={error} reload={reload} what="the order" />;
  const { order } = data;
  const { stage, place } = order;
  const open = !FINISHED.has(stage) && order.closedAt === null;
  const takes = canChange && can('orders.take');
  const due = order.totalPaise - order.markedPaidPaise;
  const customer = order.customerId;
  // Pay first: it is not handed over unpaid.
  const unpaidFirst = order.payFirst && !order.markedPaid;

  const update = async (path: string, body: unknown) => {
    await change(`/orders/${orderId}${path}`, body);
    reload();
  };
  const toStage = (next: Stage) => void update('/stage', { stage: next });

  const sendHeld = () =>
    run(async () => {
      try {
        const token = place ? null : await myToken();
        await send(`/orders/${orderId}/place`, { body: { token } });
        toast('Order sent');
      } catch (failure) {
        toast(problemText(failure), { failed: true });
      }
      reload();
    });

  return (
    <>
      <Header
        back={OPEN_HREF}
        title={orderTitle(order)}
        action={
          <span className="flex items-center gap-1">
            <Refresh onClick={() => reload()} />
            <StageChip stage={stage} />
          </span>
        }
      />
      <div className="flex flex-wrap justify-between gap-2 text-on-surface-variant">
        <span>
          {clockText(order.placedAt)}
          {order.token && place === null ? ` · token ${order.token}` : ''}
          {order.pickupAt ? ` · pickup ${clockText(order.pickupAt)}` : ''}
          {order.remindAt && stage === 'draft' ? ` · remind ${clockText(order.remindAt)}` : ''}
        </span>
        <span>{order.markedPaid ? 'Marked as paid' : 'Not paid'}</span>
      </div>
      {customer && can('customers.use') && <Caller id={customer} />}
      {data.guestName && <p>Name given with the order: {data.guestName}</p>}
      <ul aria-label="Lines" className={CARD}>
        {order.lines.map((l) => (
          <li key={l.lineId} className="flex min-h-14 items-center gap-3 px-3 py-2">
            <span
              className={`min-w-0 grow ${l.cancelled ? 'text-on-surface-variant line-through' : ''}`}
            >
              <span className="block text-body-lg">
                {amountText(l.amount)} {lineName(l)}
              </span>
              {l.choices.length > 0 && (
                <span className="block text-on-surface-variant">
                  {l.choices.map((c) => c.name).join(', ')}
                </span>
              )}
              {l.note && <span className="block text-primary">Note: {l.note}</span>}
              {l.cancelled && <span className="block">Cancelled: {l.cancelled.reason}</span>}
            </span>
            <span>{l.cancelled ? '' : rupees(l.linePaise)}</span>
            {takes && open && !l.cancelled && (
              <a
                href={`${orderHref(orderId)}/cancel/${l.lineId}`}
                aria-label={`Cancel ${l.name}`}
                className="grid size-touch shrink-0 place-items-center text-error"
              >
                <X aria-hidden className="size-5" />
              </a>
            )}
          </li>
        ))}
      </ul>
      <p className="flex justify-between text-title">
        <span>
          Total <span className="text-body text-on-surface-variant">before any added tax</span>
        </span>
        <span>{rupees(order.totalPaise)}</span>
      </p>
      {order.markedPaidPaise > 0 && due !== 0 && (
        <p>
          {due > 0
            ? `${rupees(order.markedPaidPaise)} paid, ${rupees(due)} still due.`
            : `${rupees(-due)} more was paid than is now on the order.`}
        </p>
      )}
      {takes && !place && stage !== 'cancelled' && <StatusLink orderId={orderId} />}
      {canChange && (
        <div className="flex flex-col gap-2">
          {takes && stage === 'draft' && (
            <Button busy={busy} onClick={() => void sendHeld()}>
              Send now
            </Button>
          )}
          {!order.markedPaid &&
            stage !== 'draft' &&
            stage !== 'cancelled' &&
            can('payments.collect') && (
              <Button busy={busy} onClick={() => setAsking({ totalPaise: order.totalPaise, due })}>
                Mark {rupees(due)} as paid
              </Button>
            )}
          {takes && (stage === 'accepted' || stage === 'preparing') && (
            <Button look="secondary" busy={busy} onClick={() => toStage('ready')}>
              Mark ready
            </Button>
          )}
          {takes && (stage === 'accepted' || stage === 'preparing' || stage === 'ready') && (
            <Button
              look="secondary"
              busy={busy}
              disabled={unpaidFirst}
              onClick={() => toStage(place ? 'served' : 'collected')}
            >
              {place ? 'Mark served' : 'Hand over'}
            </Button>
          )}
          {takes && stage === 'ready' && (
            <Button look="quiet" busy={busy} onClick={() => toStage('preparing')}>
              Back to preparing
            </Button>
          )}
          {unpaidFirst && stage !== 'cancelled' && (
            <p className="text-on-surface-variant">Pay first: hand over after it is paid.</p>
          )}
          <div className={FOOT}>
            {takes && open && (
              <Button
                block
                look="secondary"
                onClick={() => (window.location.hash = `${PAD_HREF}/add/${orderId}`)}
              >
                Add items
              </Button>
            )}
            {takes && open && (
              <Button
                block
                look="secondary"
                onClick={() => (window.location.hash = `${orderHref(orderId)}/cancel/all`)}
              >
                Cancel order
              </Button>
            )}
          </div>
        </div>
      )}
      {!canChange && docks.isOn && <p>Orders is off. This order can only be read.</p>}
      <Dialog
        open={asking !== undefined}
        onClose={() => setAsking(undefined)}
        title={`Take ${rupees(asking?.due ?? 0)}?`}
        actions={
          <>
            <Button look="secondary" onClick={() => setAsking(undefined)}>
              Not yet
            </Button>
            <Button
              busy={busy}
              onClick={() => {
                setAsking(undefined);
                if (asking) void update('/paid', { totalPaise: asking.totalPaise });
              }}
            >
              Mark as paid
            </Button>
          </>
        }
      >
        <p>Do this once you have the money. It cannot be undone.</p>
      </Dialog>
    </>
  );
}

function Caller({ id }: { id: string }) {
  const { data } = useFresh<{ name: string | null }>(`/api/customers/${id}`);
  return data?.name ? <p className="text-body-lg">{data.name}</p> : null;
}
