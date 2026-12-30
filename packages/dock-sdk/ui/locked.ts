// Runs in the browser. Nothing here may import server code.

/** What a dock gets for its board on a kitchen screen that is locked. Nobody is signed in there. */
export interface LockedProps {
  /** The restaurant, to recognise what was loaded before the lock. */
  readonly place: string | undefined;
  /**
   * Asks for a PIN. After it the dock's own screen opens, and `takeWish` gives it this wish: what the
   * person had tapped. The server checks their rights as always.
   */
  readonly ask: (wish?: unknown) => void;
  /** The dock has nothing to show after all, so the names are shown instead. */
  readonly gone: () => void;
}

/** A wish left longer than this is no longer what the person expects to happen. */
const FRESH_MS = 30_000;
let left: { dockId: string; wish: unknown; at: number } | undefined;

/** For the app, once the PIN was right. */
export function leaveWish(dockId: string, wish: unknown): void {
  left = wish === undefined ? undefined : { dockId, wish, at: Date.now() };
}

/** What was tapped on this dock's locked board before the PIN. Given once. */
export function takeWish(dockId: string): unknown {
  if (left?.dockId !== dockId) return undefined;
  const { wish, at } = left;
  left = undefined;
  return Date.now() - at < FRESH_MS ? wish : undefined;
}
