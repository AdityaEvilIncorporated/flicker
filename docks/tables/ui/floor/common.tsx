import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useDevice,
  useDeviceRecords,
  useOnline,
  useOpenRecords,
  useServer,
  useSignedIn,
} from '@flicker/dock-sdk/ui';
import { Button, Chip, cx, ErrorState, Loading, useToast } from '@flicker/ui';
import { ArrowLeft, CloudOff, QrCode } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { atText, CHIP, FLOOR_PATH, realFloor, type Floor, type TileState } from './model';
import { withDevice } from './unsent';

export { useOnline };

/** Whether a table can be seated, moved, joined or freed now: on the server, or on this device. */
export function useCanSave(): boolean {
  const device = useDevice();
  return useOnline() || device !== undefined;
}

/** The time, so that minutes on the screen move on. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/**
 * The floor, with what this device saved since. Works without internet. The practice tables are left
 * out unless a screen asks for them.
 */
export function useFloor({ practice = false }: { practice?: boolean } = {}) {
  // Asked again when the server says that something on the floor changed, and after a gap.
  // Kept on the device, so that it can be read without internet (T-069).
  const { data, error, loadedAt, reload } = useServer<Floor>(FLOOR_PATH, {
    live: { settings: true },
    keep: true,
  });
  const records = useDeviceRecords();
  const open = useOpenRecords();
  const floor = useMemo(() => {
    if (!data || !records) return undefined;
    const all = withDevice(data, { loadedAt, records, open });
    return practice ? all : realFloor(all);
  }, [data, loadedAt, records, open, practice]);
  // Once the server took something that this answer cannot have yet, ask again.
  const sentAt = Math.max(0, ...(records ?? []).map((r) => r.sentAt ?? 0));
  const behind = loadedAt !== undefined && sentAt >= loadedAt;
  useEffect(() => {
    if (behind) reload({ background: true });
  }, [behind, sentAt, reload]);
  // A call or a problem turns a table red by time alone, which nothing announces.
  const ticking = floor?.sittings.some(
    (s) =>
      s.state !== 'overdue' &&
      (s.issues.length > 0 || s.calls.some((c) => c.takenByStaffId === null)),
  );
  useEffect(() => {
    if (!ticking) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') reload({ background: true });
    }, 30_000);
    return () => clearInterval(timer);
  }, [ticking, reload]);
  return { floor, error, loadedAt, reload };
}

/** Who is here, to offer only what they may do. The server checks every change itself. */
export function useMe() {
  const { person, can } = useSignedIn();
  return {
    kind: person.staffId === undefined ? ('owner' as const) : ('staff' as const),
    serve: can('tables.serve'),
    manage: can('tables.manage'),
    phone: can('customers.phone'),
    /** The reservations are a list of customers. */
    book: can('customers.use'),
  };
}

