import { useCallback, useEffect, useRef, useState } from 'react';
import type { PublicMenu } from '../../client/public-menu';

/** A copy older than this is not worth showing. */
const COPY_MS = 24 * 60 * 60 * 1000;
/** Coming back to the page asks again only after this, to spare requests. */
const AGAIN_MS = 5 * 60 * 1000;
const WAIT_MS = 30_000;
/** Change the number whenever `PublicMenu` changes shape: an old copy would break the page. */
const PREFIX = 'menu:v1:';

interface Copy {
  readonly at: number;
  readonly menu: PublicMenu;
}

export interface MenuState {
  readonly menu: PublicMenu | undefined;
  /** When the menu shown was fetched. */
  readonly at: number;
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

/** Shows the saved copy at once, then what the server says now. */
export function usePublicMenu(code: string) {
  const [state, setState] = useState<MenuState>(() => {
    const copy = readCopy(code);
    return { menu: copy?.menu, at: copy?.at ?? 0, problem: undefined };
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
        setState({ menu: undefined, at: 0, problem: 'gone' });
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const menu = (await res.json()) as PublicMenu;
      if (!Array.isArray(menu.categories)) throw new Error('Not a menu');
      const at = Date.now();
      writeCopy(code, { at, menu });
      setState({ menu, at, problem: undefined });
    } catch {
      setState((was) => ({ ...was, problem: 'failed' }));
    } finally {
      clearTimeout(timer);
      asking.current = false;
    }
  }, [code]);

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
