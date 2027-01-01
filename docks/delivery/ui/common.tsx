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
import { DELIVERY_PATH, readRupees, whenText } from './model';

/** How long to wait for the server before something is kept on the device instead. */
const ANSWER_MS = 8_000;
export const PAGE = 'column flex flex-col gap-5';
export const LIST = 'panel-rows divide-y divide-outline-variant';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left';
export const SECOND =
  'inline-flex min-h-touch items-center rounded bg-surface-high px-4 text-label-lg';

const REFUSALS: Readonly<Record<string, string>> = {
  cash_handed_in: 'The cash of this delivery was handed in already.',
  customer_needed: 'An address needs a name or a number.',
  held_changed: 'The rider has another sum by now. Look again.',
  id_used: 'This was already saved.',
  in_orders: 'This came from Orders. Change or cancel it there.',
  moved_on: 'Somebody was faster. Look at it again.',
  no_rider: 'This person cannot carry it right now.',
  not_found: 'This is not there any more.',
  not_ticked: 'Tick everything that is in the packet first.',
  not_yours: 'This run is with somebody else now.',
  number_taken: 'This order number is in the log already.',
  own_cash: 'Somebody else has to count the cash that you carried.',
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
  callServer<T>(`${DELIVERY_PATH}${path}`, {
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

/**
 * Saves something on the server, and on this device when the server does not answer.
 * While something older still waits here it goes the same way, so that the order stays right.
 */
export function useSaveHere(unsent: number) {
  const device = useDevice();
  return async (
    kind: string,
    path: string,
    body: object,
    id: string,
    /** What waits on the device, when that is less than what the server takes. */
    onDevice: object = body,
  ): Promise<'sent' | 'kept'> => {
    if (device === undefined || (device.online() && unsent === 0)) {
      try {
        await post(path, id, body);
        return 'sent';
      } catch (error) {
        if (device === undefined || !isNoAnswer(error)) throw error;
      }
    }
    await device.save(kind, onDevice, id);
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

export const RupeeField = ({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  hint?: string;
}) => (
  <Field
    label={label}
    prefix="₹"
    inputMode="decimal"
    autoComplete="off"
    maxLength={12}
    value={value}
    error={value !== '' && readRupees(value) === undefined ? 'Check the amount' : undefined}
    {...(hint === undefined ? {} : { hint })}
    onChange={(e) => onChange(e.target.value)}
  />
);

/** A link in a list, in green because it goes somewhere. */
export const Go = ({ href, children }: { href: string; children: ReactNode }) => (
  <li>
    <a href={href} className={`${ROW} text-label-lg text-primary`}>
      {children}
    </a>
  </li>
);

/** A word on the left and a sum on the right. */
export const Sum = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-3">
    <dt className="text-on-surface-variant">{name}</dt>
    <dd className="text-label-lg">{children}</dd>
  </div>
);
