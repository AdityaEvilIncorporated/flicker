import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useDevice,
  useKeptChange,
  useOnline,
  useServer,
  useSignedIn,
  type CallOptions,
} from '@flicker/dock-sdk/ui';
import type { PaidMethod } from '../../offline-bodies';
import { Button, Chip, ErrorState, Loading, PageHeader, useToast, type Status } from '@flicker/ui';
import { CloudOff, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  clockText,
  dishesText,
  OPEN_PATH,
  ORDERS_PATH,
  qrOrderPath,
  rupees,
  SETTLED,
  STAGE_WORDS,
  type Order,
  type Stage,
} from './model';
import type { ShownOrder } from './unsent';

/**
 * Loads, and keeps it fresh. Orders' own records arrive as they change. Another feature's answer,
 * such as the menu, is asked again when the person comes back or the internet returns. With `keep`
 * the last answer is there without internet too.
 */
export function useFresh<T>(path: string, { keep = false }: { keep?: boolean } = {}) {
  const live = path.startsWith(`${ORDERS_PATH}/`);
  const loaded = useServer<T>(path, { live, keep });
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

export function Waiting({
  error,
  reload,
  what,
}: {
  error: ServerError | undefined;
  reload: () => void;
  what: string;
}) {
  if (!error) return <Loading onRetry={() => reload()} />;
  return (
    <ErrorState
      title={error.code === 'OFFLINE' ? 'No connection' : `Could not load ${what}`}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {error.code === 'OFFLINE' ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

/** Said on every screen while there is no internet, with the age of what it shows. */
export function OfflineNote({
  since,
  children,
}: {
  since?: number | undefined;
  children?: ReactNode;
}) {
  return useOnline() ? null : (
    <p
      role="status"
      className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      <CloudOff aria-hidden className="size-5 shrink-0" />
      <span>
        {children ?? 'No internet. You can look, but a change needs a connection.'}
        {since !== undefined && ` Last updated ${sinceText(since)}.`}
      </span>
    </p>
  );
}

/** Prices and what is sold out may have changed since. */
export function OldMenu({ since }: { since: number | undefined }) {
  return useOnline() || since === undefined ? null : (
    <p className="text-on-surface-variant">The menu was last updated {sinceText(since)}.</p>
  );
}

function sinceText(at: number): string {
  const iso = new Date(at).toISOString();
  if (Date.now() - at < 12 * 3_600_000) return `at ${clockText(iso)}`;
  const day = new Date(at).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  });
  return `on ${day} at ${clockText(iso)}`;
}

/** An order as the server just answered it goes into the list that is kept for offline. */
export function useRemember() {
  const change = useKeptChange<{ orders: Order[]; total: number }>(OPEN_PATH);
  return (order: Order) =>
    change((now) => {
      const others = now.orders.filter((o) => o.orderId !== order.orderId);
      const orders = order.closedAt === null ? [order, ...others] : others;
      return { ...now, orders, total: now.total + orders.length - now.orders.length };
    });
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
  order_paid: SETTLED,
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
        toast.worked(`orders ${path}`);
        return order;
      } catch (error) {
        toast(problemText(error), { failed: true, about: `orders ${path}` });
        const refusal = refusalOf(error);
        if (refusal) onRefused?.(refusal);
        return undefined;
      }
    });
  }

  return { run, change, busy };
}

/** How long to wait for the server before a change is kept on the device instead. */
export const ANSWER_MS = 8_000;

/**
 * A payment or the next status of an order. Without internet, or when the server does not answer,
 * the same change is saved on the device under the same id, so it happens once whatever arrived.
 */
