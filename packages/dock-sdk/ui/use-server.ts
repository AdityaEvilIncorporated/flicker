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

/**
 * Loads what a screen shows. The app remounts its screens when someone else signs in, so nothing
 * loaded before a sign-in stays on the screen after it (L-108).
 */
export function useServer<T>(path: string, options?: UseServerOptions): Loaded<T> {
  const [result, setResult] = useState<{ path: string; data?: T; error?: ServerError }>({ path });
  const current = useRef<AbortController>(undefined);

  const reload = useCallback(
    ({ background = false }: { background?: boolean } = {}) => {
      current.current?.abort();
      const abort = new AbortController();
      current.current = abort;
      callServer<T>(path, { background, signal: abort.signal }).then(
        (data) => {
          if (!abort.signal.aborted) setResult({ path, data });
        },
        (error: unknown) => {
          if (abort.signal.aborted) return;
          const failure =
            error instanceof ServerError ? error : new ServerError('FAILED', 0, 'Failed');
          setResult((last) => ({ ...(last.path === path ? last : { path }), error: failure }));
        },
      );
    },
    [path],
  );

  useEffect(() => {
    reload();
    return () => current.current?.abort();
  }, [reload]);

  const liveEnabled = options?.live !== undefined && options.live !== false;
  const liveOptions: DockLiveOptions =
    typeof options?.live === 'object'
      ? { ...options.live, enabled: liveEnabled }
      : { enabled: liveEnabled };
  useDockLive(() => {
    reload({ background: true });
  }, liveOptions);

  // An answer for another address is not this screen's answer.
  const ours = result.path === path ? result : undefined;
  return { data: ours?.data, error: ours?.error, reload };
}
