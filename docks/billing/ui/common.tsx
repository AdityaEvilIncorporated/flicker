import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useDevice,
  useOnline,
} from '@flicker/dock-sdk/ui';
import { Button, Chip, ErrorState, Loading, useToast } from '@flicker/ui';
import { ArrowLeft, CloudOff } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { keepBills } from './kept';
import { clockText, dayText, type Bill } from './model';
import { REFUSALS } from './reasons';
import type { ShownBill } from './shown';

/** How long to wait for the server before a change is kept on the device instead. */
export const ANSWER_MS = 8_000;

export interface Refusal {
  readonly reason: string;
  readonly last?: number;
  readonly billId?: string;
  readonly number?: string;
}
export const refusalOf = (error: unknown): Refusal | undefined =>
  error instanceof ServerError
    ? (error.body as { refusal?: Refusal } | undefined)?.refusal
    : undefined;

export function problemText(error: unknown): string {
  const refusal = refusalOf(error);
  if (refusal) return REFUSALS[refusal.reason] ?? 'That could not be saved.';
  if (isNoAnswer(error)) {
    return 'No answer from the server. It may or may not have saved. Trying again is safe.';
  }
  return error instanceof ServerError ? error.message : deviceProblem(error);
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
      title={isNoAnswer(error) ? 'No connection' : `Could not load ${what}`}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {isNoAnswer(error) ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

/** Said on every screen while there is no internet. */
export function OfflineNote({
  since,
  children,
}: {
  since?: number | undefined;
  children: ReactNode;
}) {
  if (useOnline()) return null;
  const at = since === undefined ? undefined : new Date(since).toISOString();
  return (
    <p
      role="status"
      className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      <CloudOff aria-hidden className="size-5 shrink-0" />
      <span>
        {children}
        {at !== undefined && ` Last updated ${dayText(at)}, ${clockText(at)}.`}
      </span>
    </p>
  );
}

/** Back, the page's name, and at most one thing beside it. */
export function Header({
  back,
  title,
  action,
}: {
  back?: string | (() => void);
  title: string;
  action?: ReactNode;
}) {
  const look = '-ml-3 grid size-touch shrink-0 place-items-center';
  const arrow = <ArrowLeft aria-hidden className="size-5" />;
  return (
    <div className="flex min-h-touch items-center gap-2">
      {typeof back === 'string' && (
        <a href={back} aria-label="Back" className={look}>
          {arrow}
        </a>
      )}
      {typeof back === 'function' && (
        <button type="button" onClick={back} aria-label="Back" className={look}>
          {arrow}
        </button>
      )}
      <h2 className="min-w-0 grow truncate text-title">{title}</h2>
      {action}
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

export const Hint = ({ children }: { children: ReactNode }) => (
  <p className="text-on-surface-variant">{children}</p>
);

export const CARD =
  'divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left';
/** Stays in reach above the bottom bar while the page scrolls. */
export const FOOT =
  'sticky bottom-16 z-[5] -mx-4 flex flex-col gap-2 border-t border-outline-variant bg-surface px-4 py-3 lg:bottom-0';

/** A name and an amount, as on paper. */
export function Pair({
  name,
  value,
  strong = false,
  soft = false,
}: {
  name: ReactNode;
  value: ReactNode;
  strong?: boolean;
  soft?: boolean;
}) {
  return (
    <p
      className={`flex justify-between gap-3 ${strong ? 'text-title' : ''} ${soft ? 'text-on-surface-variant' : ''}`}
    >
      <span className="min-w-0 break-words">{name}</span>
      <span className="shrink-0">{value}</span>
    </p>
  );
}

/** Two choices side by side. */
export function Pick<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V;
  options: readonly (readonly [V, string])[];
  onChange: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="grid grid-cols-2 gap-2">
      {options.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
          className={`min-h-touch rounded-md border px-3 text-label-lg ${
            value === key
              ? 'border-primary bg-primary-container text-on-primary-container'
              : 'border-outline bg-surface-bright'
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

const WHERE = {
  device: ['queued', 'Not sent'],
  held: ['billDue', 'For a manager'],
  refused: ['overdue', 'Refused'],
} as const;

/** What staff have to know of a bill at a glance. Nothing for a usual one. */
export function BillChip({ bill }: { bill: ShownBill }) {
  if (bill.where) return <Chip status={WHERE[bill.where][0]} label={WHERE[bill.where][1]} />;
  if (bill.void) return <Chip status="overdue" label="Void" />;
  if (bill.unsent) return <Chip status="queued" label="Not sent" />;
  return bill.notes.length > 0 ? <Chip status="billDue" label="Check" /> : null;
}

/** Opens a page in the place of this one, so that going back does not do the same thing again. */
export const openInstead = (href: string) => window.location.replace(href);

/** Sends one change at a time, and says what went wrong. */
export function useWork() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  async function run(work: () => Promise<void>, onProblem?: (error: unknown) => void) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      if (onProblem) onProblem(error);
      else toast(problemText(error), { failed: true });
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return { run, busy };
}

/**
 * A change that also works without internet. The same id goes to the server and, when it does not
 * answer, onto the device, so it happens once whatever arrived.
 */
export function useChange() {
  const device = useDevice();
  const ids = useRef(new Map<string, string>());
  return async (
    { path, body, unsent }: { path: string; body: object; unsent: boolean },
    record: { kind: string; body: object },
  ): Promise<'sent' | 'here'> => {
    const key = `${path} ${JSON.stringify(body)}`;
    const recordId = ids.current.get(key) ?? crypto.randomUUID();
    ids.current.set(key, recordId);
    // What is on the device already goes first, or the server would not know the bill yet.
    if (!device || (device.online() && !unsent)) {
      try {
        const timeout = device ? { timeoutMs: ANSWER_MS } : {};
        const { bill } = await callServer<{ bill?: Bill }>(path, {
          method: 'POST',
          body,
          recordId,
          ...timeout,
        });
        if (bill) await keepBills(device, [bill]);
        ids.current.delete(key);
        return 'sent';
      } catch (error) {
        if (!device || !isNoAnswer(error)) throw error;
      }
    }
    await device.save(record.kind, record.body, recordId);
    ids.current.delete(key);
    return 'here';
  };
}
