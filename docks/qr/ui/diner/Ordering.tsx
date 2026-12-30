import { callServer, ServerError, useServer } from '@flicker/dock-sdk/ui';
import type { ChosenItem } from '@flicker/schemas';
import { Button, cx, Empty, ErrorState, Loading } from '@flicker/ui';
import { ArrowLeft, ConciergeBell, CloudOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MENU_NOTICE } from '../../menu-notice';
import type { Cart, DinerMenu, DinerState } from './data';
import { money, problemText, reasonOf } from './data';
import { CallSheet } from './CallSheet';
import { CartView } from './CartView';
import { MenuView } from './MenuView';
import { OrdersView } from './OrdersView';

/** An upload changes hundreds of dishes one after another, and a visit has 120 requests a minute. */
const MENU_EVERY_MS = 10_000;

type Page = 'menu' | 'cart' | 'orders';

/** Answers can arrive out of order. The one held is kept only while it is the newer of one cart. */
function newerCart(answer: Cart, held: Cart): Cart {
  const same = answer.cartId === held.cartId || answer.cartId === null;
  return same && held.version > answer.version ? held : answer;
}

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
  const menu = useServer<DinerMenu>(`${base}/menu`, {
    live: { recordIds: [MENU_NOTICE] },
    liveEveryMs: MENU_EVERY_MS,
  });
  const state = useServer<DinerState>(`${base}/state`, { live: { exceptIds: [MENU_NOTICE] } });
  const [calling, setCalling] = useState(false);
  // A change to the cart answers with the cart. It is shown until the server shows one as new, so
  // that "Send" never goes out with the cart as it was before the last change.
  const [changed, setChanged] = useState<Cart>();
  const lateLook = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(lateLook.current);
  }, [state.data]);
  useEffect(() => () => clearTimeout(lateLook.current), []);
  const { page, go, home } = usePage();
  const online = useOnline();

  // Keeps what has the keyboard's focus from going behind the header that stays on screen. The menu
  // has no such header, and leaves room for its own bar.
  useEffect(() => {
    if (page === 'menu') return;
    const root = document.documentElement;
    root.style.scrollPaddingTop = '7rem';
    return () => {
      root.style.scrollPaddingTop = '';
    };
  }, [page]);

  // Moves a screen reader and the keyboard to the new page.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(page);
  useEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    heading.current?.focus();
  }, [page]);

  // A waiter who said they are coming and did not can be asked again after a while.
  const [askAgain, setAskAgain] = useState<readonly string[]>([]);
  useEffect(() => {
    const timers = (state.data?.calls ?? []).flatMap((call) =>
      call.againInSeconds === null
        ? []
        : [
            setTimeout(
              () => setAskAgain((ids) => [...ids, call.callId]),
              call.againInSeconds * 1000,
            ),
          ],
    );
    return () => timers.forEach(clearTimeout);
  }, [state.data]);

  const { reload: reloadMenu } = menu;
  const { reload: reloadState } = state;
  // The cart has the menu's prices in it. Without a cart nothing on the menu changes `state`.
  const hasCart = useRef(false);
  useEffect(() => {
    hasCart.current = (state.data?.cart.items.length ?? 0) > 0;
  }, [state.data]);
  const menuShown = useRef<number>(undefined);
  useEffect(() => {
    if (menu.loadedAt === undefined) return;
    const isAgain = menuShown.current !== undefined;
    menuShown.current = menu.loadedAt;
    if (isAgain && hasCart.current) reloadState({ background: true });
  }, [menu.loadedAt, reloadState]);
  const errors = [menu.error, state.error];
  const gone = errors.some((e) => e?.code === 'VISIT_ENDED');
  useEffect(() => {
    if (gone) onEnded();
  }, [gone, onEnded]);

  /** A change to the cart or an order. Says what went wrong. */
  const change = useCallback(
    async (
      path: string,
      method: 'POST' | 'PATCH' | 'DELETE',
      body?: unknown,
      recordId?: string,
    ): Promise<string | undefined> => {
      const send = (to: string, how: 'POST' | 'PATCH' | 'DELETE', what: unknown) =>
        callServer<{ cart?: Cart }>(`${base}${to}`, {
          method: how,
          quiet: true,
          ...(what === undefined ? {} : { body: what }),
          ...(recordId === undefined ? {} : { recordId }),
        });
      try {
        let answer;
        try {
          answer = await send(path, method, body);
        } catch (error) {
          if (reasonOf(error) !== 'line_differs') throw error;
          // The first try did arrive. The dish is changed to what the diner now wants.
          const { item } = body as { item: ChosenItem };
          const { lineId, variantId, choices, amount, note } = item;
          answer = await send(`/cart/items/${lineId}`, 'PATCH', {
            variantId,
            choices,
            amount,
            note,
          });
        }
        const next = answer.cart;
        if (next) setChanged((last) => (last ? newerCart(next, last) : next));
        // The notice of this change brings the new state. Look only if none comes.
        clearTimeout(lateLook.current);
        if (path === '/cart/send' || path.endsWith('/withdraw')) reloadState({ background: true });
        else lateLook.current = setTimeout(() => reloadState({ background: true }), 4000);
        return undefined;
      } catch (error) {
        if (error instanceof ServerError && error.code === 'VISIT_ENDED') onEnded();
        if (error instanceof ServerError && error.code === 'ITEMS_REFUSED') {
          reloadMenu({ background: true });
        }
        reloadState({ background: true });
        return problemText(error);
      }
    },
    [base, onEnded, reloadMenu, reloadState],
  );

  if (errors.some((e) => e?.status === 403)) {
    return (
      <Empty title="Ordering from here is not available">Please order with your waiter.</Empty>
    );
  }
  if (!menu.data || !state.data) {
    const failed = menu.error ?? state.error;
    return failed ? (
      <ErrorState
        title="Could not load the menu"
        action={
          <Button
            onClick={() => {
              menu.reload();
              state.reload();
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

  const theCart = changed ? newerCart(state.data.cart, changed) : state.data.cart;
  const list = state.data.orders;
  const name = theCart.placeName ?? placeName;
  const paused = state.data.service.paused;
  const open = state.data.calls.map((call) => ({
    ...call,
    mayCallAgain: call.againInSeconds === 0 || askAgain.includes(call.callId),
  }));
  const waiting = list.filter((o) => o.status === 'waiting').length;
  const title = page === 'cart' ? 'Table cart' : page === 'orders' ? 'Your orders' : restaurant;

  return (
    <div className="flex flex-col gap-4 pb-24">
      {/* On the cart and the orders it stays on screen, so the diner sees whom they order from. */}
      <header
        className={cx(
          'flex items-center gap-2',
          page !== 'menu' && 'sticky top-0 z-10 -mx-4 bg-surface px-4 py-2',
        )}
      >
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
          <h1 ref={heading} tabIndex={-1} className="break-words text-title">
            {title}
          </h1>
          {(name || page !== 'menu') && (
            <p className="break-words text-caption text-on-surface-variant">
              {[page !== 'menu' && restaurant, name].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
        <Button
          look="secondary"
          className="shrink-0"
          icon={<ConciergeBell aria-hidden className="size-5 shrink-0" />}
          onClick={() => setCalling(true)}
        >
          {open.some((c) => c.taken)
            ? 'Waiter is coming'
            : open.length > 0
              ? 'Waiter called'
              : 'Call waiter'}
        </Button>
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
          waiting={waiting > 0}
          onOrders={() => go('orders')}
          cart={theCart}
          paused={paused}
          change={change}
          onSent={() => go('orders')}
          onMenu={home}
        />
      )}
      {page === 'orders' && (
        <OrdersView
          orders={list}
          waitMinutes={state.data.service.waitMinutes}
          change={change}
          onMenu={home}
          onCart={() => go('cart')}
        />
      )}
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