export function FloorWaiting({
  error,
  reload,
}: {
  error: ServerError | undefined;
  reload: () => void;
}) {
  if (!error) return <Loading />;
  return (
    <ErrorState
      title={error.code === 'OFFLINE' ? 'No connection' : 'Could not load the floor'}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {error.code === 'OFFLINE' ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

/**
 * Also shown when the last answer is old because asking again failed. `saves`: this screen goes on
 * without internet, on a device that keeps what is done there.
 */
export function Notes({
  floor,
  error,
  loadedAt,
  saves = false,
}: {
  floor: Floor;
  error: ServerError | undefined;
  loadedAt?: number | undefined;
  saves?: boolean;
}) {
  const online = useOnline();
  const device = useDevice();
  const old = !online || error !== undefined;
  const mine = floor.tables.some((t) => t.unsent);
  return (
    <>
      {old && (
        <div className="flex flex-col gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container">
          <p role="status" className="flex gap-2">
            <CloudOff aria-hidden className="size-5 shrink-0" />
            <span>
              {online
                ? 'Could not refresh. This may be out of date.'
                : saves && device
                  ? 'No internet. You see this device’s own changes, and others may have changed tables too.'
                  : 'No internet. This may be out of date, and a change needs a connection.'}
              {!online && loadedAt !== undefined && ` Last updated ${atText(loadedAt)}.`}
            </span>
          </p>
          {!online && saves && device && mine && (
            <a
              href="#/records/send"
              className="flex min-h-touch items-center justify-center gap-2 rounded border border-outline bg-surface-bright px-3 text-label-lg text-on-surface"
            >
              <QrCode aria-hidden className="size-5" />
              Send by QR
            </a>
          )}
        </div>
      )}
      {floor.unknown.length > 0 && (
        <p role="status" className="text-caption text-on-surface-variant">
          Some orders and calls are not shown to you.
        </p>
      )}
    </>
  );
}

export function StateChip({ state }: { state: TileState }) {
  return <Chip status={CHIP[state]} />;
}

export interface Refusal {
  reason: string;
  owedPaise?: number | null;
  orders?: number;
}
export const refusalOf = (error: unknown): Refusal | undefined =>
  error instanceof ServerError
    ? (error.body as { refusal?: Refusal } | undefined)?.refusal
    : undefined;

const REFUSALS: Record<string, string> = {
  table_occupied: 'Someone else has just taken that table.',
  changed_by_someone: 'Someone else changed this meanwhile. Check it and try again.',
  practice_apart: 'Practice tables and real tables cannot be mixed.',
  same_table: 'They are already there.',
  joined_another: 'They have joined another table.',
  table_closed: 'That table has already been freed.',
  party_too_large: 'That is too many tables to join.',
  orders_unpaid: 'An order is not paid yet. Mark it paid on the order.',
  id_used: 'This was already saved. Check the floor.',
  name_taken: 'That name is already used.',
  floor_full: 'The floor has no room for more of these.',
  archive_full: 'Too much was archived to add more. Rename something you no longer use instead.',
  section_not_empty: 'Move or archive its tables first.',
  table_in_use: 'A diner has something open at this table.',
  unpaid: 'Something is not paid.',
  owed_changed: 'The amount has changed.',
  not_served: 'Something paid has not been served.',
  already_dealt: 'Someone else has already dealt with this party.',
  not_found: 'That is no longer there.',
  table_gone: 'One of those tables is no longer there.',
};

export function problemText(error: unknown): string {
  const refusal = refusalOf(error);
  if (refusal) return REFUSALS[refusal.reason] ?? 'That could not be saved.';
  if (!(error instanceof ServerError)) return 'That could not be saved.';
  if (error.code === 'OFFLINE') {
    return 'No answer from the server. It may or may not have saved: check before trying again.';
  }
  return error.message;
}

export interface Change {
  path: string;
  method?: 'POST' | 'PUT';
  body?: object;
  /** The body needs an id of its own for something new. It stays the same on a retry. */
  withId?: boolean;
  /** Saving it twice would do harm, so a retry keeps the id. New things and versions do anyway. */
  once?: boolean;
  /** Given what the server answered. */
  saved?: (answer: unknown) => void;
  /** The same change as a record of this device, for when the server does not answer. */
  offline?: { readonly kind: `tables.sitting.${string}`; readonly body: object };
  /** Says why it failed in its own place, instead of over the page. */
  failed?: (text: string) => void;
}
export interface Saved {
  readonly id: string;
  /** It is on this device, and not on the server yet. */
  readonly here: boolean;
}

/** How long to wait for the server before a change is kept on the device instead. */
const ANSWER_MS = 8_000;

/**
 * Sends changes one at a time. One that must not happen twice keeps its id when it got no answer and
 * is tried again. Anything else takes a new id each time: the same mark or count can be wanted again
 * later, and an old id would be answered from memory without saving.
 *
 * With `offline`, a change that gets no answer is saved on this device under the same id, so that it
 * happens once whatever arrived. While others wait there it goes behind them, or it would come first.
 */
export function useSave(after: () => void) {
  const toast = useToast();
  const device = useDevice();
  const [busy, setBusy] = useState(false);
  const unanswered = useRef<{ key: string; id: string }>(undefined);
  const sending = useRef(false);

  /** True when saved. `onRefused` returns true when it has dealt with the refusal itself. */
  async function save(
    {
      path,
      method = 'POST',
      body = {},
      withId = false,
      once = false,
      saved,
      offline,
      failed,
    }: Change,
    onRefused?: (refusal: Refusal) => boolean,
  ): Promise<Saved | undefined> {
    if (sending.current) return undefined;
    sending.current = true;
    setBusy(true);
    const key = `${method} ${path} ${JSON.stringify(body)}`;
    const local = device && offline ? { device, ...offline } : undefined;
    const keep = withId || once || 'version' in body || local !== undefined;
    const id = unanswered.current?.key === key ? unanswered.current.id : crypto.randomUUID();
    unanswered.current = keep ? { key, id } : undefined;
    const say = failed ?? ((text: string) => toast(text, { failed: true }));
    try {
      let here = local !== undefined && !local.device.online();
      if (local && !here) here = (await local.device.records()).some((r) => r.state === 'waiting');
      if (!here) {
        try {
          const answer = await callServer(`${FLOOR_PATH}${path}`, {
            method,
            body: withId ? { id, ...body } : body,
            recordId: id,
            ...(local ? { timeoutMs: ANSWER_MS } : {}),
          });
          saved?.(answer);
        } catch (error) {
          if (!local || !isNoAnswer(error)) {
            const refusal = refusalOf(error);
            if (refusal) unanswered.current = undefined;
            if (!(refusal && onRefused?.(refusal))) say(problemText(error));
            return undefined;
          }
          here = true;
        }
      }
      if (here && local) {
        // No message over the page: the tile and the table say "Not sent yet".
        await local.device.save(local.kind, local.body, id);
      }
      unanswered.current = undefined;
      return { id, here };
    } catch (error) {
      // Neither the server nor this device has it for sure. Trying again is the same change.
      say(deviceProblem(error));
      return undefined;
    } finally {
      sending.current = false;
      setBusy(false);
      after();
    }
  }
  return { save, busy };
}

export function Header({
  back,
  title,
  children,
}: {
  back?: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-touch flex-wrap items-center gap-2">
      {back !== undefined && (
        <a
          href={back}
          aria-label="Back"
          className="-ml-3 grid size-touch shrink-0 place-items-center"
        >
          <ArrowLeft aria-hidden className="size-5" />
        </a>
      )}
      <h2 className="min-w-0 grow truncate text-title">{title}</h2>
      {children}
    </div>
  );
}

export function Pill({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx(
        'min-h-touch shrink-0 rounded-full border px-4 text-label-lg whitespace-nowrap',
        on
          ? 'border-primary bg-primary text-on-primary'
          : 'border-outline-variant bg-surface-bright text-on-surface',
      )}
    >
      {children}
    </button>
  );
}
