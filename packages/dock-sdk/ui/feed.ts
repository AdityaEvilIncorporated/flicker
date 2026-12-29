import type { LiveNotice } from '@flicker/station/live/client';

// Runs in the browser. Nothing here may import server code.

export type LiveSignal =
  | { readonly kind: 'reload' }
  | { readonly kind: 'change'; readonly notices: readonly LiveNotice[] };

/** Shares one live connection across every screen and slot part on the page. */
export interface LiveFeed {
  subscribe(listener: (signal: LiveSignal) => void): () => void;
  emitReload(): void;
  emitChange(notices: readonly LiveNotice[]): void;
}

export function createLiveFeed(): LiveFeed {
  const listeners = new Set<(signal: LiveSignal) => void>();
  const emit = (signal: LiveSignal) => {
    for (const listener of [...listeners]) listener(signal);
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emitReload: () => emit({ kind: 'reload' }),
    emitChange: (notices) => {
      if (notices.length > 0) emit({ kind: 'change', notices });
    },
  };
}
