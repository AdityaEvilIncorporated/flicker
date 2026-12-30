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
    caches
      .open(CACHE)
      .then((cache) =>
        cache.addAll(APP_FILES.map((path) => new Request(path, { cache: 'reload' }))),
      ),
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

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
  // The payment page has rules of its own for what it may load, so it always comes from the site.
  if (url.pathname === '/pay') return;
  const path = request.mode === 'navigate' ? PAGE : url.pathname;
  if (!APP_FILES.includes(path)) return;
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(path))
      .then((saved) => saved ?? fetch(request)),
  );
});
