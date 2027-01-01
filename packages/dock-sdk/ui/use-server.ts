import { useCallback, useEffect, useRef, useState } from 'react';
import { useWholeDevice } from './device';
import { useDockLive, type DockLiveOptions } from './live';
import { callServer, isNoAnswer, mayPass, ServerError } from './server';

export interface Loaded<T> {
  /** The last good answer, kept while asking again. */
  readonly data: T | undefined;
  readonly error: ServerError | undefined;
  /** When `data` was asked for, by this device's clock. Say how old it is while there is no internet. */
  readonly loadedAt: number | undefined;
  /** Asks again. Pass `background` when no person asked for it. */
  readonly reload: (options?: { background?: boolean }) => void;
}

export interface UseServerOptions {
  /**
   * Reload in the background when this dock's records change or after a connection gap. Pass `true`
   * for all records of this dock, or `{ recordIds, settings }` to narrow further.
   */
  readonly live?: boolean | DockLiveOptions;
  /**
   * Changes that come one after another reload at most once in this time: the first at once, and one
   * more after the last. Left out, `LIVE_EVERY_MS`. Longer for a screen many people have open, about
   * records that change in bulk.
   */
  readonly liveEveryMs?: number;
  /**
   * Keep the last answer on this device, for this person alone, and show it when the server does not
   * answer. For the few addresses a screen cannot do without: not for one that has an id in it.
   */
  readonly keep?: boolean;
}

/**
 * A busy restaurant changes something many times a second, and each screen makes several requests for
 * it. Without a pause one till would use up what it may ask in a minute, and the next thing its
 * person does would be refused.
 */
const LIVE_EVERY_MS = 2_000;

/** A slow connection: show what was kept, and go on asking. */
const PATIENCE_MS = 2_500;

const FIRST_RETRY_MS = 2_000;
const LONGEST_RETRY_MS = 60_000;

/**
 * Loads what a screen shows. The app remounts its screens when someone else signs in, so nothing
 * loaded before a sign-in stays on the screen after it (L-108).
 */
