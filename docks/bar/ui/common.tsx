import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useDevice,
  useDeviceRecords,
  useOnline,
} from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Field, Loading, useToast } from '@flicker/ui';
import { CloudOff } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BAR_PATH, whenText } from './model';

/** How long to wait for the server before something is kept on the device instead. */
const ANSWER_MS = 8_000;
export const PAGE = 'column flex flex-col gap-5';
export const LIST = 'panel-rows divide-y divide-outline-variant';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left';
export const SECOND =
  'inline-flex min-h-touch items-center rounded bg-surface-high px-4 text-label-lg';

const REFUSALS: Readonly<Record<string, string>> = {
  already_paid: 'This bill was paid already.',
  bottles_left: 'Its bottles were counted with the old size. Count them as 0 first.',
  closed_hours: 'Alcohol is not sold at this hour.',
  day_taken: 'That day is a dry day already.',
  drink_gone: 'One of these drinks left the list. Look at it again.',
  dry_day: 'Today is a dry day. No alcohol is sold.',
  id_used: 'This was already saved.',
  in_past: 'That day is over.',
  is_void: 'This bill is void.',
  legal_details_needed: 'The owner has to give the restaurant’s legal details first, in Settings.',
  month_over: 'The month of this bill is over, so it cannot be made void any more.',
  name_taken: 'There is a drink with this name already.',
  needs_approval: 'This needs a manager.',
  not_found: 'This is not there any more.',
  price_changed: 'A price changed. Look at it again.',
  rules_not_set: 'The owner has to set the age and the selling hours first.',
  tab_billed: 'This tab has its bill already.',
  tab_closed: 'This tab was paid or closed already.',
  tab_empty: 'There is nothing on this tab.',
  tab_full: 'This tab is full. Bill it and open a new one.',
  tab_not_empty: 'There is something on this tab.',
  too_many: 'The list is full. It holds 300 drinks.',
  total_changed: 'The total changed meanwhile. Look at it again.',
  wrong_sum: 'This is not what the bill comes to.',
};

export const refusalOf = (error: unknown): string | undefined =>
  error instanceof ServerError
    ? (error.body as { refusal?: { reason: string } } | undefined)?.refusal?.reason
    : undefined;

export function problemText(error: unknown): string {
  const reason = refusalOf(error);
  if (reason !== undefined) return REFUSALS[reason] ?? 'That could not be saved.';
  if (isNoAnswer(error)) {
    return 'No answer from the server. It may or may not have saved. Trying again is safe.';
  }
  return error instanceof ServerError ? error.message : deviceProblem(error);
}

export const Hint = ({ children }: { children: ReactNode }) => (
  <p className="text-on-surface-variant">{children}</p>
);

export const Problem = ({ text }: { text: string | undefined }) =>
  text && (
    <p role="alert" className="w-full rounded bg-error-container p-3 text-on-error-container">
      {text}
    </p>
  );