export function useSteps(reload: () => void) {
  const toast = useToast();
  const device = useDevice();
  const remember = useRemember();
  const { run, busy } = useSave();
  const ids = useRef(new Map<string, string>());

  function step(
    order: ShownOrder,
    path: 'paid' | 'stage',
    sent: object,
    kind: 'mark_paid' | 'set_stage',
    record: object,
    onRefused?: () => void,
  ) {
    return run(async () => {
      const body = { orderId: order.orderId, ...record };
      const key = `${kind} ${JSON.stringify(body)}`;
      const recordId = ids.current.get(key) ?? crypto.randomUUID();
      ids.current.set(key, recordId);
      const about = `orders /orders/${order.orderId}/${path}`;
      let here = false;
      try {
        // What is on the device already goes first, or the server would not know the order yet.
        if (!device || (device.online() && !order.unsent)) {
          try {
            const answer = await send(`/orders/${order.orderId}/${path}`, {
              body: sent,
              recordId,
              ...(device ? { timeoutMs: ANSWER_MS } : {}),
            });
            await remember(answer.order);
          } catch (error) {
            if (!device || !isNoAnswer(error)) throw error;
            here = true;
          }
        } else here = true;
        if (here) await device?.save(`orders.order.${kind}`, body, recordId);
        ids.current.delete(key);
        toast.worked(about);
      } catch (error) {
        toast(here ? deviceProblem(error) : problemText(error), { failed: true, about });
        if (refusalOf(error)) onRefused?.();
        return false;
      }
      if (!here) reload();
      return true;
    });
  }

  return {
    busy,
    /** `duePaise` is what was taken, and `totalPaise` what the person saw as the whole. */
    pay: (order: ShownOrder, totalPaise: number, duePaise: number, onRefused = reload) =>
      step(order, 'paid', { totalPaise }, 'mark_paid', { amountPaise: duePaise }, onRefused),
    toStage: (order: ShownOrder, stage: Stage) =>
      step(order, 'stage', { stage }, 'set_stage', { stage }, reload),
  };
}

export const send = (path: string, options: CallOptions) =>
  callServer<{ order: Order }>(`${ORDERS_PATH}${path}`, { method: 'POST', ...options });

/** All that a table has to pay, in one step. The ids in it make it happen once. */
export const sendPaid = (
  body: {
    method: PaidMethod;
    orders: readonly { orderId: string; markId: string; totalPaise: number }[];
  },
  timeoutMs?: number,
) =>
  callServer<{ orders: Order[] }>(`${ORDERS_PATH}/orders/paid`, {
    method: 'POST',
    body,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });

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
    <PageHeader back={back} title={title}>
      {action}
    </PageHeader>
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

const STAGES: Record<Stage, Status> = {
  draft: 'queued',
  waiting: 'billDue',
  accepted: 'newOrder',
  preparing: 'seated',
  ready: 'ready',
  served: 'paid',
  collected: 'paid',
  cancelled: 'overdue',
};
const WHERE = {
  device: ['queued', 'Not sent yet'],
  held: ['billDue', 'For a manager'],
  refused: ['overdue', 'Refused'],
} as const;

/** Where the order is, and first of all whether the server has it. */
export function StageChip({ order }: { order: Order | ShownOrder }) {
  const { where = undefined, unsent = false } = order as Partial<ShownOrder>;
  if (where) return <Chip status={WHERE[where][0]} label={WHERE[where][1]} />;
  return (
    <span className="flex flex-col items-end gap-1">
      <Chip status={STAGES[order.stage]} label={STAGE_WORDS[order.stage]} />
      {unsent && <Chip status="queued" label="Not sent yet" />}
    </span>
  );
}

/** Why a button beside it is off. */
export function Reason({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="text-on-surface-variant">
      {children}
    </p>
  );
}

