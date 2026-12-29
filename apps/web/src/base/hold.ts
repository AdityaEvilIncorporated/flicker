import { useSyncExternalStore } from 'react';

/**
 * Something is on the screen that is shown only once. Until it is let go, nothing may take it
 * away: no check of who is signed in, no notice from the server, no other address.
 */
let held = false;
const listeners = new Set<() => void>();

export const isHeld = () => held;

export function holdScreen(on: boolean): void {
  if (held === on) return;
  held = on;
  listeners.forEach((listener) => listener());
}

export function onHoldChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const useHeld = () => useSyncExternalStore(onHoldChange, isHeld);
