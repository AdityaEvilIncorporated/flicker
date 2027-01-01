/** A visit with the restaurant's code, so that the server can say when something changed. */
import {
  callServer,
  connectLive,
  createLiveFeed,
  keepConnected,
  ServerError,
  type LiveFeed,
} from '@flicker/dock-sdk/ui';
import { useEffect, useState } from 'react';

const RETRY_MS = 15_000;

export interface VisitState {
  readonly visitId: string | undefined;
  readonly restaurant: string;
  /** What has pages for guests here. */
  readonly docks: readonly string[];
  /** 'gone': the code opens nothing. 'off': switched off. 'failed': trying again. */
  readonly problem: 'gone' | 'off' | 'failed' | undefined;
  readonly feed: LiveFeed;
  /** The visit ran out, as after half a day on a TV: open the next one. */
  readonly renew: () => void;
}

export function useVisit(code: string): VisitState {
  const [feed] = useState(() => createLiveFeed());
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<{
    visitId?: string;
    restaurant: string;
    docks?: readonly string[];
    problem?: VisitState['problem'];
  }>({ restaurant: '' });

  useEffect(() => {
    const stop = new AbortController();
    let again: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      try {
        const signal = stop.signal;
        const { restaurant, docks = [] } = await callServer<{
          restaurant: string;
          docks?: readonly string[];
        }>(`/api/public/${encodeURIComponent(code)}/docks/orders/place`, { signal, quiet: true });
        const { visitId } = await callServer<{ visitId: string }>('/api/visits', {
          method: 'POST',
          body: { code },
          signal,
          quiet: true,
        });
        setOpened({ visitId, restaurant, docks });
      } catch (error) {
        if (stop.signal.aborted) return;
        const status = error instanceof ServerError ? error.status : 0;
        const problem = status === 404 ? 'gone' : status === 403 ? 'off' : 'failed';
        setOpened((was) => ({ ...was, problem }));
        if (problem === 'failed') again = setTimeout(() => setAttempt((n) => n + 1), RETRY_MS);
      }
    })();
    return () => {
      stop.abort();
      if (again) clearTimeout(again);
    };
  }, [code, attempt]);

  const { visitId } = opened;
  useEffect(() => {
    if (visitId === undefined) return;
    const live = connectLive({
      url: `/api/visits/${encodeURIComponent(visitId)}/live`,
      onReload: () => feed.emitReload(),
      onChange: (notices) => feed.emitChange(notices),
      onSignedOut: () => setAttempt((n) => n + 1),
    });
    const release = keepConnected(live);
    return () => {
      release();
      live.close();
    };
  }, [visitId, feed]);

  return {
    visitId,
    restaurant: opened.restaurant,
    docks: opened.docks ?? [],
    problem: opened.problem,
    feed,
    renew: () => setAttempt((n) => n + 1),
  };
}
