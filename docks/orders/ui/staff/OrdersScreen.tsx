import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty } from '@flicker/ui';
import { useState } from 'react';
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
  PAD_HREF,
  pieces,
  rupees,
  type Order,
} from './model';

/** The list, one order, or cancelling on it: what follows `open/` says which. */
export default function OrdersScreen({ canChange, rest }: ScreenProps) {
  const [orderId = '', page = '', lineId = ''] = rest.split('/');
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <OfflineNote />
      {!orderId ? (
        <>
          <Alerts />
          <List canChange={canChange} />
        </>
      ) : page === 'cancel' && canChange ? (
        <Cancel key={rest} orderId={orderId} lineId={lineId} />
      ) : (
        <Detail key={orderId} orderId={orderId} canChange={canChange} />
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
  away: (o) => o.kind === 'phone' || o.kind === 'parcel',
  held: (o) => o.stage === 'draft',
};

/** A held order whose reminder time has come. */
export const isDue = (o: Order) =>
  o.stage === 'draft' && o.remindAt !== null && Date.parse(o.remindAt) <= Date.now();

function List({ canChange }: { canChange: boolean }) {
  const [show, setShow] = useState<Show>('all');
  const finished = show === 'finished';
  const { data, error, reload } = useFresh<{ orders: Order[]; total: number }>(
    `/api/docks/orders/orders?open=${!finished}&limit=200`,
  );
  const orders = data?.orders.filter(show === 'finished' ? () => true : fits[show]);

  return (
    <>
      <Header
        title={data ? `${finished ? 'Finished' : 'Open'} orders (${data.total})` : 'Orders'}
        action={
          <span className="flex items-center gap-1">
            <Refresh onClick={() => reload()} />
            {canChange && (
              <Button onClick={() => (window.location.hash = PAD_HREF)}>New order</Button>
            )}
          </span>
        }
      />
      <a href="#/d/orders/tokens" className="flex min-h-touch items-center text-primary">
        Token board
      </a>
      <Pills label="Show" value={show} options={SHOWS} onChange={setShow} />
      {!orders ? (
        <Waiting error={error} reload={reload} what="the orders" />
      ) : orders.length === 0 ? (
        <Empty title={finished ? 'No finished orders' : 'No open orders'} />
      ) : (
        <>
          <ul aria-label="Orders" className={CARD}>
            {orders.map((o) => {
              const lines = o.lines.filter((l) => l.cancelled === null);
              return (
                <li key={o.orderId}>
                  <a href={orderHref(o.orderId)} className={ROW}>
                    <span className="min-w-0 grow">
                      <span className="block truncate text-body-lg">{orderTitle(o)}</span>
                      <span className="block text-on-surface-variant">
                        {itemsText(pieces(lines))} · {rupees(o.totalPaise)} ·{' '}
                        {o.pickupAt ? `pickup ${clockText(o.pickupAt)}` : ageText(o.createdAt)}
                      </span>
                      {isDue(o) && <span className="block text-error">Time to send it</span>}
                      {o.tokenDoubtful && (
                        <span className="block text-error">Token may be used twice</span>
                      )}
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <StageChip stage={o.stage} />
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
          {data && data.total > data.orders.length && (
            <p className="text-on-surface-variant">
              The newest {data.orders.length} of {data.total} are listed.
            </p>
          )}
        </>
      )}
    </>
  );
}
