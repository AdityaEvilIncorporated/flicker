import { useCallback, useEffect, useRef, useState } from 'react';
import type { PublicMenu } from '../../client/public-menu';

/** A copy older than this is not worth showing. */
const COPY_MS = 24 * 60 * 60 * 1000;
/** Coming back to the page asks again only after this, to spare requests. */
const AGAIN_MS = 5 * 60 * 1000;
const WAIT_MS = 30_000;
/** Change the number whenever `PublicMenu` changes shape: an old copy would break the page. */
const PREFIX = 'menu:v2:';

interface Copy {
  readonly at: number;
  readonly menu: PublicMenu;
}

export interface MenuState {
  readonly menu: PublicMenu | undefined;
  /** When the menu shown was fetched. */
  readonly at: number;
  /** The server has answered. Until then nothing that decides where an order goes is trusted. */
  readonly fresh: boolean;
  /** QR ordering takes table orders here. Unknown until it answers, and never from a copy. */
  readonly inApp: boolean | undefined;
  /** Takeaway orders are sent in the app. Unknown until it answers, and never from a copy. */
  readonly takeawayInApp: boolean | undefined;
  /** 'gone': the code opens nothing. 'failed': no answer, so what is shown is the saved copy. */
  readonly problem: 'gone' | 'failed' | undefined;
}

/** Kept under the code, so two restaurants' menus never mix. A phone may refuse storage. */
function readCopy(code: string): Copy | undefined {
  try {
    const found = JSON.parse(localStorage.getItem(PREFIX + code) ?? 'null') as Copy | null;
    if (found && Date.now() - found.at < COPY_MS && Array.isArray(found.menu.categories)) {
      return found;
    }
  } catch {
    // No copy.
  }
  return undefined;
}

function writeCopy(code: string, copy: Copy | undefined) {
  try {
    if (copy) localStorage.setItem(PREFIX + code, JSON.stringify(copy));
    else localStorage.removeItem(PREFIX + code);
  } catch {
    // No room, or not allowed. The page works without it.
  }
}

export const menuAddress = (code: string) => `/api/public/${encodeURIComponent(code)}/docks/menu`;

/**
 * Whether QR ordering takes table orders here, so that one meal is never offered twice. A server
 * without QR ordering, or with it off for this restaurant, says 404 or 403. It is asked by address:
 * no dock imports another.
 */
async function askInApp(code: string, signal: AbortSignal): Promise<boolean> {
  const res = await fetch(`/api/public/${encodeURIComponent(code)}/docks/qr/place`, { signal });
  if (res.status === 404 || res.status === 403) return false;
  if (!res.ok) throw new Error(String(res.status));
  const place = (await res.json()) as { whatsapp?: boolean };
  return place.whatsapp !== true;
}

/**
 * Whether takeaway orders are sent to the restaurant's own screens. A server without that feature,
 * or with it off, says 404 or 403.
 */
async function askTakeaway(code: string, signal: AbortSignal): Promise<boolean> {
  const res = await fetch(`/api/public/${encodeURIComponent(code)}/docks/orders/place`, { signal });
  if (res.status === 404 || res.status === 403) return false;
  if (!res.ok) throw new Error(String(res.status));
  return ((await res.json()) as { app?: boolean }).app === true;
}

/** Orders itself is off here, so nothing that was sent before can still be on its way in. */
export async function ordersAreOff(code: string): Promise<boolean> {
  try {
    const path = `/api/public/${encodeURIComponent(code)}/docks/orders/place`;
    const { status } = await fetch(path, { cache: 'no-store' });
    return status === 403 || status === 404;
  } catch {
    return false;
  }
}

/** Shows the saved copy at once, then what the server says now. */
export function usePublicMenu(code: string, atTable: boolean) {
  const [state, setState] = useState<MenuState>(() => {
    const copy = readCopy(code);
    return {
      menu: copy?.menu,
      at: copy?.at ?? 0,
      fresh: false,
      inApp: undefined,
      takeawayInApp: undefined,
      problem: undefined,
    };
  });
  const asked = useRef(0);
  const asking = useRef(false);

  const load = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    asked.current = Date.now();
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), WAIT_MS);
    try {
      const res = await fetch(menuAddress(code), { signal: stop.signal });
      // Unknown or replaced code, or the menu is switched off: the copy must go too.
      if (res.status === 404 || res.status === 403) {
        writeCopy(code, undefined);
        setState({
          menu: undefined,
          at: 0,
          fresh: false,
          inApp: undefined,
          takeawayInApp: undefined,
          problem: 'gone',
        });
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const menu = (await res.json()) as PublicMenu;
      if (!Array.isArray(menu.categories)) throw new Error('Not a menu');
      const inApp = atTable ? await askInApp(code, stop.signal) : undefined;
      const takeawayInApp = atTable
        ? undefined
        : menu.orders.takeawayInApp && (await askTakeaway(code, stop.signal));
      const at = Date.now();
      writeCopy(code, { at, menu });
      setState({ menu, at, fresh: true, inApp, takeawayInApp, problem: undefined });
    } catch {
      setState((was) => ({
        ...was,
        fresh: false,
        inApp: undefined,
        takeawayInApp: undefined,
        problem: 'failed',
      }));
    } finally {
      clearTimeout(timer);
      asking.current = false;
    }
  }, [code, atTable]);

  useEffect(() => {
    void load();
    const again = () => {
      if (document.visibilityState === 'visible' && Date.now() - asked.current > AGAIN_MS) {
        void load();
      }
    };
    const online = () => void load();
    document.addEventListener('visibilitychange', again);
    window.addEventListener('online', online);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('online', online);
    };
  }, [load]);

  return { ...state, reload: load };
}
