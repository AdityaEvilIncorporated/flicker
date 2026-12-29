import { callServer, ServerError, useServer } from '@flicker/dock-sdk/ui';
import { Button, Chip, cx, ErrorState, Loading, useToast } from '@flicker/ui';
import { ArrowLeft, CloudOff } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { CHIP, FLOOR_PATH, type Floor, type TileState } from './model';

function subscribeOnline(changed: () => void) {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
}
export const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine);

/** The time, so that minutes on the screen move on. */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

export function useFloor() {
  // Asked again when the server says that something on the floor changed, and after a gap.
  // Kept on the device, so that it can be read without internet (T-069).
  const {
    data: floor,
    error,
    reload,
  } = useServer<Floor>(FLOOR_PATH, { live: { settings: true }, keep: true });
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
  return { floor, error, reload };
}

/** Who is here, to offer only what they may do. The server checks every change itself. */
export function useMe() {
  const { data } = useServer<{ kind: 'staff' | 'owner'; permissions?: string[] }>(
    '/api/staff-session',
  );
  const has = (permission: string) => data?.permissions?.includes(permission) === true;
  return {
    kind: data?.kind,
    serve: has('tables.serve'),
    manage: has('tables.manage'),
    phone: has('customers.phone'),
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

/** Also shown when the last answer is old because asking again failed. */
export function Notes({ floor, error }: { floor: Floor; error: ServerError | undefined }) {
  const online = useOnline();
  const old = !online || error !== undefined;
  return (
    <>
      {old && (
        <p
          role="status"
          className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
        >
          <CloudOff aria-hidden className="size-5 shrink-0" />
          {online
            ? 'Could not refresh. This may be out of date.'
            : 'No internet. This may be out of date, and a change needs a connection.'}
        </p>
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
  same_table: 'They are already there.',
  joined_another: 'They have joined another table.',
  table_closed: 'That table has already been freed.',
  party_too_large: 'That is too many tables to join.',
  orders_unpaid: 'An order is not paid yet. Mark it paid on the order.',
  id_used: 'This was already saved. Check the floor.',
  name_taken: 'That name is already used.',
  floor_full: 'The floor has no room for more of these.',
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
}

/**
 * Sends changes one at a time. One that must not happen twice keeps its id when it got no answer and
 * is tried again. Anything else takes a new id each time: the same mark or count can be wanted again
 * later, and an old id would be answered from memory without saving.
 */
export function useSave(after: () => void) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const unanswered = useRef<{ key: string; id: string }>(undefined);
  const sending = useRef(false);

  /** True when saved. `onRefused` returns true when it has dealt with the refusal itself. */
  async function save(
    { path, method = 'POST', body = {}, withId = false, once = false, saved }: Change,
    onRefused?: (refusal: Refusal) => boolean,
  ): Promise<string | undefined> {
    if (sending.current) return undefined;
    sending.current = true;
    setBusy(true);
    const key = `${method} ${path} ${JSON.stringify(body)}`;
    const keep = withId || once || 'version' in body;
    const id = unanswered.current?.key === key ? unanswered.current.id : crypto.randomUUID();
    unanswered.current = keep ? { key, id } : undefined;
    try {
      const answer = await callServer(`${FLOOR_PATH}${path}`, {
        method,
        body: withId ? { id, ...body } : body,
        recordId: id,
      });
      unanswered.current = undefined;
      saved?.(answer);
      return id;
    } catch (error) {
      const refusal = refusalOf(error);
      if (refusal) unanswered.current = undefined;
      if (!(refusal && onRefused?.(refusal))) toast(problemText(error), { failed: true });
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
