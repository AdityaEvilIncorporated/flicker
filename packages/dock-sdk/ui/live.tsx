import {
  BACKGROUND_HEADERS,
  connectLive,
  type LiveConnection,
  type LiveNotice,
  type LiveOptions,
} from '@flicker/station/live/client';
import type { LiveFeed } from './feed';
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';

// Runs in the browser. Nothing here may import server code.

export { BACKGROUND_HEADERS, connectLive, type LiveConnection, type LiveNotice, type LiveOptions };

/** Reconnects when the device is online again or its screen is looked at again. Returns the undo. */
export function keepConnected(live: LiveConnection): () => void {
  const online = () => live.retryNow();
  const seen = () => {
    if (document.visibilityState === 'visible') live.wake();
  };
  window.addEventListener('online', online);
  document.addEventListener('visibilitychange', seen);
  return () => {
    window.removeEventListener('online', online);
    document.removeEventListener('visibilitychange', seen);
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

/** The dock whose screen or part this is. Undefined in the app's own screens. */
export const useDockId = () => useContext(DockScopeContext);

export interface DockLiveOptions {
  /** Only reload when one of these record ids changes. Omit to listen to all of this dock's records. */
  readonly recordIds?: readonly string[];
  /** Never reload for these. For a notice that another part of the screen listens to. */
  readonly exceptIds?: readonly string[];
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

  const exceptKey = options?.exceptIds?.map((id) => id.toLowerCase()).join(',') ?? '';
  const exceptRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    exceptRef.current = new Set(exceptKey.split(','));
  }, [exceptKey]);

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
          const id = notice.recordId.toLowerCase();
          if ((allowed === undefined || allowed.has(id)) && !exceptRef.current.has(id)) {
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
