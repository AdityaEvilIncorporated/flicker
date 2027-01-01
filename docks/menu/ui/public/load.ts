import { connectLive, fetchPatiently, keepConnected } from '@flicker/dock-sdk/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PublicMenu } from '../../client/public-menu';

/** A copy older than this is not worth showing. */
const COPY_MS = 24 * 60 * 60 * 1000;
/** Coming back to the page asks again only after this, to spare requests. */
const AGAIN_MS = 5 * 60 * 1000;
const WAIT_MS = 30_000;
/** The menu is asked for once the live connection stands, so that no change falls between the two. */
const LIVE_FIRST_MS = 1500;
/** Phones do not all ask in the same moment when something changes. */
const SPREAD_MS = 800;
/** Change the number whenever `PublicMenu` changes shape: an old copy would break the page. */
const PREFIX = 'menu:v3:';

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
  /** A waiter can be called from this table's code. */
  readonly calls: boolean;
  /** Takeaway orders are sent in the app. Unknown until it answers, and never from a copy. */
  readonly takeawayInApp: boolean | undefined;
  /** 'gone': the code opens nothing. 'failed' and 'down', our server: no answer, so what is shown is the saved copy. */
  readonly problem: 'gone' | 'down' | 'failed' | undefined;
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

const visible = () => document.visibilityState === 'visible';

export const menuAddress = (code: string) => `/api/public/${encodeURIComponent(code)}/docks/menu`;

interface AtTable {
  readonly inApp: boolean;
  readonly calls: boolean;
}

/**
 * Whether QR ordering takes table orders here, so that one meal is never offered twice, and whether
 * a waiter can be called, which goes on when orders go to WhatsApp. A server without QR ordering, or
 * with it off for this restaurant, says 404 or 403. `off`: our team has
 * turned off ordering in the app. It is asked by address: no dock imports another.
 */
async function askTable(code: string, signal: AbortSignal): Promise<AtTable> {
  const res = await fetchPatiently(`/api/public/${encodeURIComponent(code)}/docks/qr/place`, {
    signal,
    cache: 'no-cache',
  });
  if (res.status === 404 || res.status === 403) return { inApp: false, calls: false };
  if (!res.ok) throw new Error(String(res.status));
  const place = (await res.json()) as {
    whatsapp?: boolean;
    calls?: boolean;
    off?: boolean;
    readOnly?: boolean;
  };
  return {
    inApp: place.whatsapp !== true && place.off !== true && place.readOnly !== true,
    calls: place.calls === true,
  };
}

/**
 * Whether takeaway orders are sent to the restaurant's own screens. A server without that feature,
 * or with it off, says 404 or 403.
 */
async function askTakeaway(code: string, signal: AbortSignal): Promise<boolean> {
  const res = await fetchPatiently(`/api/public/${encodeURIComponent(code)}/docks/orders/place`, {
    signal,
    cache: 'no-cache',
  });
  if (res.status === 404 || res.status === 403) return false;
  if (!res.ok) throw new Error(String(res.status));
  return ((await res.json()) as { app?: boolean }).app === true;
}

/** Orders itself is off here, so nothing that was sent before can still be on its way in. */
export async function ordersAreOff(code: string): Promise<boolean> {
  try {
    const path = `/api/public/${encodeURIComponent(code)}/docks/orders/place`;
    const { status } = await fetchPatiently(path, { cache: 'no-store' });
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
      calls: false,
      takeawayInApp: undefined,
      problem: undefined,
    };
  });
  const asked = useRef(0);
  const asking = useRef(false);
  /** Something changed while the page was asking, or while nobody looked at it. */
  const due = useRef(false);

  const gone = useRef(false);

  const ask = useCallback(async () => {
    asked.current = Date.now();
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), WAIT_MS);
    try {
      const res = await fetchPatiently(menuAddress(code), {
        signal: stop.signal,
        cache: 'no-cache',
      });
      // Unknown or replaced code, or the menu is switched off: the copy must go too.
      if (res.status === 404 || res.status === 403) {
        writeCopy(code, undefined);
        setState({
          menu: undefined,
          at: 0,
          fresh: false,
          inApp: undefined,
          calls: false,
          takeawayInApp: undefined,
          problem: 'gone',
        });
        gone.current = true;
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const menu = (await res.json()) as PublicMenu;
      if (!Array.isArray(menu.categories)) throw new Error('Not a menu');
      const table = atTable ? await askTable(code, stop.signal) : undefined;
      const takeawayInApp = atTable
        ? undefined
        : menu.orders.takeawayInApp && (await askTakeaway(code, stop.signal));
      const at = Date.now();
      writeCopy(code, { at, menu });
      setState({
        menu,
        at,
        fresh: true,
        inApp: table?.inApp,
        calls: table?.calls === true,
        takeawayInApp,
        problem: undefined,
      });
    } catch (error) {
      const down = error instanceof Error && /^5\d\d$/.test(error.message);
      setState((was) => ({
        ...was,
        fresh: false,
        inApp: undefined,
        takeawayInApp: undefined,
        problem: down ? 'down' : 'failed',
      }));
    } finally {
      clearTimeout(timer);
    }
  }, [code, atTable]);

  const load = useCallback(async () => {
    if (asking.current) return;
    asking.current = true;
    do {
      due.current = false;
      await ask();
      // What came in during that answer may be missing from it.
    } while (due.current && visible() && !gone.current);
    asking.current = false;
  }, [ask]);

  useEffect(() => {
    let connected = false;
    let spread: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      await load();
      // Nothing more to hear about a code that opens nothing.
      if (gone.current) live.close();
    };
    const live = connectLive({
      url: `/api/public/${encodeURIComponent(code)}/live`,
      onReload: () => {
        connected = true;
        due.current = true;
        if (visible()) void look();
      },
      onChange: () => {
        due.current = true;
        spread ??= setTimeout(() => {
          spread = undefined;
          // Unless an answer since then has it already.
          if (due.current && visible()) void look();
        }, Math.random() * SPREAD_MS);
      },
      // The code was replaced: the server says so to `load`.
      onSignedOut: () => void look(),
    });
    const release = keepConnected(live);
    // Without it the page still works, and asks as it is opened and looked at again.
    const first = setTimeout(() => {
      if (asked.current === 0) void look();
    }, LIVE_FIRST_MS);
    const again = () => {
      if (visible() && (due.current || Date.now() - asked.current > AGAIN_MS)) void look();
    };
    const online = () => {
      if (!connected) void look();
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('online', online);
    return () => {
      live.close();
      release();
      clearTimeout(first);
      clearTimeout(spread);
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('online', online);
    };
  }, [code, load]);

  return { ...state, reload: load };
}
