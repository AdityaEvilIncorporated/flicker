import { callServer, ServerError, useDockLive, useServer } from '@flicker/dock-sdk/ui';
import { useToast } from '@flicker/ui';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { KITCHEN_PATH, type TicketPage } from './model';

function subscribeOnline(changed: () => void) {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
}
export const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine);

const RETRY_MS = 5_000;

export interface Tickets {
  data: (TicketPage & { skew: number; loadedAt: number }) | undefined;
  error: ServerError | undefined;
  reload: (background?: boolean) => void;
}

/**
 * A list of tickets, as many pages of it as asked for. Loaded again when the kitchen changes, after a
 * gap in the connection and when the screen is looked at again.
 */
export function useTickets(path: string, pages = 20, limit = 100): Tickets {
  const [result, setResult] = useState<{
    key: string;
    data?: Tickets['data'];
    error?: ServerError | undefined;
  }>({ key: '' });
  const key = `${path} ${pages}`;
  const run = useRef<{ busy: boolean; again: boolean; abort?: AbortController; retry?: number }>({
    busy: false,
    again: false,
  });

  const reload = useCallback(
    (background = true) => {
      const state = run.current;
      window.clearTimeout(state.retry);
      state.abort?.abort();
      const abort = new AbortController();
      state.abort = abort;
      state.busy = true;
      state.again = false;
      const join = path.includes('?') ? '&' : '?';
      const load = async () => {
        let after: string | null = null;
        let whole: TicketPage | undefined;
        for (let n = 0; n < pages; n += 1) {
          const page: TicketPage = await callServer<TicketPage>(
            `${path}${join}limit=${limit}${after === null ? '' : `&after=${after}`}`,
            { background: background || n > 0, signal: abort.signal },
          );
          whole = whole
            ? { ...page, tickets: [...whole.tickets, ...page.tickets] }
            : { ...page, tickets: [...page.tickets] };
          after = page.next;
          if (after === null) break;
        }
        return whole as TicketPage;
      };
      load().then(
        (data) => {
          if (abort.signal.aborted) return;
          state.busy = false;
          const loadedAt = Date.now();
          setResult({ key, data: { ...data, skew: Date.parse(data.now) - loadedAt, loadedAt } });
          if (state.again) reload();
        },
        (error: unknown) => {
          if (abort.signal.aborted) return;
          state.busy = false;
          const failure =
            error instanceof ServerError ? error : new ServerError('FAILED', 0, 'Failed');
          setResult((last) => ({ ...(last.key === key ? last : { key }), error: failure }));
          // The notice that asked for this does not come twice.
          state.retry = window.setTimeout(() => reload(), RETRY_MS * (1 + Math.random()));
        },
      );
    },
    [path, pages, limit, key],
  );

  useEffect(() => {
    const state = run.current;
    reload(false);
    const again = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('online', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('online', again);
      window.clearTimeout(state.retry);
      state.abort?.abort();
    };
  }, [reload]);

  useDockLive((update) => {
    if (run.current.busy && update.kind !== 'reload') run.current.again = true;
    else reload();
  });

  // "Show more" keeps what is shown while the longer list comes.
  const ours = result.key.split(' ')[0] === path ? result : undefined;
  return { data: ours?.data, error: ours?.error, reload };
}

/** The time by the server's clock, moving on by itself. */
export function useNow(skew = 0): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, []);
  return Math.max(now, Date.now()) + skew;
}

interface Who {
  staff?: { role: string };
}

/** What this person may do. The server checks each change again. */
export function useRights() {
  const { data, error, reload } = useServer<Who>('/api/staff-session');
  const role = data && (data.staff?.role ?? 'owner');
  // Without this answer there are no buttons, so it is asked until it comes.
  useEffect(() => {
    if (!error || data) return;
    const timer = setTimeout(() => reload({ background: true }), RETRY_MS);
    return () => clearTimeout(timer);
  }, [error, data, reload]);
  return {
    known: role !== undefined,
    error,
    reload,
    cook: role === 'owner' || role === 'manager' || role === 'kitchen',
    takesOrders: role !== undefined && role !== 'kitchen',
    manages: role === 'owner' || role === 'manager',
    marksStock: role !== undefined && role !== 'cashier',
  };
}

const REFUSALS: Record<string, string> = {
  moved_by_someone: 'Someone else changed this first. Check it and tap again.',
  held: 'This course is on hold. Start the course first.',
  station_gone: 'That station was removed.',
  already_started: 'Cooking has started, so this course cannot be held.',
  finished: 'This is already served or cancelled.',
  name_taken: 'Another station has that name.',
  needs_an_output: 'Turn on at least one of screen, slip or voice.',
  too_many_stations: 'There is no room for more stations.',
  main_station: 'The main station cannot be removed.',
  station_busy: 'Finish the open tickets at this station first.',
  nothing_to_tell: 'Someone has already told the kitchen.',
  not_cancelled: 'Nothing was cancelled here.',
  not_typed_here: 'Change this where the order was taken.',
  not_available: 'Menu is off, so nothing can be marked sold out here.',
  id_used: 'This was already sent. Check the board.',
};

export function problemText(error: unknown): string {
  if (!(error instanceof ServerError)) return 'That could not be saved.';
  const refusal = (error.body as { refusal?: { reason: string; message?: string } } | undefined)
    ?.refusal;
  if (refusal) return refusal.message ?? REFUSALS[refusal.reason] ?? 'That could not be saved.';
  if (error.code === 'OFFLINE')
    return 'No answer from the server. It may or may not have saved: check before trying again.';
  return error.message;
}

/**
 * Sends one change at a time. With `once`, the same change tried again after a lost answer carries the
 * same id, so it is not made twice. `once` says what the screen showed: when that has moved on, or
 * after `forget`, a repeat is a new change. Other changes are safe to repeat: the server takes "already so"
 * as done, and a fresh id means a later, real repeat is not mistaken for the lost one.
 */
export function useSave(after: () => void) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const ids = useRef(new Map<string, string>());
  const sending = useRef(false);

  async function save(
    path: string,
    body?: unknown,
    { method = 'POST', once }: { method?: 'POST' | 'PATCH' | 'PUT'; once?: string } = {},
  ): Promise<boolean> {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    const key = `${path} ${JSON.stringify(body)} ${once}`;
    const recordId = (once === undefined ? undefined : ids.current.get(key)) ?? crypto.randomUUID();
    if (once !== undefined) ids.current.set(key, recordId);
    const sent = (body as { id?: string } | undefined)?.id;
    try {
      await callServer(`${KITCHEN_PATH}${path}`, {
        method,
        body,
        recordId: sent ?? recordId,
      });
      ids.current.delete(key);
      return true;
    } catch (error) {
      toast(problemText(error), { failed: true });
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
      after();
    }
  }
  const forget = useCallback(() => ids.current.clear(), []);
  return { save, busy, forget };
}
