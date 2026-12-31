import { callServer, useKeepReady, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, cx, Empty, OrderingOff, useToast } from '@flicker/ui';
import { BellRing, ChevronRight, Clock, Pause, ScanLine } from 'lucide-react';
import { waitingChange } from '../changes';
import { taxWord } from '../tax';
import { Header, Rows, Stale, useAction, useMe, useNow, useOnline, Waiting } from './common';
import {
  amountText,
  CALLS_HREF,
  lineTitle,
  liveLines,
  ORDERS_HREF,
  problemsOf,
  QR_PATH,
  rupees,
  SCAN_FRESH_MS,
  SCAN_HREF,
  SCAN_PATH,
  SETTINGS_HREF,
  waited,
  type Calls,
  type OpenDispute,
  type Order,
  type OrderPage,
  type Service,
} from './model';
import { useRing } from './ring';

const STAGE_WORDS = {
  draft: 'Draft',
  waiting: 'Waiting',
  accepted: 'Accepted',
  preparing: 'Preparing',
  ready: 'Ready',
  served: 'Served',
  collected: 'Collected',
  cancelled: 'Cancelled',
} as const;
export const stageWords = (order: Order): string =>
  `${STAGE_WORDS[order.stage]}, ${order.markedPaid ? 'paid' : 'not paid'}`;

