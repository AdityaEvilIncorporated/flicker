import { Button, Dialog, useToast } from '@flicker/ui';
import { X } from 'lucide-react';
import {
  deviceProblem,
  DockSlot,
  ServerError,
  useDevice,
  useOnline,
  useSignedIn,
} from '@flicker/dock-sdk/ui';
import { useState } from 'react';
import { StatusLink } from '../preorders/links';
import {
  CARD,
  ForGuests,
  Header,
  Notes,
  OfflineNote,
  problemText,
  Reason,
  Refresh,
  send,
  StageChip,
  useFresh,
  useRemember,
  useSave,
  useSteps,
  Waiting,
  PaidOnBill,
  usePaidOnBill,
} from './common';
import {
  amountText,
  clockText,
  FINISHED,
  isSettled,
  lineName,
  OPEN_HREF,
  orderHref,
  orderTitle,
  PAD_HREF,
  paidText,
  rupees,
  SETTLED,
  type Stage,
} from './model';
import { useOrder } from './orders';
import { useToken } from './token';
import { isStopped } from './unsent';
import { ToBill } from './ToBill';

export function Detail({
  orderId,
  canChange,
  canFinish,
}: {
  orderId: string;
  canChange: boolean;
  canFinish: boolean;
}) {
  const { order, guestName, since, error, reload } = useOrder(orderId);
  const { can } = useSignedIn();
  const { run, busy: sending } = useSave();
  const { pay, toStage: step, busy: stepping } = useSteps(reload);
  const busy = sending || stepping;
  const takeToken = useToken();
  const onBill = usePaidOnBill();
  const remember = useRemember();
  const online = useOnline();
  const device = useDevice();
  const toast = useToast();
  // The sum as it was when asked: it must not change under the finger.
  const [asking, setAsking] = useState<{ totalPaise: number; due: number }>();
  if (!order) return <Waiting error={error} reload={reload} what="the order" />;
  const { stage, place } = order;
  // The server holds or refused it, so nothing can be done to it here.
  const changes = canFinish && !isStopped(order);
  // Sending a held order happens only on the server.
  const connected = online && !order.unsent;
  const cancels = connected || device !== undefined;
  const open = !FINISHED.has(stage) && order.closedAt === null;
  const takes = changes && can('orders.take');
  const due = order.totalPaise - order.markedPaidPaise;
  const customer = order.customerId;
  // Pay first: it is not handed over unpaid.
  const unpaidFirst = order.payFirst && !order.markedPaid;

  const toStage = (next: Stage) => void step(order, next);

  const sendHeld = () =>
    run(async () => {
      try {
        const token = place ? null : await takeToken();
        const placed = await send(`/orders/${orderId}/place`, { body: { token } });
        await remember(placed.order);
        toast('Order sent', { about: 'send held' });
      } catch (failure) {
        toast(failure instanceof ServerError ? problemText(failure) : deviceProblem(failure), {
          failed: true,
          about: 'send held',
        });
      }
      reload();
    });

  return (
    <>
      <Header
        back={OPEN_HREF}
        escape
        title={orderTitle(order)}
        action={
          <span className="flex grow items-center justify-between gap-1 lg:grow-0">
            <StageChip order={order} />
            <Refresh onClick={() => reload()} />
          </span>
        }
      />
      <OfflineNote since={since}>No internet. Changes are saved on this device.</OfflineNote>
      <Notes order={order} />
      <ForGuests order={order} canAnswer={changes} onDone={reload} />
      <div className="flex flex-wrap justify-between gap-2 text-on-surface-variant">
        <span>
          {clockText(order.placedAt)}
          {order.token && place === null ? `, token ${order.token}` : ''}
          {order.pickupAt ? `, pickup ${clockText(order.pickupAt)}` : ''}
          {order.remindAt && stage === 'draft' ? `, remind ${clockText(order.remindAt)}` : ''}
        </span>
        <span>{order.markedPaid ? paidText(order.paidMethods) : 'Not paid'}</span>
      </div>
      {customer && can('customers.use') && <Caller id={customer} />}
      {guestName && <p>Name given with the order: {guestName}</p>}
      <ul aria-label="Lines" className={CARD}>
        {order.lines.map((l) => (
          <li key={l.lineId} className="flex min-h-14 items-center gap-3 px-4 py-2">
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
            {takes && open && cancels && !l.cancelled && (
              <a
                href={`${orderHref(orderId)}/cancel/${l.lineId}`}
                aria-label={`Cancel ${l.name}`}
                className="-mr-3 grid size-touch shrink-0 place-items-center text-on-surface-variant"
              >
                <X aria-hidden className="size-5" />
              </a>
            )}
          </li>
        ))}
      </ul>
      <p className="flex items-baseline justify-between text-title">
        <span>
          Total <span className="text-body text-on-surface-variant">before any added tax</span>
        </span>
        <span className="figure text-display">{rupees(order.totalPaise)}</span>
      </p>
      {order.markedPaidPaise > 0 && due !== 0 && (
        <p>
          {due > 0
            ? `${rupees(order.markedPaidPaise)} paid, ${rupees(due)} still due.`
            : `${rupees(-due)} more was paid than is now on the order.`}
        </p>
      )}
      <ToBill orders={[order]} look="order" />
      {onBill && !order.practice && open && !order.markedPaid && <PaidOnBill />}
      {!order.practice && stage !== 'draft' && (
        <DockSlot name="orders.order" context={{ orderId, stage, channel: order.channel }} />
      )}
      {takes && connected && !place && !order.practice && stage !== 'cancelled' && (
        <StatusLink orderId={orderId} />
      )}
      {changes && (
        <div className="flex flex-col gap-2">
          {takes && stage === 'draft' && (
            <Button
              shortcut="Control+Enter"
              busy={busy}
              disabled={!connected}
              onClick={() => void sendHeld()}
            >
              Send now
            </Button>
          )}
          {takes && stage === 'draft' && !connected && (
            <Reason>Sending a held order needs the internet.</Reason>
          )}
          {!order.markedPaid &&
            (!onBill || order.practice) &&
            stage !== 'draft' &&
            stage !== 'cancelled' &&
            can('payments.collect') && (
              <Button
                shortcut="p"
                busy={busy}
                onClick={() => setAsking({ totalPaise: order.totalPaise, due })}
              >
                Mark {rupees(due)} as paid
              </Button>
            )}
          <div className="flex gap-2 *:grow">
            {takes && (stage === 'accepted' || stage === 'preparing') && (
              <Button shortcut="r" look="secondary" busy={busy} onClick={() => toStage('ready')}>
                Mark ready
              </Button>
            )}
            {takes && (stage === 'accepted' || stage === 'preparing' || stage === 'ready') && (
              <Button
                shortcut="s"
                look="secondary"
                busy={busy}
                disabled={unpaidFirst}
                onClick={() => toStage(place ? 'served' : 'collected')}
              >
                {place ? 'Mark served' : 'Hand over'}
              </Button>
            )}
          </div>
          {takes && stage === 'ready' && (
            <Button look="quiet" busy={busy} onClick={() => toStage('preparing')}>
              Back to preparing
            </Button>
          )}
          {unpaidFirst && stage !== 'cancelled' && (
            <p className="text-on-surface-variant">Pay first: hand over after it is paid.</p>
          )}
          {takes && open && !cancels && <Reason>Cancelling needs the internet.</Reason>}
          {takes && open && isSettled(order) && <Reason>{SETTLED}</Reason>}
          <div className="flex gap-2 *:grow">
            {takes && open && canChange && !isSettled(order) && (
              <Button
                block
                shortcut="a"
                look="secondary"
                onClick={() => (window.location.hash = `${PAD_HREF}/add/${orderId}`)}
              >
                Add items
              </Button>
            )}
            {takes && open && (
              <Button
                block
                look="quiet"
                className="text-error!"
                disabled={!cancels}
                onClick={() => (window.location.hash = `${orderHref(orderId)}/cancel/all`)}
              >
                Cancel order
              </Button>
            )}
          </div>
        </div>
      )}
      {!canFinish && <p>Orders is off. This order can only be read.</p>}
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
              shortcut="Control+Enter"
              busy={busy}
              onClick={() => {
                setAsking(undefined);
                if (asking) void pay(order, asking.totalPaise, asking.due);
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
