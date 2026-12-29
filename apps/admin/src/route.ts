import { useSyncExternalStore } from 'react';

const listen = (changed: () => void) => {
  window.addEventListener('hashchange', changed);
  return () => window.removeEventListener('hashchange', changed);
};

/** The page in the address after `#/`, in parts: `#/restaurants/<id>` is `['restaurants', id]`. */
export function useRoute(): string[] {
  const hash = useSyncExternalStore(listen, () => window.location.hash);
  return hash.replace(/^#\/?/, '').split('/').filter(Boolean);
}

export function goTo(path: string): void {
  window.location.hash = `#/${path}`;
}
