import { callServer, isNoAnswer, mayPass, ServerError, useServer } from '@flicker/dock-sdk/ui';
import type { ChosenItem } from '@flicker/schemas';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MENU_NOTICE } from '../../menu-notice';
import type { Cart, DinerMenu, DinerState } from './data';
import { problemText, reasonOf, underway } from './data';
import {
  addEdit,
  isCartItemPath,
  keepEdits,
  lateText,
  readEdits,
  withEdits,
  type CartMethod,
  type Edits,
} from './offline-cart';

/** After this long without an answer, the phone goes on by itself. */
const PATIENCE_MS = 10_000;
const TRY_AGAIN_MS = 15_000;
/** An upload changes hundreds of dishes one after another, and a visit has 120 requests a minute. */
const MENU_EVERY_MS = 10_000;

/** Answers can arrive out of order. The one held is kept only while it is the newer of one cart. */
function newerCart(answer: Cart, held: Cart): Cart {
  const same = answer.cartId === held.cartId || answer.cartId === null;
  return same && held.version > answer.version ? held : answer;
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

/** Not an answer of this server that says no, such as that Menu is off. */
const unheard = (error: unknown) =>
  isNoAnswer(error) && ['OFFLINE', 'FAILED'].includes((error as ServerError).code);

/** The menu, the shared cart and the orders of a table, and how to change them. */
export function useTable(visitId: string, onEnded: () => void) {
  const base = `/api/visits/${encodeURIComponent(visitId)}/docks/qr`;
  const menu = useServer<DinerMenu>(`${base}/menu`, {
    live: { recordIds: [MENU_NOTICE] },
    liveEveryMs: MENU_EVERY_MS,
  });
  const state = useServer<DinerState>(`${base}/state`, { live: { exceptIds: [MENU_NOTICE] } });
  const online = useOnline();
  const [noAnswer, setNoAnswer] = useState(false);
  /** What went wrong with a change made without internet, once it was sent. */
  const [notice, setNotice] = useState<string>();
  // A change to the cart answers with the cart. It is shown until the server shows one as new, so
  // that "Send" never goes out with the cart as it was before the last change.
  const [changed, setChanged] = useState<Cart>();
  const lateLook = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    clearTimeout(lateLook.current);
  }, [state.data]);
  useEffect(() => () => clearTimeout(lateLook.current), []);

  // The ref is what counts: two taps can come before the screen is drawn again.
  const [edits, showEdits] = useState<Edits>(() => readEdits(visitId));
  const waiting = useRef(edits);
  const setEdits = useCallback(
    (next: Edits) => {
      waiting.current = next;
      keepEdits(visitId, next);
      showEdits(next);
    },
    [visitId],
  );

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

  /** One call that changes something. Fails with a `ServerError`. */
  const send = useCallback(
    async (path: string, method: CartMethod, body?: unknown, recordId?: string) => {
      const call = (to: string, how: CartMethod, what: unknown) =>
        callServer<{ cart?: Cart }>(`${base}${to}`, {
          method: how,
          quiet: true,
          timeoutMs: PATIENCE_MS,
          ...(what === undefined ? {} : { body: what }),
          ...(recordId === undefined ? {} : { recordId }),
        });
      let answer;
      try {
        answer = await call(path, method, body);
      } catch (error) {
        if (reasonOf(error) !== 'line_differs') throw error;
        // The first try did arrive. The dish is changed to what the diner now wants.
        const { lineId, variantId, choices, amount, note } = (body as { item: ChosenItem }).item;
        const what = { variantId, choices, amount, note };
        answer = await call(`/cart/items/${lineId}`, 'PATCH', what);
      }
      const next = answer.cart;
      if (next) setChanged((last) => (last ? newerCart(next, last) : next));
      setNoAnswer(false);
    },
    [base],
  );

  const theCart = state.data && (changed ? newerCart(state.data.cart, changed) : state.data.cart);
  const cart = theCart && menu.data && withEdits(theCart, edits, menu.data);
  const shown = useRef(cart);
  useEffect(() => {
    shown.current = cart;
  });

  /** A change to the cart or an order. Says what went wrong. */
  const change = useCallback(
    async (
      path: string,
      method: CartMethod,
      body?: unknown,
      recordId?: string,
    ): Promise<string | undefined> => {
      const later = isCartItemPath(path);
      const keep = () => {
        if (shown.current) setEdits(addEdit(waiting.current, shown.current, path, method, body));
        return undefined;
      };
      // Behind those that wait already, or an older one would undo this one.
      if (later && (!navigator.onLine || waiting.current.length > 0)) return keep();
      if (path === '/cart/send' && waiting.current.length > 0) {
        return 'Your last changes are still being sent. Try again in a moment.';
      }
      try {
        await send(path, method, body, recordId);
        // The notice of this change brings the new state. Look only if none comes.
        clearTimeout(lateLook.current);
        if (path === '/cart/send' || path.startsWith('/orders/')) reloadState({ background: true });
        else lateLook.current = setTimeout(() => reloadState({ background: true }), 4000);
        return undefined;
      } catch (error) {
        if (unheard(error)) setNoAnswer(true);
        if (unheard(error) && later) return keep();
        if (error instanceof ServerError && error.code === 'VISIT_ENDED') onEnded();
        if (error instanceof ServerError && error.code === 'ITEMS_REFUSED') {
          reloadMenu({ background: true });
        }
        reloadState({ background: true });
        return problemText(error);
      }
    },
    [send, setEdits, onEnded, reloadMenu, reloadState],
  );

  const nameOf = useRef<(itemId: string) => string>(() => 'A dish');
  useEffect(() => {
    nameOf.current = (itemId) =>
      menu.data?.categories.flatMap((c) => c.items).find((i) => i.itemId === itemId)?.name ??
      'A dish';
  });

  // Sends what was done without internet, one after the other, as soon as there is some.
  const sending = useRef(false);
  const flush = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    let failed = false;
    try {
      for (let next = waiting.current[0]; next !== undefined; next = waiting.current[0]) {
        const { lineId, item } = next;
        try {
          if (item === null) await send(`/cart/items/${lineId}`, 'DELETE');
          else await send('/cart/items', 'POST', { item });
        } catch (error) {
          if (!(error instanceof ServerError)) throw error;
          if (error.code === 'VISIT_ENDED') return onEnded();
          if (mayPass(error)) {
            if (unheard(error)) setNoAnswer(true);
            failed = true;
            break;
          }
          const told = lateText(error, item, nameOf.current);
          // Several may come too late at once, and each has to be seen.
          if (told) setNotice((before) => (before ? `${before} ${told}` : told));
          if (error.code === 'ITEMS_REFUSED') reloadMenu({ background: true });
        }
        // Changed again in the meantime: then the newer one still has to go.
        const sent = next;
        setEdits(waiting.current.filter((e) => e !== sent));
      }
    } finally {
      sending.current = false;
    }
    if (!failed) reloadState({ background: true });
  }, [send, setEdits, onEnded, reloadMenu, reloadState]);

  /**
   * Before the same meal is ordered on WhatsApp: asks again whether that is still right, and empties
   * the cart. If it is not, the new state shows why, and the cart is left as it is.
   */
  const emptyCart = useCallback(async (): Promise<{ empty: boolean; problem?: string }> => {
    try {
      // The server must know every dish to leave it out, if a waiter scanned it from this phone.
      await flush();
      if (waiting.current.length > 0) {
        return {
          empty: false,
          problem: 'Your last changes are still being sent. Try again in a moment.',
        };
      }
      // A dish that an answer still under way adds in between goes too.
      for (let look = 0; look < 3; look++) {
        const {
          service,
          orders,
          cart: now,
        } = await callServer<DinerState>(`${base}/state`, {
          quiet: true,
          timeoutMs: PATIENCE_MS,
        });
        if (!service.off || orders.some(underway)) {
          reloadState({ background: true });
          return { empty: false };
        }
        if (now.items.length === 0) return { empty: true };
        for (const { lineId } of now.items) {
          try {
            await send(`/cart/items/${lineId}`, 'DELETE');
          } catch (error) {
            // Removed on another phone: the next look says so.
            if (!(error instanceof ServerError) || mayPass(error)) throw error;
          }
        }
      }
      return { empty: false, problem: 'The cart changed just now. Check it, then try again.' };
    } catch (error) {
      if (error instanceof ServerError && error.code === 'VISIT_ENDED') onEnded();
      reloadState({ background: true });
      return { empty: false, problem: problemText(error) };
    }
  }, [base, send, flush, onEnded, reloadState]);

  const pending = edits.length > 0;
  const lastHeard = state.loadedAt;
  useEffect(() => {
    if (!pending || !online) return undefined;
    void flush();
    const again = setInterval(() => void flush(), TRY_AGAIN_MS);
    return () => clearInterval(again);
  }, [pending, online, lastHeard, flush]);

  return {
    menu,
    state,
    cart,
    change,
    emptyCart,
    /** Nothing gets through now, as far as this phone can tell. */
    weak: !online || noAnswer || (state.error !== undefined && unheard(state.error)),
    notice,
    clearNotice: useCallback(() => setNotice(undefined), []),
  };
}
