/* global document, location, sessionStorage, performance, navigator, caches, fetch, setTimeout,
   addEventListener, HTMLScriptElement, HTMLLinkElement */
// Loads before the app, as /start.js. While a new version spreads, a page can ask for a file that is not
// there yet, and older releases let the browser keep the wrong answer for a year. So when a script or
// stylesheet of ours does not load, this fetches the files again past what the browser keeps, and opens
// the page once more. It never leaves an empty page. Plain and small, because nothing mends this one.
(() => {
  const KEY = 'flicker-start';
  const WAITS = [300, 2_000, 5_000, 10_000];
  let busy = false;

  const isOurs = (address) => address.startsWith(`${location.origin}/assets/`);

  /** How often it was tried just now. What happened some minutes ago does not count. */
  function tries(next) {
    try {
      if (next !== undefined) sessionStorage.setItem(KEY, JSON.stringify([next, Date.now()]));
      const [count, at] = JSON.parse(sessionStorage.getItem(KEY) ?? '[0,0]');
      return Date.now() - at < 120_000 ? count : 0;
    } catch {
      // Without a place to count it could load again for ever, so it asks at once.
      return WAITS.length;
    }
  }

  function say(words, button) {
    const box = document.createElement('div');
    box.setAttribute('role', 'status');
    box.style.cssText = 'padding:24px;font:16px/1.5 system-ui,sans-serif';
    box.textContent = words;
    if (button) {
      const again = document.createElement('button');
      again.textContent = button;
      again.style.cssText =
        'display:block;margin-top:16px;min-height:48px;padding:0 24px;font:inherit';
      again.onclick = () => {
        tries(0);
        location.reload();
      };
      box.append(again);
    }
    const show = () => {
      document.querySelector('#flicker-start')?.remove();
      box.id = 'flicker-start';
      document.body.prepend(box);
    };
    if (document.body) show();
    else addEventListener('DOMContentLoaded', show);
  }

  const fetchAgain = (files) =>
    Promise.allSettled(files.map((file) => fetch(file, { cache: 'reload' })));

  const loaded = () =>
    performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter(isOurs);

  /** The copy that the staff app keeps for working offline may be the broken one. Records stay. */
  async function dropSavedApp() {
    if (!navigator.serviceWorker?.controller) return;
    // Only when the site can be reached, else the saved copy is all there is.
    if (!(await fetch('/api/health', { cache: 'no-store' })).ok) return;
    for (const one of await navigator.serviceWorker.getRegistrations()) await one.unregister();
    for (const name of await caches.keys()) {
      if (name.startsWith('flicker-app-')) await caches.delete(name);
    }
  }

  async function startAgain(file) {
    if (busy) return;
    busy = true;
    const count = tries();
    const wait = WAITS[count];
    if (wait === undefined) {
      say('This page did not load. Check the internet, then try again.', 'Try again');
      return;
    }
    if (count > 0) say('Still loading. This takes a moment.');
    tries(count + 1);
    await new Promise((done) => setTimeout(done, wait));
    if (count > 1) await dropSavedApp().catch(() => undefined);
    await fetchAgain([...new Set([file, ...loaded()])]);
    location.reload();
  }

  addEventListener(
    'error',
    ({ target }) => {
      const file =
        target instanceof HTMLScriptElement
          ? target.src
          : target instanceof HTMLLinkElement && target.rel === 'stylesheet'
            ? target.href
            : '';
      if (isOurs(file)) void startAgain(file);
    },
    true,
  );

  // A screen that is fetched when first opened. Something may be half typed on this one, so the page
  // stays, and the next try finds the right file.
  addEventListener('vite:preloadError', () => void fetchAgain(loaded()));
})();
