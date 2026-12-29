import { defineDinerUi, useDockLive, useServer } from '@flicker/dock-sdk/ui';
import { Loading } from '@flicker/ui';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../../../order/src/App';
import '../../../order/src/main.css';

const params = new URLSearchParams(window.location.search);
const visitId = params.get('visitId') ?? undefined;

function CartScreen() {
  const [reloads, setReloads] = useState(0);
  const [events, setEvents] = useState(0);
  const { data } = useServer<{ placeId: string; items: { id: string; name: string }[] }>(
    visitId ? `/api/visits/${visitId}/docks/live-orders/cart` : '/api/invalid',
    { live: true },
  );
  useDockLive((update) => {
    if (update.kind === 'reload') setReloads((n) => n + 1);
    if (update.kind === 'record') setEvents((n) => n + 1);
  });

  if (!data) return <Loading />;
  return (
    <section aria-label="Cart">
      <p data-testid="diner-live-counts">
        reloads:{reloads} events:{events}
      </p>
      <ul data-testid="diner-items">
        {data.items.map((item) => (
          <li key={item.id}>{item.name}</li>
        ))}
      </ul>
    </section>
  );
}

const uis = [
  defineDinerUi({
    id: 'live-orders',
    screens: [{ path: 'cart', load: async () => ({ default: CartScreen }) }],
  }),
];

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <StrictMode>
    <App uis={uis} openDocks={['live-orders']} {...(visitId ? { visitId } : {})} />
  </StrictMode>,
);