export function useServer<T>(path: string, options?: UseServerOptions): Loaded<T> {
  const [result, setResult] = useState<{
    path: string;
    data?: T;
    loadedAt?: number;
    error?: ServerError;
  }>({ path });
  const device = useWholeDevice();
  const store = options?.keep === true ? device : undefined;
  const current = useRef<AbortController>(undefined);
  const busy = useRef(false);
  const askAgain = useRef(false);
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);
  const liveOptions: DockLiveOptions =
    typeof options?.live === 'object' ? options.live : { enabled: options?.live ?? false };
  const live = liveOptions.enabled ?? true;
  const everyMs = options?.liveEveryMs ?? LIVE_EVERY_MS;
  const lastLive = useRef(-Infinity);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  const retries = useRef(live);
  useEffect(() => {
    retries.current = live;
  }, [live]);

  const changed = useRef<() => void>(() => undefined);
  const reload = useCallback(
    ({ background = false }: { background?: boolean } = {}) => {
      const load = (quietly: boolean, failures = 0) => {
        clearTimeout(retry.current);
        // Whatever was to be asked for later is in this answer.
        clearTimeout(later.current);
        current.current?.abort();
        const abort = new AbortController();
        current.current = abort;
        busy.current = true;
        askAgain.current = false;
        const askedAt = Date.now();
        const showKept = () =>
          store?.kept<T>(path).then(
            (kept) => {
              if (abort.signal.aborted || kept?.value === undefined) return;
              const { value: data, savedAt: loadedAt } = kept;
              setResult((last) =>
                last.path === path && last.data !== undefined
                  ? last
                  : { ...(last.path === path ? last : { path }), data, loadedAt },
              );
            },
            () => undefined,
          );
        const slow = setTimeout(() => void showKept(), PATIENCE_MS);
        abort.signal.addEventListener('abort', () => clearTimeout(slow));
        callServer<T>(path, { background: quietly, signal: abort.signal }).then(
          (data) => {
            clearTimeout(slow);
            if (abort.signal.aborted) return;
            setResult({ path, data, loadedAt: askedAt });
            busy.current = false;
            // A device that cannot keep it, such as a full one, still shows it now.
            void store?.keep(path, data, askedAt).catch(() => undefined);
            if (askAgain.current) changed.current();
          },
          async (error: unknown) => {
            clearTimeout(slow);
            if (abort.signal.aborted) return;
            const failure =
              error instanceof ServerError ? error : new ServerError('FAILED', 0, 'Failed');
            if (isNoAnswer(failure)) await showKept();
            // Refused: what was kept is not theirs to see any more.
            else if (failure.status === 403) {
              void store?.keep(path, undefined, askedAt).catch(() => undefined);
            }
            if (abort.signal.aborted) return;
            setResult((last) => ({ ...(last.path === path ? last : { path }), error: failure }));
            busy.current = false;
            // The notice that asked for this will not come twice, so a live screen tries again by
            // itself. Slower each time, because every request counts.
            if (!mayPass(failure)) {
              if (askAgain.current) changed.current();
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
    [path, store],
  );

  useEffect(() => {
    reload();
    return () => {
      clearTimeout(retry.current);
      clearTimeout(later.current);
      current.current?.abort();
    };
  }, [reload]);

  useEffect(() => {
    changed.current = () => {
      const now = Date.now();
      // Never longer than that, also when the device's clock was set back.
      const wait = Math.min(everyMs, lastLive.current + everyMs - now);
      clearTimeout(later.current);
      if (wait > 0) later.current = setTimeout(() => changed.current(), wait);
      else {
        lastLive.current = now;
        reload({ background: true });
      }
    };
  }, [everyMs, reload]);

  useDockLive((update) => {
    // The answer under way may be from before this change, so ask once more after it. Starting over
    // each time would never finish while changes keep coming, and every request counts. After a gap
    // the request under way may be lost, so that one does start over.
    if (busy.current && update.kind !== 'reload') askAgain.current = true;
    else if (update.kind === 'reload') reload({ background: true });
    else changed.current();
  }, liveOptions);

  // An answer for another address is not this screen's answer.
  const ours = result.path === path ? result : undefined;
  return { data: ours?.data, error: ours?.error, loadedAt: ours?.loadedAt, reload };
}

/**
 * What a `keep` screen loaded last from this address, without asking the server. Null when there is
 * nothing, undefined while reading.
 */
export function useKept<T>(
  path: string,
): { readonly data: T; readonly loadedAt: number } | null | undefined {
  const device = useWholeDevice();
  const [found, setFound] = useState<{
    path: string;
    kept: { data: T; loadedAt: number } | null;
  }>();
  useEffect(() => {
    if (!device) return undefined;
    let gone = false;
    device.kept<T>(path).then(
      (kept) => {
        if (gone) return;
        const value = kept?.value;
        setFound({
          path,
          kept: value === undefined ? null : { data: value, loadedAt: kept?.savedAt ?? 0 },
        });
      },
      () => !gone && setFound({ path, kept: null }),
    );
    return () => void (gone = true);
  }, [device, path]);
  if (!device) return null;
  return found?.path === path ? found.kept : undefined;
}

/**
 * Puts what the server just answered to a change into what was kept from this address, so that it is
 * there without internet too, and without asking for the whole of it again. It stays as old as it was.
 */
export function useKeptChange<T>(path: string): (change: (now: T) => T) => Promise<void> {
  const device = useWholeDevice();
  return useCallback(
    async (change) => {
      try {
        const kept = await device?.kept<T>(path);
        if (kept?.value !== undefined) await device?.keep(path, change(kept.value), kept.savedAt);
      } catch {
        // Only a copy: the next answer replaces it.
      }
    },
    [device, path],
  );
}

/**
 * Loads what a screen will need next in the background and keeps it, so that it is there when the
 * internet goes. An address asked for less than `maxAgeMs` ago is left alone: every request counts.
 */
export function useKeepReady(paths: readonly string[], maxAgeMs: number): void {
  const device = useWholeDevice();
  const key = paths.join('\n');
  useEffect(() => {
    if (!device || key === '') return undefined;
    const abort = new AbortController();
    const load = async () => {
      for (const path of key.split('\n')) {
        const kept = await device.kept(path);
        if (kept?.value !== undefined && Date.now() - kept.savedAt < maxAgeMs) continue;
        if (abort.signal.aborted || !navigator.onLine) return;
        const { signal } = abort;
        const askedAt = Date.now();
        const answer = await callServer(path, { background: true, quiet: true, signal });
        await device.keep(path, answer, askedAt);
      }
    };
    void load().catch(() => undefined);
    return () => abort.abort();
  }, [device, key, maxAgeMs]);
}
