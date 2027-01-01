// Keeps the staff app on the device, so that it opens without the internet. Only the app's own
// files: requests to /api never pass through here, so no restaurant's data ends up in this cache.
export {};
declare const self: ServiceWorkerGlobalScope;
/** Filled in by vite.config.mjs. The worker changes with the files, so the browser notices. */
declare const APP_FILES: readonly string[];
declare const APP_VERSION: string;

const PREFIX = 'flicker-app-';
const CACHE = `${PREFIX}${APP_VERSION}`;
/** Not /index.html: Cloudflare Pages redirects that, and a redirected page may not be reused. */
const PAGE = '/';

self.addEventListener('install', (event) => {
  // All or nothing: a half-saved app would open as a blank page. `reload` skips the HTTP cache.
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(APP_FILES.map((path) => new Request(path, { cache: 'reload' })));
      // While a release spreads, a file that is not there yet can be answered with the first page.
      for (const path of APP_FILES) {
        const type = (await cache.match(path))?.headers.get('Content-Type') ?? '';
        if (path !== PAGE && type.startsWith('text/html')) throw new Error(`${path} is a page`);
      }
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

// A new version waits until every tab is closed, or until the app says that nobody is busy.
self.addEventListener('message', (event) => {
  if (event.data === 'use-new-version') void self.skipWaiting();
});

let turns = 0;
/**
 * Somebody loads the page again while a new version waits: it gets that one. Otherwise an owner,
 * whose own browser never locks, keeps the old version for as long as a tab is open. It happens
 * before there is a page, so nothing typed is lost and no record is touched. The empty answer loads
 * itself again, and by then the new version has taken over. After a few turns the old one opens.
 */
async function turnToNewVersion(
  // Not in every browser. Without it a new version waits, as it does under another tab.
  request: Request & { readonly isReloadNavigation?: boolean },
): Promise<Response | undefined> {
  const next = self.registration.waiting;
  if (!next || turns >= 5) return undefined;
  if (turns === 0) {
    // Another open tab would be left without its files.
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!request.isReloadNavigation || open.length > 1) return undefined;
  }
  turns += 1;
  next.postMessage('use-new-version');
  // Not the header `Refresh`: with a `#` in the address that loads nothing.
  return new Response('<!doctype html><script>location.reload()</script>', {
    headers: { 'Content-Type': 'text/html' },
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
  // The payment page has rules of its own for what it may load, so it always comes from the site.
  if (url.pathname === '/pay') return;
  const path = request.mode === 'navigate' ? PAGE : url.pathname;
  if (!APP_FILES.includes(path)) return;
  const saved = async () => (await (await caches.open(CACHE)).match(path)) ?? fetch(request);
  event.respondWith(
    request.mode === 'navigate'
      ? turnToNewVersion(request).then((turn) => turn ?? saved())
      : saved(),
  );
});
