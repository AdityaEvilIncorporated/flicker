import { connectLive, createLiveFeed, type LiveFeed } from '@flicker/dock-sdk/ui';
import { useEffect, useRef, useState } from 'react';

const VISIT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Opens one visit-bound live connection for a diner's phone, shares it through `LiveFeed`, and
 * reports immediately when the visit ends.
 */
export function useVisitLive(
  visitId: string | undefined,
  onEnded?: () => void,
): { readonly feed: LiveFeed; readonly ended: boolean } {
  const [feed] = useState(() => createLiveFeed());
  const [endedVisit, setEndedVisit] = useState<string | undefined>(undefined);
  const onEndedRef = useRef(onEnded);

  useEffect(() => {
    onEndedRef.current = onEnded;
  });

  useEffect(() => {
    if (visitId === undefined || !VISIT_ID_RE.test(visitId)) return;
    const live = connectLive({
      url: `/api/visits/${encodeURIComponent(visitId.toLowerCase())}/live`,
      onReload: () => feed.emitReload(),
      onChange: (notices) => feed.emitChange(notices),
      onSignedOut: () => {
        setEndedVisit(visitId);
        onEndedRef.current?.();
      },
    });
    window.addEventListener('online', live.retryNow);
    return () => {
      window.removeEventListener('online', live.retryNow);
      live.close();
    };
  }, [visitId, feed]);

  return { feed, ended: visitId !== undefined && endedVisit === visitId };
}
