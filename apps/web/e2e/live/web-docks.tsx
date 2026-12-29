import { defineDockUi, useDockLive, useServer, type DockUi } from '@flicker/dock-sdk/ui';
import { Button, Loading } from '@flicker/ui';
import { useState } from 'react';

function OrdersScreen({ canChange }: { canChange: boolean }) {
  const [liveEvents, setLiveEvents] = useState(0);
  const [reloads, setReloads] = useState(0);
  const { data, reload } = useServer<{ items: { id: string; title: string }[] }>(
    '/api/docks/live-orders/items',
    { live: true },
  );
  useDockLive((update) => {
    if (update.kind === 'reload') setReloads((n) => n + 1);
    if (update.kind === 'record') setLiveEvents((n) => n + 1);
  });

  if (!data) return <Loading />;
  return (
    <section aria-label="Live orders" className="flex flex-col gap-3">
      <p data-testid="staff-live-counts">
        reloads:{reloads} events:{liveEvents}
      </p>
      <ul data-testid="staff-items">
        {data.items.map((item) => (
          <li key={item.id}>{item.title}</li>
        ))}
      </ul>
      {canChange && <Button onClick={() => reload({ background: false })}>Refresh</Button>}
    </section>
  );
}

function OtherScreen() {
  const { data } = useServer<{ count: number }>('/api/docks/live-other/ping', { live: true });
  return <p data-testid="other-count">count:{data?.count ?? 0}</p>;
}

const Icon = () => null;

const liveOrdersUi = defineDockUi({
  id: 'live-orders',
  screens: [
    {
      path: 'board',
      title: 'Live Orders',
      icon: Icon,
      roles: ['owner', 'waiter'],
      nav: true,
      landsFor: ['waiter'],
      load: async () => ({ default: OrdersScreen }),
    },
  ],
});

const liveOtherUi = defineDockUi({
  id: 'live-other',
  screens: [
    {
      path: 'ping',
      title: 'Live Other',
      icon: Icon,
      roles: ['owner', 'waiter'],
      nav: true,
      load: async () => ({ default: OtherScreen }),
    },
  ],
});

export const dockUis: readonly DockUi[] = [liveOrdersUi, liveOtherUi];