/** What staff should look at on this order, in plain words. */
export function Notes({ order }: { order: ShownOrder }) {
  if (order.notes.length === 0) return null;
  return (
    <div className="rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container">
      {order.where === 'held' && <p>A manager has to decide before this order counts.</p>}
      {order.notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      <a
        href={order.where === 'refused' ? '#/records' : '#/records/review'}
        className="flex min-h-touch items-center underline"
      >
        {order.where === 'refused' ? 'See what is on this device' : 'See what to check'}
      </a>
    </div>
  );
}

type Asked = NonNullable<ShownOrder['guests']>['waiting'][number];

function AskedDishes({ asked }: { asked: Asked }) {
  return (
    <p className="flex justify-between gap-3">
      <span className="min-w-0 break-words">{dishesText(asked.lines)}</span>
      <span className="shrink-0">{rupees(asked.totalPaise)}</span>
    </p>
  );
}

/** What waits, with the buttons to answer for the guests at the table, if QR ordering lets this person. */
function GuestAnswers({
  orderId,
  waiting,
  onDone,
}: {
  orderId: string;
  waiting: readonly Asked[];
  onDone: () => void;
}) {
  const toast = useToast();
  const { run, busy } = useSave();
  const path = qrOrderPath(orderId);
  const mayDecide = useFresh<{ mayDecide: boolean }>(path).data?.mayDecide;

  const answer = (changeId: string, how: 'confirm' | 'withdraw') =>
    void run(async () => {
      const about = `change ${changeId}`;
      try {
        await callServer(`${path}/changes/${changeId}/${how}`, { method: 'POST' });
        toast(how === 'confirm' ? 'Saved as confirmed at the table' : 'Taken back', { about });
      } catch (error) {
        const soldOut = error instanceof ServerError && error.code === 'ITEMS_REFUSED';
        toast(soldOut ? 'That is sold out now. Take it back.' : problemText(error), {
          failed: true,
          about,
        });
      }
      onDone();
    });

  const dishes = waiting.map((q) => (
    <div key={q.changeId} className="flex flex-col gap-2">
      <AskedDishes asked={q} />
      {mayDecide && (
        <div className="grid grid-cols-2 gap-3">
          <Button
            aria-label={`Confirmed at table: ${dishesText(q.lines)}`}
            disabled={busy}
            onClick={() => answer(q.changeId, 'confirm')}
          >
            Confirmed at table
          </Button>
          <Button
            look="secondary"
            aria-label={`Take back: ${dishesText(q.lines)}`}
            disabled={busy}
            onClick={() => answer(q.changeId, 'withdraw')}
          >
            Take back
          </Button>
        </div>
      )}
    </div>
  ));
  return (
    <>
      {dishes}
      {mayDecide === false && (
        <p>A manager, or whoever accepts QR orders here, can answer for them.</p>
      )}
    </>
  );
}

/** Dishes that are not on the order, because its guests have not said yes. */
export function ForGuests({
  order,
  canAnswer,
  onDone,
}: {
  order: ShownOrder;
  canAnswer: boolean;
  onDone: () => void;
}) {
  const { asks = false, waiting = [], declined = null } = order.guests ?? {};
  const online = useOnline();
  if (waiting.length === 0 && declined === null) return null;
  // What is still on this device has not been asked yet.
  const answers = canAnswer && asks && online && !order.unsent;
  return (
    <section
      aria-label="Waiting for the guests"
      className="flex flex-col gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      {waiting.length > 0 ? (
        <>
          <p className="text-label-lg">Waiting for the guests to say OK</p>
          {answers ? (
            <GuestAnswers orderId={order.orderId} waiting={waiting} onDone={onDone} />
          ) : (
            waiting.map((q) => <AskedDishes key={q.changeId} asked={q} />)
          )}
          <p>Not on the order and not in the kitchen yet.</p>
          {!asks && <p>QR ordering is off, so they cannot answer now.</p>}
        </>
      ) : (
        declined && <p>The guests said no to {dishesText(declined.lines)}.</p>
      )}
    </section>
  );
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
  value: V | undefined;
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

/** With Billing and Payments on, guests pay their bill, and that marks the orders on it as paid. */
export function usePaidOnBill(): boolean {
  const { isOn } = useSignedIn();
  return isOn('billing') && isOn('payments');
}

/** For whoever cannot make the bill. Everyone else has the button for it. */
export function PaidOnBill() {
  const { can } = useSignedIn();
  if (can('bills.issue')) return null;
  return (
    <p className="text-on-surface-variant">
      The cashier makes the bill. The money is taken on the bill.
    </p>
  );
}
