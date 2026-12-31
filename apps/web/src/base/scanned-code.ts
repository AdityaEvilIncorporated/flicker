/**
 * The code that a new phone scanned from the owner's screen. It comes after the `#`, which browsers
 * never send, and leaves the address at once, so that it is not kept with the pages visited.
 */
export const JOIN_HASH = '#add';
const WITH_CODE = `${JOIN_HASH}/`;

export interface ScannedCode {
  readonly code: string;
  /** The new device's id: the same for every try with this code, so that it is added once. */
  readonly id: string;
}

let scanned: ScannedCode | undefined;
const listeners = new Set<() => void>();

export const scannedCode = () => scanned;

export function onScannedCode(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const joinAddress = (code: string) =>
  `${window.location.origin}${window.location.pathname}${WITH_CODE}${code}`;

/** Call it before anything else reads the address. */
export function keepScannedCode(): void {
  const { hash, pathname, search } = window.location;
  if (!hash.startsWith(WITH_CODE)) return;
  const code = hash.slice(WITH_CODE.length);
  if (scanned?.code !== code) scanned = { code, id: crypto.randomUUID() };
  window.history.replaceState(window.history.state, '', pathname + search + JOIN_HASH);
  listeners.forEach((listener) => listener());
}
