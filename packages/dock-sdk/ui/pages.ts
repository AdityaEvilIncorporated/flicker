/**
 * The pages behind and ahead of this one, as the browser's own buttons go through them. The browser
 * does not tell, so each page gets its number in `history.state` and its address is kept here.
 */
const KEY = 'flicker.pages';
type State = { page?: number } | null;

function read(): string[] {
  try {
    return JSON.parse(window.sessionStorage.getItem(KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}
let pages: string[] | undefined;
let at = -1;

const numberOf = () => (window.history.state as State)?.page;
const plain = (hash: string) => (/^#?\/?$/.test(hash) ? '#/' : hash);

/** Call on every change of the address, before anything else hears of it. */
export function notePage(): void {
  const known = numberOf();
  if (pages === undefined) {
    pages = read();
    // Arrived from outside the app: how many pages lie between is not known, so the arrow does not
    // go back past here.
    if (known === undefined) {
      at = pages.length - 1;
      pages.fill('');
    }
  }
  if (known === undefined) {
    // A new page: what was ahead of the one before is gone.
    at += 1;
    pages = pages.slice(0, at);
    window.history.replaceState({ ...(window.history.state as object | null), page: at }, '');
  } else at = known;
  pages[at] = plain(window.location.hash);
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(pages));
  } catch {
    // After a reload the arrow then replaces the page instead of going back to it.
  }
}

/** Shows another page in place of this one: the back button does not come back here. */
export function replacePage(hash: string): void {
  window.history.replaceState(window.history.state, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/**
 * Shows another page in place of this one and of the pages of `base` before it, such as what follows
 * an order that was picked and sent: the back button does not come back to any of them. Wait for it
 * before showing a failure that belongs to the new page.
 */
export async function replaceSteps(base: string, hash: string): Promise<void> {
  const now = numberOf() ?? 0;
  let first = now;
  while (first > 0 && (pages?.[first - 1] === base || pages?.[first - 1]?.startsWith(`${base}/`))) {
    first -= 1;
  }
  if (first === now) {
    replacePage(hash);
    return;
  }
  await new Promise<void>((resolve) => {
    // Heard before the app hears of the new address, so the page in between is never drawn.
    const arrive = () => {
      clearTimeout(late);
      window.removeEventListener('popstate', arrive);
      replacePage(hash);
      resolve();
    };
    // The browser may have forgotten those pages. Then only this one is replaced.
    const late = setTimeout(arrive, 1000);
    window.addEventListener('popstate', arrive);
    window.history.go(first - now);
  });
}

/** Goes back to a page, through the browser's own history if the person was there. */
export function leaveTo(hash: string): void {
  const before = numberOf() ?? 0;
  const found = (pages ?? []).slice(0, before).lastIndexOf(plain(hash));
  if (found >= 0) window.history.go(found - before);
  else replacePage(hash);
}
