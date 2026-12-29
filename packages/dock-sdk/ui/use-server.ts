import { useCallback, useEffect, useRef, useState } from 'react';
import { useDockLive, type DockLiveOptions } from './live';
import { callServer, ServerError } from './server';

export interface Loaded<T> {
  /** The last good answer, kept while asking again. */
  readonly data: T | undefined;
  readonly error: ServerError | undefined;
  /** Asks again. Pass `background` when no person asked for it. */
  readonly reload: (options?: { background?: boolean }) => void;
}

export interface UseServerOptions {
  /**
   * Reload in the background when this dock's records change or after a connection gap. Pass `true`
   * for all records of this dock, or `{ recordIds, settings }` to narrow further.
   */
  readonly live?: boolean | DockLiveOptions;
}

const FIRST_RETRY_MS = 2_000;
const LONGEST_RETRY_MS = 60_000;

/** Whether the same question may well be answered a little later. */
const passes = (error: ServerError) =>
  error.status === 0 || error.status === 429 || error.status >= 500;

/**
 * Loads what a screen shows. The app remounts its screens when someone else signs in, so nothing
 * loaded before a sign-in stays on the screen after it (L-108).
 */
export function useServer<T>(path: string, options?: UseServerOptions): Loaded<T> {
  const [result, setResult] = useState<{ path: string; data?: T; error?: ServerError }>({ path });
  const current = useRef<AbortController>(undefined);
  const busy = useRef(false);
  const askAgain = useRef(false);
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);
  const liveOptions: DockLiveOptions =
    typeof options?.live === 'object' ? options.live : { enabled: options?.live ?? false };
  const live = liveOptions.enabled ?? true;
  const retries = useRef(live);
  useEffect(() => {
    retries.current = live;
  }, [live]);

  const reload = useCallback(
    ({ background = false }: { background?: boolean } = {}) => {
      const load = (quietly: boolean, failures = 0) => {
        clearTimeout(retry.current);
        current.current?.abort();
        const abort = new AbortController();
        current.current = abort;
        busy.current = true;
        askAgain.current = false;
        callServer<T>(path, { background: quietly, signal: abort.signal }).then(
          (data) => {
            if (abort.signal.aborted) return;
            setResult({ path, data });
            busy.current = false;
            if (askAgain.current) load(true);
          },
          (error: unknown) => {
            if (abort.signal.aborted) return;
            const failure =
              error instanceof ServerError ? error : new ServerError('FAILED', 0, 'Failed');
            setResult((last) => ({ ...(last.path === path ? last : { path }), error: failure }));
            busy.current = false;
            // The notice that asked for this will not come twice, so a live screen tries again by
            // itself. Slower each time, because every request counts.
            if (!passes(failure)) {
              if (askAgain.current) load(true);
              return;
            }
            if (!retries.current) return;
            const longest = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(failures, 9));
            retry.current = setTimeout(
              () => load(true, failures + 1),
              longest * (0.5 + Math.random() / 2),
            );
          },
        );
      };
      load(background);
    },
    [path],
  );

  useEffect(() => {
    reload();
    return () => {
      clearTimeout(retry.current);
      current.current?.abort();
    };
  }, [reload]);

  useDockLive((update) => {
    // The answer under way may be from before this change, so ask once more after it. Starting over
    // each time would never finish while changes keep coming, and every request counts. After a gap
    // the request under way may be lost, so that one does start over.
    if (busy.current && update.kind !== 'reload') askAgain.current = true;
    else reload({ background: true });
  }, liveOptions);

  // An answer for another address is not this screen's answer.
  const ours = result.path === path ? result : undefined;
  return { data: ours?.data, error: ours?.error, reload };
}
