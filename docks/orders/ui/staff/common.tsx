import { callServer, ServerError, useServer, type CallOptions } from '@flicker/dock-sdk/ui';
import { Button, Chip, ErrorState, Loading, useToast, type Status } from '@flicker/ui';
import { ArrowLeft, CloudOff, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { ORDERS_PATH, type Order } from './model';

function subscribeOnline(changed: () => void) {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => {
    window.removeEventListener('online', changed);
    window.removeEventListener('offline', changed);
  };
}
export const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine);

/**
 * Loads, and keeps it fresh. Orders' own records arrive as they change. Another feature's answer,
 * such as the menu, is asked again when the person comes back or the internet returns.
 */
export function useFresh<T>(path: string) {
  const live = path.startsWith(`${ORDERS_PATH}/`);
  const loaded = useServer<T>(path, { live });
  const { reload } = loaded;
  useEffect(() => {
    if (live) return;
    const again = () => {
      if (document.visibilityState === 'visible') reload({ background: true });
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('online', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('online', again);
    };
  }, [live, reload]);
  return loaded;
}

export interface Me {
  kind: 'staff' | 'owner';
  restaurantId: string;
  permissions?: string[];
  staff?: { id: string; name: string };
}
export function useMe() {
  const { data, error, reload } = useServer<Me>('/api/staff-session');
  const can = (permission: string) => data?.permissions?.includes(permission) === true;
  return { me: data, can, error, reload };
}

/** Whether another feature takes new work now. Undefined while still asking. */
export function useDocks() {
  const { data, error, reload } = useFresh<{ docks: { dockId: string; state: string }[] }>(
    '/api/docks/switches',
  );
  return {
    isOn: data && ((id: string) => data.docks.some((d) => d.dockId === id && d.state === 'on')),
    error,
    reload,
  };
}

export function Waiting({
  error,
  reload,
  what,
}: {
  error: ServerError | undefined;
  reload: () => void;
  what: string;
}) {
  if (!error) return <Loading />;
  return (
    <ErrorState
      title={error.code === 'OFFLINE' ? 'No connection' : `Could not load ${what}`}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {error.code === 'OFFLINE' ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

export function OfflineNote({ children }: { children?: ReactNode }) {
  return useOnline() ? null : (
    <p
      role="status"
      className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      <CloudOff aria-hidden className="size-5 shrink-0" />
      {children ?? 'No internet. You can look, but a change needs a connection.'}
    </p>
  );
}

export interface Refusal {
  reason: string;
  totalPaise?: number;
  next?: number;
  problems?: { lineId: string; problem: string }[];
}
export const refusalOf = (error: unknown): Refusal | undefined =>
  error instanceof ServerError
    ? (error.body as { refusal?: Refusal } | undefined)?.refusal
    : undefined;

const REFUSALS: Record<string, string> = {
  total_changed: 'The price changed. Check the new total, then try again.',
  items_refused: 'Something on this order cannot be sold now. Check the lines.',
  use_the_menu: 'Only a manager can type a price while the menu is on.',
  menu_is_off: 'The menu was just switched off. Check the order again.',
  id_used: 'This was already saved. Check Orders.',
  table_closed: 'That table was freed. Nothing was added.',
  table_not_found: 'That table is no longer there.',
  tables_is_off: 'Tables is switched off.',
  order_closed: 'This order is already finished.',
  order_full: 'This order is full. Start another one.',
  not_paid: 'It has to be marked as paid first.',
  not_placed: 'Send the order first.',
  wrong_step: 'The order has moved on. Check it again.',
  letter_taken: 'Another device uses or used that letter.',
  token_taken: 'That token was just given out. Try again.',
  token_needed: 'This device has no token yet. Try again.',
  wrong_day: 'Check the date and time on this device.',
  no_numbers_left: 'No token numbers are left for today.',
  customer_not_found: 'That customer is no longer on the list.',
  needs_approval: 'A manager has to allow this.',
  not_found: 'This order is no longer there.',
  total_too_large: 'The total is too large for one order.',
};

export function problemText(error: unknown): string {
  const refusal = refusalOf(error);
  if (refusal) return REFUSALS[refusal.reason] ?? 'That could not be saved.';
  if (error instanceof ServerError && error.code === 'OFFLINE')
    return 'No answer from the server. It may or may not have saved. Trying again is safe.';
  return error instanceof ServerError ? error.message : 'That could not be saved.';
}

/**
 * Sends changes one at a time. The same change tried again carries the same id, so the server
 * saves it once even if the first answer was lost.
 */
export function useSave() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const ids = useRef(new Map<string, string>());
  const sending = useRef(false);

  async function run<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (sending.current) return undefined;
    sending.current = true;
    setBusy(true);
    try {
      return await work();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  /** One change to an order. Answers the order, or undefined after saying what went wrong. */
  function change(path: string, body: unknown, onRefused?: (refusal: Refusal) => void) {
    return run(async () => {
      const key = `${path} ${JSON.stringify(body)}`;
      const recordId = ids.current.get(key) ?? crypto.randomUUID();
      ids.current.set(key, recordId);
      try {
        const { order } = await send(path, { body, recordId });
        ids.current.delete(key);
        return order;
      } catch (error) {
        toast(problemText(error), { failed: true });
        const refusal = refusalOf(error);
        if (refusal) onRefused?.(refusal);
        return undefined;
      }
    });
  }

  return { run, change, busy };
}

export const send = (path: string, options: CallOptions) =>
  callServer<{ order: Order }>(`${ORDERS_PATH}${path}`, { method: 'POST', ...options });

/** Back, the page's name, and at most one thing to do. */
export function Header({
  back,
  title,
  action,
}: {
  back?: string;
  title: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-touch items-center gap-2">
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
      {action}
    </div>
  );
}

export function Refresh({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Refresh"
      className="grid size-touch shrink-0 place-items-center rounded"
    >
      <RefreshCw aria-hidden className="size-5" />
    </button>
  );
}

const STAGES: Record<Order['stage'], [Status, string]> = {
  draft: ['queued', 'Held'],
  waiting: ['billDue', 'Waiting for payment'],
  accepted: ['newOrder', 'Sent'],
  preparing: ['seated', 'Preparing'],
  ready: ['ready', 'Ready'],
  served: ['paid', 'Served'],
  collected: ['paid', 'Handed over'],
  cancelled: ['overdue', 'Cancelled'],
};
export function StageChip({ stage }: { stage: Order['stage'] }) {
  const [status, label] = STAGES[stage];
  return <Chip status={status} label={label} />;
}

export const CARD =
  'divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left';
/** Stays in reach above the bottom bar while the list scrolls. */
export const FOOT =
  'sticky bottom-16 z-[5] -mx-4 flex flex-wrap gap-2 border-t border-outline-variant bg-surface px-4 py-3 lg:bottom-0';

/** A choice among a few, shown side by side. */
export function Pills<V extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: V;
  options: readonly (readonly [V, string])[];
  onChange: (value: V) => void;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-2 overflow-x-auto p-0.5">
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          disabled={disabled}
          onClick={() => onChange(key)}
          className={
            'min-h-touch shrink-0 grow rounded-md border px-4 text-label-lg disabled:opacity-50 ' +
            (value === key
              ? 'border-primary bg-primary text-on-primary'
              : 'border-outline-variant bg-surface-bright')
          }
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** Why something was not saved, in the page, where it hides no button. */
export function Problem({ text }: { text: string | undefined }) {
  return (
    text && (
      <p
        role="alert"
        className="w-full rounded-md border border-error bg-error-container p-3 text-on-error-container"
      >
        {text}
      </p>
    )
  );
}
