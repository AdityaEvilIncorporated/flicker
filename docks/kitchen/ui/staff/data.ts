import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useDevice,
  useDeviceRecords,
  useDockLive,
  useKitchenNews,
  useOnline,
  useOpenRecords,
  useServer,
  useSignedIn,
} from '@flicker/dock-sdk/ui';
import { useToast } from '@flicker/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  OfflineCook,
  OfflineCourse,
  OfflineServe,
  OfflineTicket,
  OfflineTold,
} from '../../offline-bodies';
import {
  amount,
  itemName,
  KITCHEN_PATH,
  type Item,
  type ItemState,
  type Station,
  type Ticket,
  type TicketPage,
} from './model';
import { boardWith, named, untoldWith, type OnDevice } from './unsent';

const RETRY_MS = 5_000;
/** Changes that come one after another load at most this often: every request counts. */
const LIVE_MS = 1_000;
/** A slow connection: show what this device has kept, and go on asking. */
const PATIENCE_MS = 2_500;
/** After this long without an answer a tap is saved on the device, under the same id. */
const ANSWER_MS = 8_000;

export interface Tickets {
  /** `loadedAt`: when it was asked for, by this device's clock. */
  data: (TicketPage & { skew: number; loadedAt: number }) | undefined;
  error: ServerError | undefined;
  reload: (background?: boolean) => void;
}

/**
 * A list of tickets, as many pages of it as asked for. Loaded again when the kitchen changes, after a
 * gap in the connection and when the screen is looked at again.
 *
 * With `keepAs` the last answer stays on this device and is shown while the server does not answer. It
 * is kept for the device and not for one person: everyone who may open the kitchen sees the same.
 */
