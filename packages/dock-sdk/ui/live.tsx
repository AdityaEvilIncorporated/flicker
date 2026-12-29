import {
  BACKGROUND_HEADERS,
  connectLive,
  type LiveConnection,
  type LiveNotice,
  type LiveOptions,
} from '@flicker/station/live/client';
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';

// Runs in the browser. Nothing here may import server code.

export { BACKGROUND_HEADERS, connectLive, type LiveConnection, type LiveNotice, type LiveOptions };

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

const LiveContext = createContext<LiveFeed | undefined>(undefined);
const DockScopeContext = createContext<string | undefined>(undefined);

/** Supplies the page's single live connection to all dock screens and slot parts beneath it. */
export const LiveProvider = LiveContext.Provider;

/**
 * Limits live hooks inside a dock screen or slot part strictly to that dock's own id. A dock
 * cannot subscribe to another dock's records or import another dock to listen to it.
 */
export function DockLiveScope({ dockId, children }: { dockId: string; children: ReactNode }) {
  return <DockScopeContext.Provider value={dockId}>{children}</DockScopeContext.Provider>;
}

export interface DockLiveOptions {
  /** Only reload when one of these record ids changes. Omit to listen to all of this dock's records. */
  readonly recordIds?: readonly string[];
  /** Also notify when this dock's settings change. */
  readonly settings?: boolean;
  /** Set to false to pause subscribing. Defaults to true. */
  readonly enabled?: boolean;
}

export type DockLiveUpdate =
  | { readonly kind: 'reload' }
  | { readonly kind: 'record'; readonly recordIds: readonly string[] }
  | { readonly kind: 'settings' };

/**
 * Listens for live updates belonging to the enclosing dock screen (or slot part). Always receives
 * `reload` after a connection gap so nothing missed while offline is lost.
 */
export function useDockLive(
  onUpdate: (update: DockLiveUpdate) => void,
  options?: DockLiveOptions,
): void {
  const feed = useContext(LiveContext);
  const dockId = useContext(DockScopeContext);
  const enabled = options?.enabled ?? true;
  const callbackRef = useRef(onUpdate);
  const settingsRef = useRef(options?.settings ?? false);
  const idsKey = options?.recordIds?.map((id) => id.toLowerCase()).join(',');
  const idsRef = useRef<ReadonlySet<string> | undefined>(undefined);

  useEffect(() => {
    callbackRef.current = onUpdate;
  });
  useEffect(() => {
    settingsRef.current = options?.settings ?? false;
  }, [options?.settings]);
  useEffect(() => {
    idsRef.current =
      idsKey === undefined ? undefined : new Set(idsKey === '' ? [] : idsKey.split(','));
  }, [idsKey]);

  useEffect(() => {
    if (!enabled || feed === undefined || dockId === undefined) return;
    return feed.subscribe((signal) => {
      if (signal.kind === 'reload') {
        callbackRef.current({ kind: 'reload' });
        return;
      }
      const allowed = idsRef.current;
      const recordIds: string[] = [];
      let settingsChanged = false;
      for (const notice of signal.notices) {
        if (notice.kind === 'record' && notice.dockId === dockId) {
          if (allowed === undefined || allowed.has(notice.recordId.toLowerCase())) {
            recordIds.push(notice.recordId);
          }
        } else if (notice.kind === 'settings' && notice.dockId === dockId && settingsRef.current) {
          settingsChanged = true;
        }
      }
      if (recordIds.length > 0) callbackRef.current({ kind: 'record', recordIds });
      if (settingsChanged) callbackRef.current({ kind: 'settings' });
    });
  }, [enabled, feed, dockId]);
}
