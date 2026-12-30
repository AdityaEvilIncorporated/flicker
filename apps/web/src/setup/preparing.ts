import { prepareWhile } from '@flicker/dock-sdk/ui';

/**
 * Whether this tab is setting up a restaurant whose request still waits. The server decides which
 * restaurant that is, and opens only what can be prepared.
 */
const KEY = 'flicker.preparing';
let on = false;
try {
  on = window.sessionStorage.getItem(KEY) !== null;
} catch {
  // A browser that keeps nothing forgets it with the next load, and the owner starts again.
}
prepareWhile(() => on);

function set(next: boolean) {
  on = next;
  try {
    if (next) window.sessionStorage.setItem(KEY, '1');
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // As above.
  }
}

export const isPreparing = () => on;
export const endSetup = () => set(false);
export function beginSetup() {
  set(true);
  window.location.hash = '#/setup';
}
/** Approved while a screen was open: the owner goes on where they are. */
export function approvedMeanwhile() {
  endSetup();
  // With any other address the list was showing, which now has one of its own.
  if (!/^#\/(d\/|setup\/|settings\/staff$)/.test(window.location.hash))
    window.location.hash = '#/setup';
}
/** Back to the request: it was answered, or the owner wants to look at it. */
export function toRequest() {
  endSetup();
  window.location.hash = '#signup';
}