export function Waiting({ error, reload }: { error: ServerError | undefined; reload: () => void }) {
  if (!error) return <Loading onRetry={() => reload()} />;
  return (
    <ErrorState
      title={isNoAnswer(error) ? 'No connection' : 'Could not load this'}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {isNoAnswer(error) ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

/** A name and a sum, as on a bill. */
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
      className={`flex justify-between gap-3 ${strong ? 'items-baseline text-title' : ''} ${soft ? 'text-on-surface-variant' : ''}`}
    >
      <span className="min-w-0 break-words">{name}</span>
      <span className={`shrink-0 ${strong ? 'figure text-headline' : ''}`}>{value}</span>
    </p>
  );
}

export function OfflineNote({
  since,
  children,
}: {
  since?: number | undefined;
  children: ReactNode;
}) {
  if (useOnline()) return null;
  return (
    <p
      role="status"
      className="flex gap-2 rounded bg-secondary-container p-3 text-on-secondary-container print:hidden"
    >
      <CloudOff aria-hidden className="size-5 shrink-0" />
      <span>
        {children}
        {since !== undefined && ` Last updated ${whenText(new Date(since).toISOString())}.`}
      </span>
    </p>
  );
}

/** A heading with the rows that belong to it. Without rows there is no heading either. */
export function Group({
  title,
  count,
  note,
  children,
}: {
  title: string;
  count?: number;
  note?: string;
  children: ReactNode;
}) {
  if (count === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div>
        <h2 className="flex gap-2 text-title">
          {title}
          {count !== undefined && <span className="text-on-surface-variant">{count}</span>}
        </h2>
        {note !== undefined && <Hint>{note}</Hint>}
      </div>
      <ul className={LIST}>{children}</ul>
    </section>
  );
}

/** A name, a smaller line under it, and what stands at the end. */
export function Line({
  href,
  name,
  under,
  end,
}: {
  href?: string;
  name: ReactNode;
  under?: ReactNode;
  end?: ReactNode;
}) {
  const inside = (
    <>
      <span className="min-w-0 grow">
        <span className="block text-label-lg break-words">{name}</span>
        {under !== undefined && (
          <span className="block text-caption text-on-surface-variant">{under}</span>
        )}
      </span>
      {end !== undefined && <span className="shrink-0 text-right">{end}</span>}
    </>
  );
  return (
    <li>
      {href === undefined ? (
        <div className={ROW}>{inside}</div>
      ) : (
        <a href={href} className={ROW}>
          {inside}
        </a>
      )}
    </li>
  );
}

/** One of a few. The chosen one is black. */
export function Pick<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V | undefined;
  options: readonly { readonly value: V; readonly label: string }[];
  onChange: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((one) => (
        <button
          key={one.value}
          type="button"
          aria-pressed={one.value === value}
          onClick={() => onChange(one.value)}
          className="pick"
        >
          {one.label}
        </button>
      ))}
    </div>
  );
}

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

export const post = <T,>(path: string, recordId: string, body: object) =>
  callServer<T>(`${BAR_PATH}${path}`, {
    ...{ method: 'POST', recordId, timeoutMs: ANSWER_MS, body },
  });

/** The same id while the same thing is tried again, and a new one for anything else. */
export function useRecordId() {
  const last = useRef<{ what: string; id: string }>(undefined);
  return (what: object): string => {
    const text = JSON.stringify(what);
    if (last.current?.what !== text) last.current = { what: text, id: crypto.randomUUID() };
    return last.current.id;
  };
}

/** This device's records that the server does not have, and a fresh look once some were sent. */
export function useUnsent(reload: () => void) {
  const records = useDeviceRecords();
  const count = records?.filter((one) => one.state === 'waiting').length;
  const before = useRef(count);
  useEffect(() => {
    if (count !== undefined && before.current !== undefined && count < before.current) reload();
    before.current = count;
  }, [count, reload]);
  return records;
}

/** Why, in a few words: one of the usual reasons, or typed. Undefined until there is one. */
export function Why({
  usual,
  onChange,
}: {
  usual: readonly string[];
  onChange: (reason: string | undefined) => void;
}) {
  const [picked, setPicked] = useState<string>();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-label">Reason</p>
      <Pick
        label="Reason"
        value={picked}
        options={[...usual, OTHER].map((value) => ({ value, label: value }))}
        onChange={(value) => {
          setPicked(value);
          onChange(value === OTHER ? undefined : value);
        }}
      />
      {picked === OTHER && (
        <Field
          label="What happened"
          maxLength={120}
          autoComplete="off"
          onChange={(e) => onChange(e.target.value.trim() || undefined)}
        />
      )}
    </div>
  );
}
const OTHER = 'Other';

/**
 * Saves a round or a count on the server, and on this device when the server does not answer.
 * While something older still waits here it goes the same way, so that the order stays right.
 */
export function useSaveHere(unsent: number) {
  const device = useDevice();
  return async (kind: string, path: string, body: object, id: string): Promise<'sent' | 'kept'> => {
    if (device === undefined || (device.online() && unsent === 0)) {
      try {
        await post(path, id, body);
        return 'sent';
      } catch (error) {
        if (device === undefined || !isNoAnswer(error)) throw error;
      }
    }
    await device.save(kind, body, id);
    return 'kept';
  };
}

/** Buttons at the bottom, in reach while the page scrolls. */
export const Foot = ({ children }: { children: ReactNode }) => (
  <div className="footbar">{children}</div>
);

/** For what the server has to do. It is switched off without internet, and this says why. */
export const NeedsInternet = () =>
  useOnline() ? null : <Hint>This needs the internet. It is off right now.</Hint>;