export function WaitingChip({ since, now }: { since: string; now: number }) {
  const long = now - Date.parse(since) >= 120_000;
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-label ${
        long
          ? 'bg-error-container text-on-error-container'
          : 'bg-secondary-container text-on-secondary-container'
      }`}
    >
      <Clock aria-hidden className="size-4" />
      waiting {waited(since, now)}
    </span>
  );
}

const PracticeTag = () => (
  <span className="shrink-0 rounded border border-dashed border-outline px-2 py-1 text-label text-on-surface-variant">
    Practice
  </span>
);

const summary = (order: Order) =>
  liveLines(order)
    .map((line) => `${amountText(line.amount)} ${lineTitle(line)}`)
    .join(', ');

/** A way to the settings only for those who may end the pause. */
function Paused({ link }: { link: boolean }) {
  const look =
    'flex min-h-touch items-center gap-2 rounded-md bg-secondary-container px-3 text-on-secondary-container';
  const words = (
    <>
      <Pause aria-hidden className="size-5" />
      New orders are paused
    </>
  );
  return link ? (
    <a href={SETTINGS_HREF} className={look}>
      {words}
    </a>
  ) : (
    <p role="status" className={look}>
      {words}
    </p>
  );
}

/** What guests say they did not order, until someone has sorted it out with them. */
export function Disputes({ disputes }: { disputes: readonly OpenDispute[] }) {
  return disputes.map((d) => (
    <a
      key={d.disputeId}
      href={`${ORDERS_HREF}/${d.orderId}`}
      className="flex min-h-touch items-center gap-2 rounded-md border border-error bg-surface-bright px-3 py-2"
    >
      <span className="min-w-0 grow break-words">
        <span className="block text-label-lg">{d.placeName}</span>
        They did not order {d.lineName}
      </span>
      <ChevronRight aria-hidden className="size-5 shrink-0" />
    </a>
  ));
}

/** What waits for a yes, oldest first. One tap accepts. */
export function OrderList({ canChange, canFinish }: { canChange: boolean; canFinish: boolean }) {
  const waiting = useServer<OrderPage>(`${QR_PATH}/orders?status=waiting&sort=oldest&limit=50`, {
    live: true,
  });
  const kept = useServer<OrderPage>(`${QR_PATH}/orders?open=kept&sort=oldest&limit=50`, {
    live: true,
  });
  const calls = useServer<Calls>(`${QR_PATH}/calls`, { live: true });
  const service = useServer<Service>(`${QR_PATH}/service`, { live: true });
  const online = useOnline();
  const { orderingOff } = useSignedIn();
  useKeepReady([SCAN_PATH], SCAN_FRESH_MS);
  const me = useMe();
  const now = useNow();
  const toast = useToast();
  const reload = () => {
    waiting.reload();
    kept.reload();
  };
  const { run, busy } = useAction(reload);

  const disputes = calls.data?.disputes ?? [];
  const openCalls = calls.data?.calls.filter((c) => c.takenByStaffId === null) ?? [];
  useRing([
    ...(waiting.data?.mayDecide ? waiting.data.orders.map((o) => o.orderId) : []),
    ...openCalls.filter((c) => c.ringsForMe).map((c) => c.callId),
  ]);

  // Also without internet, when the orders themselves cannot load: that is when it is needed.
  const scan = canChange && me.kind !== 'owner' && (
    <a
      href={SCAN_HREF}
      className="flex min-h-touch items-center gap-2 rounded-md border border-outline-variant bg-surface-bright px-3"
    >
      <ScanLine aria-hidden className="size-5" />
      <span className="grow text-label-lg">Scan a guest’s code</span>
      <ChevronRight aria-hidden className="size-5" />
    </a>
  );
  if (!waiting.data || !kept.data) {
    return (
      <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
        {orderingOff && <OrderingOff />}
        <Waiting what="the orders" error={waiting.error ?? kept.error} reload={() => reload()} />
        {scan}
      </div>
    );
  }
  const { orders } = waiting.data;
  const accepted = kept.data.orders;
  const mayAccept = canFinish && online && waiting.data.mayDecide;

  const accept = (order: Order) =>
    run(
      async () => {
        await callServer(`${QR_PATH}/orders/${order.orderId}/accept`, {
          method: 'POST',
          body: { expectedRevision: order.revision },
        });
        toast(`Accepted for ${order.placeName}`);
      },
      (error) => {
        // Sold out or a new price: the order's own screen says which, and what can be done.
        if (problemsOf(error).length === 0) return false;
        // After the address has changed, so that the message belongs to the order's screen.
        window.location.hash = `${ORDERS_HREF}/${order.orderId}`;
        toast('Something on this order has changed on the menu.', { failed: true });
        return true;
      },
      order.orderId,
    );

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3">
      <Header title="QR orders" />
      <Stale error={waiting.error ?? kept.error} />
      {orderingOff && <OrderingOff listed={orders.length + accepted.length > 0} />}
      {service.data?.paused && <Paused link={me.pause} />}
      {scan}
      {openCalls.length > 0 && (
        <a
          href={CALLS_HREF}
          className="flex min-h-touch items-center gap-2 rounded-md border border-error bg-surface-bright px-3"
        >
          <BellRing aria-hidden className="size-5 text-error" />
          <span className="grow text-label-lg">
            {openCalls.length === 1
              ? '1 table is calling'
              : `${openCalls.length} calls from tables`}
          </span>
          <ChevronRight aria-hidden className="size-5" />
        </a>
      )}
      <Disputes disputes={disputes.filter((d) => !orders.some((o) => o.orderId === d.orderId))} />
      {!waiting.data.mayDecide && orders.length > 0 && (
        <p role="status" className="text-on-surface-variant">
          You are not one of those who accept orders here.
        </p>
      )}
      {orders.length === 0 && accepted.length === 0 && (
        <Empty title="No orders waiting">What a table sends shows here.</Empty>
      )}
      {orders.length > 0 && (
        <ul aria-label="Waiting" className="flex flex-col gap-3">
          {orders.map((order) => (
            <li
              key={order.orderId}
              className={cx(
                'flex flex-col gap-2 rounded-md border bg-surface-bright p-3',
                order.practice ? 'border-dashed border-outline' : 'border-outline-variant',
              )}
            >
              <a
                href={`${ORDERS_HREF}/${order.orderId}`}
                className="flex min-h-touch flex-col gap-1"
              >
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-title">{order.placeName}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    {order.practice && <PracticeTag />}
                    <WaitingChip since={order.sentAt} now={now} />
                  </span>
                </span>
                <span>{summary(order)}</span>
                {order.disputes.map((d) => (
                  <span key={d.disputeId} className="text-error">
                    They did not order: {d.lineName}
                  </span>
                ))}
                {order.note !== null && (
                  <span className="text-on-surface-variant">Note: {order.note}</span>
                )}
              </a>
              <div className="flex items-center justify-between gap-3">
                <span className="text-label-lg">
                  {rupees(order.totalPaise)}, {taxWord(liveLines(order).map((l) => l.taxClass))}
                </span>
                {waitingChange(order) ? (
                  <span className="text-label">Waiting for the guests’ OK</span>
                ) : mayAccept ? (
                  <Button
                    aria-label={`Accept the order of ${order.placeName}`}
                    disabled={busy}
                    onClick={() => void accept(order)}
                  >
                    Accept
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {waiting.data.total > orders.length && (
        <p className="text-on-surface-variant">
          {waiting.data.total - orders.length} more are waiting. Answer these to see them.
        </p>
      )}
      {accepted.length > 0 && (
        <>
          <h3 className="pt-2 text-label-lg">Accepted, not finished</h3>
          <Rows label="Accepted, not finished">
            {accepted.map((order) => (
              <li key={order.orderId}>
                <a
                  href={`${ORDERS_HREF}/${order.orderId}`}
                  className="flex min-h-touch items-center gap-3 px-3 py-2"
                >
                  <span className="min-w-0 grow">
                    <span className="block text-label-lg">{order.placeName}</span>
                    <span className="block text-caption text-on-surface-variant">
                      {stageWords(order)}
                    </span>
                  </span>
                  {order.practice && <PracticeTag />}
                  <span>{rupees(order.totalPaise)}</span>
                  <ChevronRight aria-hidden className="size-5 shrink-0" />
                </a>
              </li>
            ))}
          </Rows>
        </>
      )}
    </div>
  );
}
