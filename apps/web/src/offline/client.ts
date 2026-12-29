import { createOfflineClient, type OfflineClient } from '@flicker/station/offline';

/** One for the whole app: every screen saves through it. */
export const offline: OfflineClient = createOfflineClient();

/** From vite.config.mjs. False in every other build, which then has no trace of this. */
declare const BROWSER_TEST: boolean;

declare global {
  interface Window {
    flickerQr?: Promise<typeof import('@flicker/station/qr')>;
    /** Only in the build that the browser test uses. */
    flickerOffline?: OfflineClient;
  }
}
if (BROWSER_TEST) {
  window.flickerOffline = offline;
  window.flickerQr = import('@flicker/station/qr');
}

// The records themselves survive a closed tab. The question makes sure that nobody clears the
// browser or puts the device away for a week while something is still only here.
window.addEventListener('beforeunload', (event) => {
  const { waiting, stuck } = offline.status();
  if (waiting + stuck > 0 && !reloading) event.preventDefault();
});

let reloading = false;
/** For a reload that the app does by itself, which must not stop at the question. */
export function reloadQuietly(): void {
  reloading = true;
  window.location.reload();
}

/** Keeps the app itself on the device. */
export function installServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  // Without it the app still works, only not from a cold start without internet.
  void navigator.serviceWorker.register('/service-worker.js').catch(() => undefined);
}
