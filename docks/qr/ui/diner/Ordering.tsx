import {
  Button,
  cx,
  Empty,
  ErrorState,
  Loading,
  LookCover,
  LookLogo,
  PracticeNote,
} from '@flicker/ui';
import { ArrowLeft, CloudOff, ConciergeBell } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { waitingChange } from '../changes';
import { menuPhoto, money, problemText, underway, type Look } from './data';
import { CallSheet } from './CallSheet';
import { CartView } from './CartView';
import { MenuView } from './MenuView';
import { OffNote } from './OffNote';
import type { OfflineCode } from './OfflineCode';
import { OrdersView } from './OrdersView';
import { useTable } from './use-table';

type Page = 'menu' | 'cart' | 'orders' | 'code';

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

/**
 * The page that makes a code, fetched while there is internet: once it is gone, it cannot be.
 * Undefined until it is here.
 */
function useOfflineCode(weak: boolean) {
  const [view, setView] = useState<{ readonly Page: typeof OfflineCode }>();
  const missing = view === undefined;
  useEffect(() => {
    if (!missing || weak) return;
    import('./OfflineCode').then(
      (m) => setView({ Page: m.OfflineCode }),
      () => undefined,
    );
  }, [missing, weak]);
  return view?.Page;
}

export function Ordering({
  code,
  visitId,
  restaurant,
  look,
  placeName,
  onEnded,
}: {
  /** What is printed on the table. */
  code: string;
  visitId: string;
  restaurant: string;
  look: Look;
  /** Null for a table until the server has said which party this phone belongs to. */
  placeName: string | null;
  onEnded: () => void;
}) {
  const table = useTable(visitId, onEnded);
  const { menu, state, cart: theCart, change, emptyCart, weak, notice, clearNotice } = table;
  const Code = useOfflineCode(weak);
  const [note, setNote] = useState('');
  const [calling, setCalling] = useState(false);
  const { page: wanted, go, home } = usePage();
  const off = state.data?.service.off === true;
  // Nothing to show as a code: the dishes were sent, the page was loaded again without it, or staff
  // could not take it now.
  const page = wanted === 'code' && (!Code || off || !theCart?.items.length) ? 'cart' : wanted;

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

  const errors = [menu.error, state.error];
  const gone = errors.some((e) => e?.code === 'VISIT_ENDED');
  useEffect(() => {
    if (gone) onEnded();
  }, [gone, onEnded]);

  if (errors.some((e) => e?.status === 403)) {
    return (
      <Empty title="Ordering from here is not available">Please order with your waiter.</Empty>
    );
  }
  if (!menu.data || !state.data || !theCart) {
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
      <Loading shape="menu" />
    );
  }

  const list = state.data.orders;
  const name = theCart.placeName ?? placeName;
  const paused = state.data.service.paused;
  const open = state.data.calls.map((call) => ({
    ...call,
    mayCallAgain: call.againInSeconds === 0 || askAgain.includes(call.callId),
  }));
  const waiting = list.filter((o) => o.status === 'waiting').length;
  const asked = list.some((o) => waitingChange(o) !== undefined);
  const title = {
    menu: restaurant,
    cart: 'Table cart',
    orders: 'Your orders',
    code: 'Offline order QR',
  }[page];

  return (
    <div className="flex flex-col gap-4 pb-24">
      {page === 'menu' && look.coverId && <LookCover src={menuPhoto(code, look.coverId)} />}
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
            onClick={page === 'code' ? () => go('cart') : home}
            aria-label={page === 'code' ? 'Back to the cart' : 'Back to the menu'}
            className="grid size-touch shrink-0 place-items-center rounded"
          >
            <ArrowLeft aria-hidden className="size-5" />
          </button>
        )}
        {page === 'menu' && look.logoId && <LookLogo src={menuPhoto(code, look.logoId)} />}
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

      {state.data.practice && (
        <PracticeNote>Nothing you order here is made or charged.</PracticeNote>
      )}

      {weak && page !== 'code' && (
        <p
          role="alert"
          className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
        >
          <CloudOff aria-hidden className="size-5 shrink-0" />
          {Code && !off
            ? 'Weak internet. You can go on choosing, then show your waiter a code from the cart.'
            : 'No internet. Nothing can be sent from this phone now. Tell your waiter.'}
        </p>
      )}

      {notice && (
        <div role="alert" className="flex items-center gap-2 rounded-md border border-error p-3">
          <span className="min-w-0 grow break-words">{notice}</span>
          <Button look="quiet" onClick={clearNotice}>
            OK
          </Button>
        </div>
      )}

      {off && (
        <OffNote
          code={code}
          table={name}
          begun={list.some(underway)}
          inCart={page === 'cart' && theCart.items.length > 0}
          emptyCart={emptyCart}
        />
      )}

      {paused && !off && (
        <div
          role="status"
          className="rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
        >
          <p className="text-title">Ordering is paused right now</p>
          <p>You can still look at the menu, or call your waiter.</p>
        </div>
      )}

      {page !== 'orders' && page !== 'code' && list.length > 0 && (
        <button
          type="button"
          onClick={() => go('orders')}
          className={cx(
            'flex min-h-touch items-center justify-between gap-3 rounded-md border px-3 py-2 text-left',
            asked
              ? 'border-secondary bg-secondary-container text-on-secondary-container'
              : 'border-primary bg-primary-container text-on-primary-container',
          )}
        >
          <span aria-live="polite">
            {asked
              ? 'Your waiter changed your order. Please check'
              : waiting > 0
                ? 'Sent. Waiting for your waiter'
                : 'Your orders'}
          </span>
          <span className="text-label-lg">See</span>
        </button>
      )}

      {page === 'menu' && (
        <MenuView
          menu={menu.data}
          cart={theCart}
          canAdd={!paused && !off}
          add={(item) => change('/cart/items', 'POST', { item })}
        />
      )}
      {page === 'cart' && (
        <CartView
          waiting={waiting > 0}
          onOrders={() => go('orders')}
          cart={theCart}
          paused={paused}
          off={off}
          change={change}
          note={note}
          setNote={setNote}
          weak={weak}
          {...(Code && !off ? { onCode: () => go('code') } : {})}
          onSent={() => {
            setNote('');
            go('orders');
          }}
          onMenu={home}
        />
      )}
      {page === 'code' && Code && (
        <Code
          code={code}
          visitId={visitId}
          placeName={name}
          cart={theCart}
          note={note}
          weak={weak}
          onCart={() => go('cart')}
        />
      )}
      {page === 'orders' && (
        <OrdersView
          orders={list}
          waitMinutes={state.data.service.waitMinutes}
          change={change}
          onMenu={home}
          onCart={() => go('cart')}
          onCall={() => setCalling(true)}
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
