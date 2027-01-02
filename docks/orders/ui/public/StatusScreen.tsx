import { DinerSlot, LiveProvider, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { formatPaise } from '@flicker/money';
import { Button, cx, Empty, ErrorState, Loading } from '@flicker/ui';
import { CircleCheck } from 'lucide-react';
import { useEffect } from 'react';
import type { CustomerOrderView } from '../../api/public';
import { useVisit } from './visit';

const WORDS: Record<CustomerOrderView['stage'], string> = {
  requested: 'Waiting for the restaurant to accept',
  scheduled: 'Accepted',
  payment: 'Please pay at the counter',
  accepted: 'Accepted',
  preparing: 'Preparing',
  ready: 'Ready to collect',
  done: 'Collected',
  cancelled: 'Cancelled',
};

const STEPS = ['Accepted', 'Preparing', 'Ready', 'Collected'];
/** How many of the four bars are filled. */
const REACHED: Record<CustomerOrderView['stage'], number> = {
  requested: 0,
  scheduled: 1,
  payment: 0,
  accepted: 1,
  preparing: 2,
  ready: 3,
  done: 4,
  cancelled: 0,
};

const when = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

export default function StatusScreen({ rest }: ScreenProps) {
  const [code = '', order = ''] = rest.split('/');
  return <Status key={rest} code={code} order={order} />;
}

function Status({ code, order }: { code: string; order: string }) {
  const visit = useVisit(code);
  useEffect(() => {
    if (visit.restaurant) document.title = visit.restaurant;
  }, [visit.restaurant]);

  if (visit.problem === 'gone') return <Gone />;
  if (visit.problem === 'off') {
    return <Empty title="Order status is not available">Ask at the counter.</Empty>;
  }
  if (!visit.visitId) {
    return visit.problem ? (
      <ErrorState title="No connection">Trying again.</ErrorState>
    ) : (
      <Loading />
    );
  }
  return (
    <LiveProvider value={visit.feed}>
      <Order
        path={`/api/visits/${visit.visitId}/docks/orders/status/${encodeURIComponent(order)}`}
        code={code}
        docks={visit.docks}
        restaurant={visit.restaurant}
        renew={visit.renew}
      />
    </LiveProvider>
  );
}

const Gone = () => <Empty title="This order is not here">Ask at the counter.</Empty>;

function Order({
  path,
  code,
  docks,
  restaurant,
  renew,
}: {
  path: string;
  code: string;
  docks: readonly string[];
  restaurant: string;
  renew: () => void;
}) {
  const { data, error, reload } = useServer<{ order: CustomerOrderView }>(path, { live: true });
  useEffect(() => {
    if (error?.status === 401) renew();
  }, [error, renew]);

  if (error?.status === 404) return <Gone />;
  if (!data) {
    return error ? (
      <ErrorState
        title="Could not load your order"
        action={<Button onClick={() => reload()}>Try again</Button>}
      >
        Check your internet, then try again.
      </ErrorState>
    ) : (
      <Loading />
    );
  }
  const { order } = data;
  const card = 'panel';
  const reached = REACHED[order.stage];
  return (
    <div className="flex flex-col gap-4">
      {/* Stays on screen, so the diner sees whose order this is. */}
      <h1 className="sticky top-0 z-10 -mx-4 break-words bg-surface px-4 py-2 text-title">
        {restaurant}
      </h1>
      <div className={cx(card, 'flex flex-col items-center gap-3 p-6 text-center')}>
        {order.token && <p className="figure text-[5rem]/[5.25rem]">{order.token}</p>}
        <p
          role="status"
          className={cx(
            'rounded px-4 py-2 text-title',
            order.stage === 'ready'
              ? 'bg-primary text-on-primary'
              : order.stage === 'cancelled'
                ? 'bg-error-container text-on-error-container'
                : 'bg-secondary-container text-on-secondary-container',
          )}
        >
          {WORDS[order.stage]}
        </p>
        {order.pickupAt && order.stage !== 'done' && order.stage !== 'cancelled' && (
          <p className="text-on-surface-variant">For {when.format(new Date(order.pickupAt))}</p>
        )}
      </div>
      {order.stage !== 'cancelled' && (
        <ol aria-label="Progress" className={cx(card, 'grid grid-cols-4 gap-2 p-3')}>
          {STEPS.map((step, i) => (
            <li
              key={step}
              aria-current={i + 1 === reached ? 'step' : undefined}
              className={cx(
                'border-t-4 pt-2 text-center text-label',
                i < reached
                  ? 'border-primary text-primary'
                  : 'border-outline-variant text-on-surface-variant',
              )}
            >
              {step}
            </li>
          ))}
        </ol>
      )}
      <ul className={cx(card, 'divide-y divide-outline-variant')}>
        {order.lines.map((line, i) => (
          <li key={i} className="break-words px-4 py-3">
            {line.amount.unit === 'piece' ? `${line.amount.count} ×` : `${line.amount.grams} g`}{' '}
            {line.name}
          </li>
        ))}
        {order.stage !== 'cancelled' && (
          <li className="flex items-center gap-2 px-4 py-3 text-title">
            {order.paid && <CircleCheck aria-hidden className="size-5 text-primary" />}
            {order.paid ? 'Paid' : 'To pay'} {formatPaise(order.totalPaise)}
          </li>
        )}
      </ul>
      {/* What another dock has for this guest. */}
      <DinerSlot name="guest.card" context={{ code }} only={docks} />
      <p className="text-center text-caption text-on-surface-variant">
        Tax, if any, is on the bill. This page updates by itself.
      </p>
      <DinerSlot name="guest.messages" context={{ code }} only={docks} />
    </div>
  );
}
