import { useEffect, useState } from 'react';
import { reloadQuietly } from '../offline/client';

/** The new version that has been fetched and waits, if there is one. */
export function useNewVersion(): ServiceWorker | undefined {
  const [waiting, setWaiting] = useState<ServiceWorker>();
  useEffect(() => {
    const workers = navigator.serviceWorker;
    if (!workers) return undefined;
    let current = true;
    const stop: (() => void)[] = [];
    void workers.getRegistration().then((registration) => {
      if (!current || !registration) return;
      // Without a controller this is the first install, not a new version.
      const look = () =>
        setWaiting(workers.controller ? (registration.waiting ?? undefined) : undefined);
      const found = () => {
        const next = registration.installing;
        next?.addEventListener('statechange', look);
        stop.push(() => next?.removeEventListener('statechange', look));
      };
      registration.addEventListener('updatefound', found);
      stop.push(() => registration.removeEventListener('updatefound', found));
      found();
      look();
      void registration.update().catch(() => undefined);
    });
    return () => {
      current = false;
      for (const end of stop) end();
    };
  }, []);
  return waiting;
}

export function takeNewVersion(worker: ServiceWorker): void {
  // Quietly: staying on the old page would leave it without its files.
  navigator.serviceWorker.addEventListener('controllerchange', reloadQuietly, { once: true });
  worker.postMessage('use-new-version');
}
