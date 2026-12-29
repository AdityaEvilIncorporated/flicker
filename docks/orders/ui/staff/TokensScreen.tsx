import type { ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty } from '@flicker/ui';
import {
  CARD,
  Header,
  OfflineNote,
  Refresh,
  ROW,
  StageChip,
  useFresh,
  useMe,
  useSave,
  Waiting,
} from './common';
import { amountText, orderHref, rupees, type Order } from './model';

const ORDER_OF: Partial<Record<Order['stage'], number>> = {
  ready: 0,
  preparing: 1,
  accepted: 1,
  waiting: 2,
};

/** Counter tokens: what to hand over now, and what is still being made. */
export default function TokensScreen({ canChange }: ScreenProps) {
  const { data, error, reload } = useFresh<{ orders: Order[] }>(
    '/api/docks/orders/orders?open=true&limit=200',
  );
  const { can } = useMe();
  const { change, busy } = useSave();
  const tokens = data?.orders
    .filter((o) => o.token !== null && o.stage in ORDER_OF)
    .sort(
      (a, b) =>
        (ORDER_OF[a.stage] ?? 9) - (ORDER_OF[b.stage] ?? 9) ||
        a.createdAt.localeCompare(b.createdAt),
    );
  const numbers = (ready: boolean) =>
    tokens
      ?.filter((o) => (ready ? o.stage === 'ready' : ORDER_OF[o.stage] === 1))
      .map((o) => o.token)
      .join(', ') || 'None';

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-3">
      <OfflineNote />
      <Header title="Counter tokens" action={<Refresh onClick={() => reload()} />} />
      {!tokens ? (
        <Waiting error={error} reload={reload} what="the tokens" />
      ) : tokens.length === 0 ? (
        <Empty title="No tokens waiting" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            {[
              ['Ready to collect', numbers(true)],
              ['Being made', numbers(false)],
            ].map(([label, value]) => (
              <div key={label} className={`${CARD} p-3`}>
                <p className="text-label">{label}</p>
                <p className="mt-1 text-heading">{value}</p>
              </div>
            ))}
          </div>
          <ul aria-label="Tokens" className={CARD}>
            {tokens.map((o) => (
              <li key={o.orderId} className={ROW}>
                <a href={orderHref(o.orderId)} className="min-w-0 grow">
                  <span className="block text-title">{o.token}</span>
                  <span className="block truncate text-on-surface-variant">
                    {o.lines
                      .filter((l) => !l.cancelled)
                      .map((l) => `${amountText(l.amount)} ${l.name}`)
                      .join(', ')}{' '}
                    · {rupees(o.totalPaise)}
                  </span>
                </a>
                {canChange && o.stage === 'ready' && !(o.payFirst && !o.markedPaid) ? (
                  <Button
                    busy={busy}
                    disabled={!can('orders.take')}
                    aria-label={`Hand over ${o.token}`}
                    onClick={() =>
                      void change(`/orders/${o.orderId}/stage`, { stage: 'collected' }).then(() =>
                        reload(),
                      )
                    }
                  >
                    Hand over
                  </Button>
                ) : (
                  <StageChip stage={o.stage} />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
