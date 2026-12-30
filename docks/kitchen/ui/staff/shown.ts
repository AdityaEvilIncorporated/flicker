import { useEffect, useSyncExternalStore } from 'react';

/** Whether a board is on the screen. It loads the tickets and sounds by itself. */
let boards = 0;
const listeners = new Set<() => void>();
const count = (by: number) => {
  boards += by;
  listeners.forEach((listener) => listener());
};

export function useBoardShown(): void {
  useEffect(() => {
    count(1);
    return () => count(-1);
  }, []);
}

export const useIsBoardShown = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => boards > 0,
  );
