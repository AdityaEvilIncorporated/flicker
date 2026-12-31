import { callServer, connectLive, createLiveFeed, keepConnected } from '@flicker/dock-sdk/ui';
import { useEffect, useState } from 'react';

/** Opens a visit at a printed code, or carries on with the one this phone has there. */
export async function openVisit(code: string, signal?: AbortSignal): Promise<string> {
  const { visitId } = await callServer<{ visitId: string }>('/api/visits', {
    method: 'POST',
    body: { code },
    quiet: true,
    ...(signal ? { signal } : {}),
  });
  return visitId;
}

/** What is new for a visit. `listening`: ask for the data now, not before and again after. */
export function useVisitFeed(visitId: string | undefined, onEnded: () => void) {
  const [feed] = useState(() => createLiveFeed());
  const [listening, setListening] = useState(false);
  useEffect(() => {
    if (visitId === undefined) return;
    const live = connectLive({
      url: `/api/visits/${encodeURIComponent(visitId)}/live`,
      onReload: () => {
        feed.emitReload();
        setListening(true);
      },
      onChange: (notices) => feed.emitChange(notices),
      onSignedOut: onEnded,
    });
    const release = keepConnected(live);
    // Without a connection the page still works, only slower to change.
    const giveUp = setTimeout(() => setListening(true), 3000);
    return () => {
      clearTimeout(giveUp);
      release();
      live.close();
    };
  }, [visitId, feed, onEnded]);
  return { feed, listening };
}
