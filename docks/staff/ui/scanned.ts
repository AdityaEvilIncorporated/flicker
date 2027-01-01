import { useSyncExternalStore } from 'react';

/**
 * What somebody wants who scanned the code on the counter, or who pressed "Check in with your PIN"
 * above the names. They enter their PIN first, and locking clears the address, so it is kept here.
 * In memory only: a code is worth nothing after two minutes.
 */
export interface Wish {
  /** Null to check in on the device that stands in the restaurant. */
  readonly code: string | null;
  readonly at: number;
}

const WORTH_MS = 3 * 60_000;
const LINK = /^#\/d\/staff\/mine\/c\/([A-Za-z0-9_-]{44})$/;
const listeners = new Set<() => void>();
let wish: Wish | undefined;

/** The code in an address that was scanned, or in what a camera read. */
export function codeIn(text: string): string | undefined {
  const from = text.indexOf('#');
  return from < 0 ? undefined : LINK.exec(text.slice(from))?.[1];
}
export const codeLink = (code: string) => `${window.location.origin}/#/d/staff/mine/c/${code}`;

export function setWish(next: Wish | undefined): void {
  wish = next;
  for (const listener of listeners) listener();
}
export function readWish(): Wish | undefined {
  return wish && Date.now() - wish.at < WORTH_MS ? wish : undefined;
}
export const useWish = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => wish,
  );

function look() {
  const code = codeIn(window.location.hash);
  if (code !== undefined && code !== wish?.code) setWish({ code, at: Date.now() });
}
/** Called once when the app starts, before it draws anything or locks. */
export function rememberScans(): void {
  if (typeof window === 'undefined') return;
  look();
  // Before the app's own listener, which may lock and clear the address.
  window.addEventListener('hashchange', look, { capture: true });
}