export function useTickets(
  path: string,
  { pages = 20, limit = 100, keepAs }: { pages?: number; limit?: number; keepAs?: string } = {},
): Tickets {
  const device = useDevice();
  const [result, setResult] = useState<{
    key: string;
    data?: Tickets['data'];
    error?: ServerError | undefined;
  }>({ key: '' });
  const key = `${path} ${pages}`;
  const run = useRef<{
    busy: boolean;
    again: boolean;
    /** When a change last made it load. */
    liveAt: number;
    abort?: AbortController;
    retry?: number;
    later?: number;
  }>({ busy: false, again: false, liveAt: -Infinity });

  const changed = useRef<() => void>(() => undefined);
  const reload = useCallback(
    (background = true) => {
      const state = run.current;
      window.clearTimeout(state.retry);
      // Whatever was to be asked for later is in this answer.
      window.clearTimeout(state.later);
      state.abort?.abort();
      const abort = new AbortController();
      state.abort = abort;
      state.busy = true;
      state.again = false;
      const loadedAt = Date.now();
      const showKept = async () => {
        if (!device || keepAs === undefined) return;
        const kept = await device
          .change<Tickets['data'] | null>(keepAs, (now) => now ?? null)
          .catch(() => null);
        if (!kept || abort.signal.aborted) return;
        setResult((last) => {
          const ours = last.key === key ? last : { key };
          return ours.data ? ours : { ...ours, data: kept };
        });
      };
      const keep = (data: Tickets['data'] | null) => {
        if (!device || keepAs === undefined) return;
        // A full device still shows it now.
        void device.change(keepAs, () => data).catch(() => undefined);
      };
      const slow = window.setTimeout(() => void showKept(), PATIENCE_MS);
      abort.signal.addEventListener('abort', () => window.clearTimeout(slow));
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
        (page) => {
          window.clearTimeout(slow);
          if (abort.signal.aborted) return;
          state.busy = false;
          const data = { ...page, skew: Date.parse(page.now) - Date.now(), loadedAt };
          setResult({ key, data });
          keep(data);
          if (state.again) changed.current();
        },
        async (error: unknown) => {
          window.clearTimeout(slow);
          if (abort.signal.aborted) return;
          const failure =
            error instanceof ServerError ? error : new ServerError('FAILED', 0, 'Failed');
          if (isNoAnswer(failure)) await showKept();
          // Kitchen is off for them now, so what was kept is not theirs to see.
          else if (failure.status === 403) keep(null);
          if (abort.signal.aborted) return;
          state.busy = false;
          setResult((last) => ({ ...(last.key === key ? last : { key }), error: failure }));
          // The notice that asked for this does not come twice.
          state.retry = window.setTimeout(() => reload(), RETRY_MS * (1 + Math.random()));
        },
      );
    },
    [path, pages, limit, key, device, keepAs],
  );

  useEffect(() => {
    // The first change at once, and then one load for all that follow in a moment.
    changed.current = () => {
      const state = run.current;
      const now = Date.now();
      const wait = Math.min(LIVE_MS, state.liveAt + LIVE_MS - now);
      window.clearTimeout(state.later);
      if (wait > 0) state.later = window.setTimeout(() => changed.current(), wait);
      else {
        state.liveAt = now;
        reload();
      }
    };
  }, [reload]);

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
      window.clearTimeout(state.later);
      state.abort?.abort();
    };
  }, [reload]);

  useDockLive((update) => {
    if (run.current.busy && update.kind !== 'reload') run.current.again = true;
    else if (update.kind === 'reload') reload();
    else changed.current();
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

/** What this person may do, also without internet. The server checks each change again. */
export function useRights() {
  const { can } = useSignedIn();
  return {
    cook: can('kitchen.status'),
    takesOrders: can('orders.take'),
    marksStock: can('stock.mark'),
  };
}

const ROUTING_PATH = `${KITCHEN_PATH}/routing`;
export const STATIONS_PATH = `${KITCHEN_PATH}/stations`;

/** What rarely changes, such as the stations. Kept, and asked again when the settings change. */
export function useSettings<T>(path: string) {
  const place = useSignedIn().person.key.split('/')[0] ?? '';
  // Kitchen names the restaurant itself when its settings change.
  const live = useMemo(() => ({ recordIds: [place] }), [place]);
  return useServer<T>(path, { live, keep: true });
}

interface Route {
  id: string;
  stationId: string | null;
}
interface Routing {
  categories: readonly (Route & { items: readonly Route[] })[];
}

const NO_IDS: ReadonlySet<string> = new Set();
const SEEN = 'seen';
const MOST_SEEN = 200;

/** Lines the server's kitchen was seen to have while this page is open. */
const known = new Set<string>();

/** What this device has for the kitchen that the server's answer lacks. Undefined while reading. */
function useOnDevice(data: Tickets['data']) {
  const device = useDevice();
  const records = useDeviceRecords();
  const news = useKitchenNews();
  const open = useOpenRecords();
  const { data: routing } = useSettings<Routing>(ROUTING_PATH);
  const all = useSettings<{ stations: Station[] }>(STATIONS_PATH);
  const [seen, setSeen] = useState(NO_IDS);
  const change = useCallback(
    async (id?: string) => {
      if (!device) return;
      const ids = await device.change<readonly string[]>(SEEN, (now = []) =>
        id === undefined ? now : [...now, id].slice(-MOST_SEEN),
      );
      setSeen(new Set(ids));
    },
    [device],
  );
  useEffect(() => void change().catch(() => undefined), [change]);

  const routes = useMemo(
    () =>
      new Map(
        (routing?.categories ?? [])
          .flatMap((c) => [c, ...c.items])
          .flatMap((r) => (r.stationId === null ? [] : [[r.id, r.stationId] as const])),
      ),
    [routing],
  );
  useEffect(() => {
    for (const t of data?.tickets ?? []) for (const i of t.items) known.add(i.lineId);
  }, [data]);

  const stations = data?.stations ?? all.data?.stations;
  const ready =
    records !== undefined &&
    news !== undefined &&
    (stations !== undefined || all.error !== undefined);
  const withNow = (now: number): OnDevice | undefined =>
    ready
      ? {
          loadedAt: data?.loadedAt ?? 0,
          now,
          stations: stations ?? [],
          routes,
          news,
          records,
          open,
          known,
          seen,
        }
      : undefined;
  return {
    withNow,
    /** Hides a cancellation that the server has no ticket for yet. */
    see: (ticketId: string) => change(ticketId),
    /** The last time the server took something the kitchen needs. */
    sentAt: Math.max(0, ...[...(records ?? []), ...(news ?? [])].map((r) => r.sentAt ?? 0)),
    /** Something of this dock is still on this device, and has to go first. */
    waiting: records?.some((r) => r.state === 'waiting') ?? false,
    hasOwn: (records?.length ?? 0) + (news?.length ?? 0) > 0,
  };
}

const EMPTY: Omit<TicketPage, 'now'> = { tickets: [], total: 0, next: null };

function useShown(
  tickets: Tickets,
  change: (page: TicketPage, device: OnDevice) => TicketPage,
): Tickets & { now: number; waiting: boolean; see: (ticketId: string) => Promise<void> } {
  const { data: loaded, error, reload } = tickets;
  const { withNow, see, sentAt, waiting, hasOwn } = useOnDevice(loaded);
  const now = useNow();
  // Asked once more when the server took something that this answer cannot have.
  const behind = loaded !== undefined && sentAt >= loaded.loadedAt;
  useEffect(() => {
    if (behind) reload();
  }, [behind, sentAt, reload]);

  // Never opened with internet here: what came by QR is shown all the same.
  const alone = loaded === undefined && hasOwn && error !== undefined && isNoAnswer(error);
  const page =
    loaded ??
    (alone ? { ...EMPTY, now: new Date(now).toISOString(), skew: 0, loadedAt: 0 } : undefined);
  const device = page && withNow(now);
  const data = page && device ? { ...page, ...change(page, device) } : page;
  return { data, error, reload, now: now + (page?.skew ?? 0), waiting, see };
}

/** The board of a station, with what this device saved or took in by QR. */
export function useBoard(station: string) {
  const tickets = useTickets(`${KITCHEN_PATH}/board${station ? `?station=${station}` : ''}`, {
    keepAs: `board/${station}`,
  });
  return useShown(tickets, (page, device) => boardWith(page, station, device));
}

export const useUntold = () =>
  useShown(useTickets(`${KITCHEN_PATH}/to-tell`, { keepAs: 'to-tell' }), untoldWith);

const REFUSALS: Record<string, string> = {
  moved_by_someone: 'Someone else changed this first. Check it and tap again.',
  held: 'This course is on hold. Start the course first.',
  station_gone: 'That station was removed.',
  already_started: 'Cooking has started, so this course cannot be held.',
  finished: 'This is already served or cancelled.',
  name_taken: 'Another station has that name.',
  needs_an_output: 'Turn on at least one of screen, slip or voice.',
  too_many_stations: 'There is no room for more stations.',
  archive_full: 'Too many stations were removed to add another. Rename one instead.',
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

/** A change as this device saves it, when the server does not answer. */
export type ToSave =
  | { kind: 'kitchen.ticket.add'; body: OfflineTicket }
  | { kind: 'kitchen.items.cook'; body: OfflineCook }
  | { kind: 'kitchen.items.serve'; body: OfflineServe }
  | { kind: 'kitchen.course.start'; body: OfflineCourse }
  | { kind: 'kitchen.order.told'; body: OfflineTold };

/** One tap: what the server is asked, and the same for the device. */
export interface Tap {
  readonly path: string;
  readonly body: unknown;
  /** Missing for what cannot wait on the device. */
  readonly here?: ToSave;
  /** It is about something the server does not have yet. */
  readonly local?: boolean;
}

export function moveTap(ticket: Ticket, items: readonly Item[], to: ItemState): Tap {
  const { orderId, label } = ticket;
  const about = { orderId, label, items: named(items, (i) => `${amount(i)} ${itemName(i)}`) };
  return {
    path: '/items/move',
    body: { to, items: items.map((i) => ({ itemId: i.itemId, from: i.state })) },
    here:
      to === 'served'
        ? { kind: 'kitchen.items.serve', body: about }
        : { kind: 'kitchen.items.cook', body: { ...about, to: to as OfflineCook['to'] } },
    local: items.some((i) => i.local === true),
  };
}

export const courseTap = ({ orderId, label, local }: Ticket, course: number): Tap => ({
  path: `/orders/${orderId}/release`,
  body: { course },
  here: { kind: 'kitchen.course.start', body: { orderId, label, course } },
  local: local === true,
});

/**
 * Sends one change at a time. With `once`, the same change tried again after a lost answer carries the
 * same id, so it is not made twice. `once` says what the screen showed: when that has moved on, or
 * after `forget`, a repeat is a new change. Other changes are safe to repeat: the server takes "already so"
 * as done, and a fresh id means a later, real repeat is not mistaken for the lost one.
 *
 * With `here` it is saved on this device when the server does not answer, under the same id. `first`:
 * something on this device has to go before it.
 */
export function useSave(after: () => void) {
  const toast = useToast();
  const device = useDevice();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const ids = useRef(new Map<string, string>());
  const sending = useRef(false);

  async function save(
    path: string,
    body?: unknown,
    {
      method = 'POST',
      once,
      here,
      first = false,
    }: {
      method?: 'POST' | 'PATCH' | 'PUT';
      once?: string;
      here?: ToSave;
      first?: boolean;
    } = {},
  ): Promise<'sent' | 'here' | false> {
    if (sending.current) return false;
    sending.current = true;
    setBusy(true);
    const key = `${path} ${JSON.stringify(body)} ${once}`;
    const made = (once === undefined ? undefined : ids.current.get(key)) ?? crypto.randomUUID();
    if (once !== undefined) ids.current.set(key, made);
    const recordId = (body as { id?: string } | undefined)?.id ?? made;
    const canKeep = device !== undefined && here !== undefined;
    const keep = async () => {
      if (!canKeep) return false;
      try {
        await device.save(here.kind, here.body, recordId);
        return 'here';
      } catch (error) {
        toast(deviceProblem(error), { failed: true });
        return false;
      }
    };
    try {
      if (canKeep && (first || !online)) return await keep();
      const answer = await callServer<{ orderClosed?: boolean }>(`${KITCHEN_PATH}${path}`, {
        method,
        body,
        recordId,
        ...(canKeep ? { timeoutMs: ANSWER_MS } : {}),
      });
      ids.current.delete(key);
      if (answer.orderClosed) toast('This order is paid and closed. It stays closed.');
      return 'sent';
    } catch (error) {
      if (canKeep && isNoAnswer(error)) return await keep();
      toast(problemText(error), { failed: true });
      return false;
    } finally {
      sending.current = false;
      setBusy(false);
      after();
    }
  }
  const forget = useCallback(() => ids.current.clear(), []);
  return { save, busy, forget, canKeep: device !== undefined };
}

/** Whether a tap can be saved: by the server, or on this device until the server answers. */
export function useCanSave(error: ServerError | undefined) {
  const online = useOnline();
  const device = useDevice();
  const reaches = online && error === undefined;
  return { reaches, taps: reaches || (device !== undefined && (!error || isNoAnswer(error))) };
}
