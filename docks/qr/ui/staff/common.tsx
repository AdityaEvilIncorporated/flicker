import { useServer, type ServerError } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading, useToast } from '@flicker/ui';
import { ArrowLeft, CloudOff, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { failureText } from './model';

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
export function useNow(everyMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** Who is here, to offer only what they may do. The server checks every change itself. */
export function useMe() {
  const { data } = useServer<{ kind: 'staff' | 'owner'; permissions?: string[] }>(
    '/api/staff-session',
  );
  const has = (permission: string) => data?.permissions?.includes(permission) === true;
  return {
    loaded: data !== undefined,
    kind: data?.kind,
    manage: has('docks.manage'),
    answerCalls: has('calls.answer'),
    serve: has('tables.serve'),
    /** The counter and the manager pause orders, not each waiter. */
    pause: has('docks.manage') || has('bills.issue'),
    collect: has('payments.collect'),
  };
}

export type Me = ReturnType<typeof useMe>;

/** One change at a time, with what went wrong told to the person. */
export function useAction(after: () => void) {
  const toast = useToast();
  const own = useId();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  /**
   * True when it went through. `onError` returns true when it has dealt with the failure itself.
   * Where one screen does several things, `what` tells them apart: only the same thing, once it has
   * worked, takes its failure away.
   */
  async function run(
    work: () => Promise<unknown>,
    onError?: (error: unknown) => boolean,
    what = '',
  ) {
    const about = `${own} ${what}`;
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    try {
      await work();
      toast.worked(about);
      return true;
    } catch (error) {
      if (!onError?.(error)) toast(failureText(error), { failed: true, about });
      return false;
    } finally {
      running.current = false;
      setBusy(false);
      after();
    }
  }
  return { run, busy };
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
    <div className="flex min-h-touch flex-wrap items-center gap-2 print:hidden">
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

/** While the first answer is on its way, or when it did not come. */
export function Waiting({
  what,
  error,
  reload,
}: {
  what: string;
  error: ServerError | undefined;
  reload: () => void;
}) {
  if (!error) return <Loading />;
  return (
    <ErrorState
      title={error.code === 'OFFLINE' ? 'No connection' : `Could not load ${what}`}
      action={<Button onClick={reload}>Try again</Button>}
    >
      {error.code === 'OFFLINE' ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

/** Above records that may be old, and says why nothing can be changed. */
export function Stale({ error }: { error: ServerError | undefined }) {
  const online = useOnline();
  if (online && error === undefined) return null;
  return (
    <p
      role="status"
      className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container print:hidden"
    >
      <CloudOff aria-hidden className="size-5 shrink-0" />
      {online
        ? 'Could not refresh. This may be out of date.'
        : 'No internet. This may be out of date, and a change needs a connection.'}
    </p>
  );
}

export function Warning({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="flex gap-2 rounded-md bg-error-container p-3 text-on-error-container"
    >
      <TriangleAlert aria-hidden className="size-5 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** A rounded box of rows with lines between them. */
export function Rows({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <ul
      aria-label={label}
      className="divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright"
    >
      {children}
    </ul>
  );
}
