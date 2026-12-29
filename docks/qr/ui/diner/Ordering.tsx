import { callServer, ServerError, useServer } from '@flicker/dock-sdk/ui';
import { Button, Empty, ErrorState, Loading } from '@flicker/ui';
import { ArrowLeft, ConciergeBell, CloudOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Call, Cart, DinerMenu, Order, Service } from './data';
import { money, problemText } from './data';
import { CallSheet } from './CallSheet';
import { CartView } from './CartView';
import { MenuView } from './MenuView';
import { OrdersView } from './OrdersView';

type Page = 'menu' | 'cart' | 'orders';

/** The page is kept in the browser's history, not in the address, so the phone's back button works. */
function usePage() {
  const [page, setPage] = useState<Page>(
    () => (window.history.state as { qr?: Page } | null)?.qr ?? 'menu',
  );
  useEffect(() => {
    const back = (e: PopStateEvent) => setPage((e.state as { qr?: Page } | null)?.qr ?? 'menu');
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  const go = useCallback((to: Exclude<Page, 'menu'>) => {
    const state = window.history.state as { qr?: Page } | null;
    if (state?.qr) window.history.replaceState({ qr: to }, '');
    else window.history.pushState({ qr: to }, '');
    setPage(to);
    window.scrollTo(0, 0);
  }, []);
  const home = useCallback(() => {
    if ((window.history.state as { qr?: Page } | null)?.qr) window.history.back();
    else setPage('menu');
  }, []);
  return { page, go, home };
}

function useOnline() {
  return useSyncExternalStore(
    (changed) => {
      window.addEventListener('online', changed);
      window.addEventListener('offline', changed);
      return () => {
        window.removeEventListener('online', changed);
        window.removeEventListener('offline', changed);
      };
    },
    () => navigator.onLine,
  );
}

export function Ordering({
  visitId,
  restaurant,
  placeName,
  onEnded,
}: {
  visitId: string;
  restaurant: string;
  /** Null for a table until the server has said which party this phone belongs to. */
  placeName: string | null;
  onEnded: () => void;
}) {
  const base = `/api/visits/${encodeURIComponent(visitId)}/docks/qr`;
  const menu = useServer<DinerMenu>(`${base}/menu`);
  const cart = useServer<{ cart: Cart }>(`${base}/cart`, { live: true });
  const orders = useServer<{ orders: readonly Order[] }>(`${base}/orders`, { live: true });
  const service = useServer<Service>(`${base}/service`, { live: true });
  const calls = useServer<{ calls: readonly Call[] }>(`${base}/calls`, { live: true });
  const [calling, setCalling] = useState(false);
  // A change to the cart answers with the cart. It is shown until the next look at the server, so
  // that "Send" never goes out with the cart as it was before the last change.
  const [changed, setChanged] = useState<{ before: unknown; cart: Cart }>();
  const loaded = useRef(cart.data);
  useEffect(() => {
    loaded.current = cart.data;
  }, [cart.data]);
  const { page, go, home } = usePage();
  const online = useOnline();

  const { reload: reloadMenu } = menu;
  const { reload: reloadCart } = cart;
  const { reload: reloadOrders } = orders;
  const { reload: reloadCalls } = calls;
  const { reload: reloadService } = service;
  const errors = [menu.error, cart.error, orders.error, service.error, calls.error];
  const gone = errors.some((e) => e?.code === 'VISIT_ENDED');
  useEffect(() => {
    if (gone) onEnded();
  }, [gone, onEnded]);

  const refresh = useCallback(() => {
    reloadCart({ background: true });
    reloadOrders({ background: true });
    reloadCalls({ background: true });
    reloadService({ background: true });
  }, [reloadCart, reloadOrders, reloadCalls, reloadService]);

  /** A change to the cart or an order. Says what went wrong, and looks again either way. */
  const change = useCallback(
    async (
      path: string,
      method: 'POST' | 'PATCH' | 'DELETE',
      body?: unknown,
      recordId?: string,
    ): Promise<string | undefined> => {
      try {
        const answer = await callServer<{ cart?: Cart }>(`${base}${path}`, {
          method,
          quiet: true,
          ...(body === undefined ? {} : { body }),
          ...(recordId === undefined ? {} : { recordId }),
        });
        if (answer.cart) setChanged({ before: loaded.current, cart: answer.cart });
        return undefined;
      } catch (error) {
        if (error instanceof ServerError && error.code === 'VISIT_ENDED') onEnded();
        if (error instanceof ServerError && error.code === 'ITEMS_REFUSED') {
          reloadMenu({ background: true });
        }
        return problemText(error);
      } finally {
        refresh();
      }
    },
    [base, onEnded, reloadMenu, refresh],
  );

  if (errors.some((e) => e?.status === 403)) {
    return (
      <Empty title="Ordering from here is not available">Please order with your waiter.</Empty>
    );
  }
  if (!menu.data || !cart.data) {
    const failed = menu.error ?? cart.error;
    return failed ? (
      <ErrorState
        title="Could not load the menu"
        action={
          <Button
            onClick={() => {
              menu.reload();
              cart.reload();
            }}
          >
            Try again
          </Button>
        }
      >
        {problemText(failed)}
      </ErrorState>
    ) : (
      <Loading />
    );
  }

  const theCart = changed && changed.before === cart.data ? changed.cart : cart.data.cart;
  const list = orders.data?.orders ?? [];
  const name = theCart.placeName ?? placeName;
  const paused = service.data?.paused === true;
  const open = calls.data?.calls ?? [];
  const waiting = list.filter((o) => o.status === 'waiting').length;
  const title = page === 'cart' ? 'Table cart' : page === 'orders' ? 'Your orders' : restaurant;

  return (
    <div className="flex flex-col gap-4 pb-24">
      <header className="flex items-center gap-2">
        {page !== 'menu' && (
          <button
            type="button"
            onClick={home}
            aria-label="Back to the menu"
            className="grid size-touch shrink-0 place-items-center rounded"
          >
            <ArrowLeft aria-hidden className="size-5" />
          </button>
        )}
        <div className="min-w-0 grow">
          <h1 className="break-words text-title">{title}</h1>
          {name && <p className="break-words text-caption text-on-surface-variant">{name}</p>}
        </div>
        {calls.data && (
          <Button
            look="secondary"
            icon={<ConciergeBell aria-hidden className="size-5" />}
            onClick={() => setCalling(true)}
          >
            {open.some((c) => c.taken)
              ? 'Waiter is coming'
              : open.length > 0
                ? 'Waiter called'
                : 'Call waiter'}
          </Button>
        )}
      </header>

      {!online && (
        <p
          role="alert"
          className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
        >
          <CloudOff aria-hidden className="size-5 shrink-0" />
          No internet. Nothing can be sent from this phone now. Tell your waiter.
        </p>
      )}

      {paused && (
        <div
          role="status"
          className="rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
        >
          <p className="text-title">Ordering is paused right now</p>
          <p>You can still look at the menu, or call your waiter.</p>
        </div>
      )}

      {page !== 'orders' && list.length > 0 && (
        <button
          type="button"
          onClick={() => go('orders')}
          className="flex min-h-touch items-center justify-between gap-3 rounded-md border border-primary bg-primary-container px-3 py-2 text-left text-on-primary-container"
        >
          <span aria-live="polite">
            {waiting > 0 ? 'Sent. Waiting for your waiter' : 'Your orders'}
          </span>
          <span className="text-label-lg">See</span>
        </button>
      )}

      {page === 'menu' && (
        <MenuView
          menu={menu.data}
          cart={theCart}
          canAdd={!paused}
          add={(item) => change('/cart/items', 'POST', { item })}
        />
      )}
      {page === 'cart' && (
        <CartView
          cart={theCart}
          paused={paused}
          change={change}
          onSent={() => go('orders')}
          onMenu={home}
        />
      )}
      {page === 'orders' &&
        (orders.data ? (
          <OrdersView
            orders={list}
            waitMinutes={service.data?.waitMinutes ?? null}
            change={change}
            onMenu={home}
            onCart={() => go('cart')}
          />
        ) : (
          <Loading />
        ))}
      {calling && <CallSheet calls={open} change={change} onClose={() => setCalling(false)} />}

      {page === 'menu' && theCart.items.length > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 mx-auto w-full max-w-lg border-t border-outline-variant bg-surface p-4">
          <Button block onClick={() => go('cart')}>
            {theCart.items.length === 1 ? '1 dish' : `${theCart.items.length} dishes`} in the cart ·{' '}
            {money(theCart.totalPaise)}
          </Button>
        </div>
      )}
    </div>
  );
}
