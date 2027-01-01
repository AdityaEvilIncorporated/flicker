import { useSignedIn, type ScreenProps, type ServerError } from '@flicker/dock-sdk/ui';
import { Button, Empty } from '@flicker/ui';
import { useState, type ReactNode } from 'react';
import { Alerts } from '../preorders/ready';
import { Cancel } from './Cancel';
import { Detail } from './Detail';
import {
  CARD,
  Header,
  OfflineNote,
  Pills,
  Refresh,
  ROW,
  StageChip,
  useFresh,
  Waiting,
} from './common';
import {
  ageText,
  clockText,
  itemsText,
  orderHref,
  orderTitle,
  ORDERS_PATH,
  PAD_HREF,
  pieces,
  rupees,
  type Order,
} from './model';
import { useOpenOrders } from './orders';
import type { ShownOrder } from './unsent';

/** The list, one order, or cancelling on it: what follows `open/` says which. */
export default function OrdersScreen({ canChange, canFinish, rest }: ScreenProps) {
  const [orderId = '', page = '', lineId = ''] = rest.split('/');
  return (
    <div className="column flex flex-col gap-3">
      {!orderId ? (
        <>
          <Alerts />
          <List canChange={canChange} />
        </>
      ) : page === 'cancel' && canFinish ? (
        <Cancel key={rest} orderId={orderId} lineId={lineId} />
      ) : (
        <Detail key={orderId} orderId={orderId} canChange={canChange} canFinish={canFinish} />
      )}
    </div>
  );
}

type Show = 'all' | 'tables' | 'away' | 'held' | 'finished';
const SHOWS = [
  ['all', 'All'],
  ['tables', 'Tables'],
  ['away', 'Phone, parcel'],
  ['held', 'Held'],
  ['finished', 'Finished'],
] as const;

const fits: Record<Exclude<Show, 'finished'>, (o: Order) => boolean> = {
  all: () => true,
  tables: (o) => o.place !== null,
  away: (o) => o.kind === 'phone' || o.kind === 'parcel' || o.kind === 'delivery',
  held: (o) => o.stage === 'draft',
};

/** A held order whose reminder time has come. */
export const isDue = (o: Order) =>
  o.stage === 'draft' && o.remindAt !== null && Date.parse(o.remindAt) <= Date.now();

function List({ canChange }: { canChange: boolean }) {
  const [show, setShow] = useState<Show>('all');
  const { can } = useSignedIn();
  // All finished orders together are the day's sales.
  const shows = SHOWS.filter(([key]) => key !== 'finished' || can('orders.past'));
  const open = useOpenOrders();
  const pick = <Pills label="Show" value={show} options={shows} onChange={setShow} />;
  if (show === 'finished') return <Finished canChange={canChange} pick={pick} />;
  return (
    <Orders
      {...open}
      canChange={canChange}
      pick={pick}
      title="Open orders"
      none="No open orders"
      orders={open.orders?.filter(fits[show])}
      listed={open.orders?.length ?? 0}
    />
  );
}

function Finished({ canChange, pick }: { canChange: boolean; pick: ReactNode }) {
  const { data, error, reload } = useFresh<{ orders: Order[]; total: number }>(
    `${ORDERS_PATH}/orders?open=false&limit=200`,
  );
  return (
    <Orders
      finished
      canChange={canChange}
      pick={pick}
      title="Finished orders"
      none="No finished orders"
      orders={data?.orders}
      listed={data?.orders.length ?? 0}
      total={data?.total ?? 0}
      error={error}
      reload={reload}
    />
  );
}

function Orders({
  finished = false,
  canChange,
  pick,
  title,
  none,
  orders,
  listed,
  total,
  error,
  reload,
  loadedAt,
  onlyHere = false,
}: {
  finished?: boolean;
  canChange: boolean;
  pick: ReactNode;
  title: string;
  none: string;
  orders: readonly (Order | ShownOrder)[] | undefined;
  /** How many came before the choice above the list. */
  listed: number;
  total: number;
  error: ServerError | undefined;
  reload: () => void;
  loadedAt?: number | undefined;
  onlyHere?: boolean;
}) {
  const { can } = useSignedIn();
  return (
    <>
      <OfflineNote since={loadedAt}>
        {finished
          ? 'No internet. Finished orders need a connection.'
          : onlyHere
            ? 'No internet. Only the orders saved on this device are here.'
            : 'No internet. What other devices did since is not here.'}
      </OfflineNote>
      <Header
        title={orders ? `${title} (${total})` : 'Orders'}
        action={
          <span className="flex items-center gap-1">
            {canChange && (
              <Button onClick={() => (window.location.hash = PAD_HREF)}>New order</Button>
            )}
            <Refresh onClick={() => reload()} />
            {can('customers.use') && (
              <a
                href="#/d/orders/tokens"
                className="flex min-h-touch items-center px-3 text-label-lg text-primary"
              >
                Token board
              </a>
            )}
          </span>
        }
      />
      {pick}
      {!orders ? (
        <Waiting error={error} reload={reload} what="the orders" />
      ) : orders.length === 0 ? (
        <Empty title={none} />
      ) : (
        <>
          <ul aria-label="Orders" className={CARD}>
            {orders.map((o) => {
              const lines = o.lines.filter((l) => l.cancelled === null);
              return (
                <li key={o.orderId}>
                  <a href={orderHref(o.orderId)} className={ROW}>
                    <span className="min-w-0 grow">
                      <span className="block truncate text-title">{orderTitle(o)}</span>
                      <span className="block text-on-surface-variant">
                        {itemsText(pieces(lines))},{' '}
                        {o.pickupAt ? `pickup ${clockText(o.pickupAt)}` : ageText(o.createdAt)}
                      </span>
                      {isDue(o) && <span className="block text-error">Time to send it</span>}
                      {'notes' in o && o.notes[0] && (
                        <span className="block text-error">{o.notes[0]}</span>
                      )}
                      {(o.guests?.waiting.length ?? 0) > 0 && (
                        <span className="block">Added dishes wait for the guests</span>
                      )}
                      {o.tokenDoubtful && (
                        <span className="block text-error">Token may be used twice</span>
                      )}
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <span className="text-title">{rupees(o.totalPaise)}</span>
                      <StageChip order={o} />
                      {finished && !o.markedPaid && o.stage !== 'cancelled' && (
                        <span className="text-label">Not paid</span>
                      )}
                      {!finished && o.markedPaid && <span className="text-label">Paid</span>}
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>
          {total > listed && (
            <p className="text-on-surface-variant">
              The newest {listed} of {total} are listed.
            </p>
          )}
        </>
      )}
    </>
  );
}
