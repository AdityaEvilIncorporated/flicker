import { Fragment } from 'react';
import { useSignedIn, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty } from '@flicker/ui';
import { CARD, Header, OfflineNote, Refresh, ROW, StageChip, useSteps, Waiting } from './common';
import { amountText, orderHref, rupees, type Order } from './model';
import { useOpenOrders } from './orders';
import { isStopped } from './unsent';

const ORDER_OF: Partial<Record<Order['stage'], number>> = {
  ready: 0,
  preparing: 1,
  accepted: 1,
  waiting: 2,
};

/** Counter tokens: what to hand over now, and what is still being made. */
export default function TokensScreen({ canFinish }: ScreenProps) {
  const { orders, error, loadedAt, reload } = useOpenOrders();
  const { can } = useSignedIn();
  const { toStage, busy } = useSteps(reload);
  const tokens = orders
    ?.filter((o) => o.token !== null && o.stage in ORDER_OF && !isStopped(o))
    .sort(
      (a, b) =>
        (ORDER_OF[a.stage] ?? 9) - (ORDER_OF[b.stage] ?? 9) ||
        a.createdAt.localeCompare(b.createdAt),
    );
  const numbers = (ready: boolean) => {
    const these = tokens?.filter((o) => (ready ? o.stage === 'ready' : ORDER_OF[o.stage] === 1));
    if (!these?.length) return 'None';
    // A token is never broken over two lines at its hyphen.
    return these.map((o, i) => (
      <Fragment key={o.orderId}>
        <span className="whitespace-nowrap">
          {o.token}
          {i < these.length - 1 && ','}
        </span>{' '}
      </Fragment>
    ));
  };

  return (
    <div className="column flex flex-col gap-3">
      <OfflineNote since={loadedAt}>
        No internet. What other devices did since is not here.
      </OfflineNote>
      <Header title="Counter tokens" action={<Refresh onClick={() => reload()} />} />
      {!tokens ? (
        <Waiting error={error} reload={reload} what="the tokens" />
      ) : tokens.length === 0 ? (
        <Empty title="No tokens waiting" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['Ready to collect', numbers(true)],
                ['Being made', numbers(false)],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="panel px-4 py-3">
                <p className="text-label">{label}</p>
                <p className="figure mt-1 text-display">{value}</p>
              </div>
            ))}
          </div>
          <ul aria-label="Tokens" className={CARD}>
            {tokens.map((o) => (
              <li key={o.orderId} className={ROW}>
                <a href={orderHref(o.orderId)} className="min-w-0 grow">
                  <span className="figure block text-headline">{o.token}</span>
                  <span className="block truncate text-on-surface-variant">
                    {o.lines
                      .filter((l) => !l.cancelled)
                      .map((l) => `${amountText(l.amount)} ${l.name}`)
                      .join(', ')}
                    {`, ${rupees(o.totalPaise)}`}
                  </span>
                </a>
                {canFinish && o.stage === 'ready' && !(o.payFirst && !o.markedPaid) ? (
                  <Button
                    busy={busy}
                    disabled={!can('orders.take')}
                    aria-label={`Hand over ${o.token}`}
                    onClick={() => void toStage(o, 'collected')}
                  >
                    Hand over
                  </Button>
                ) : (
                  <StageChip order={o} />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
