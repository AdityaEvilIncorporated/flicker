import { ANSWER_MS, refusalOf } from '@flicker/dock-sdk/counter';
import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useOnline,
} from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading } from '@flicker/ui';
import { useRef, useState, type ReactNode } from 'react';
import { PATH } from './model';

export const PAGE = 'column flex flex-col gap-5';
export const LIST = 'panel-rows divide-y divide-outline-variant';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left';
export const NOTE = 'rounded bg-secondary-container p-3 text-on-secondary-container';

const REFUSALS: Readonly<Record<string, string>> = {
  cancelled: 'This event was cancelled.',
  changed_meanwhile: 'Somebody changed this quote meanwhile. Go back and look at it again.',
  customer_deleted: 'This customer was deleted, so nothing more can be quoted.',
  day_in_past: 'The day of this event is over. Change the day first.',
  day_to_come: 'That day is still to come.',
  id_used: 'Something changed. Go back and try again.',
  more_than_left: 'That is more than is left to pay.',
  more_than_paid: 'That is more than they paid.',
  composition: 'Under the composition scheme no GST may be charged. Choose No GST.',
  no_gstin: 'GST needs the restaurant’s GST number. The owner can add it in Settings.',
  no_price: 'Give at least one price.',
  not_agreed: 'The customer has not agreed yet.',
  nothing_changed: 'Nothing is different from the last version.',
  returned_already: 'Some of this money was given back already.',
  tax_ended: 'This GST rate is not in use any more. Change the quote first.',
  too_large: 'This comes to more than can be worked out.',
  valid_in_past: 'The offer has ended. Change the last day to agree first.',
};

export function problemText(error: unknown): string {
  const reason = refusalOf(error)?.reason;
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
/** Everything here is kept on the server only. */
export const NeedsInternet = () =>
  useOnline() ? null : (
    <p role="status" className={`${NOTE} print:hidden`}>
      No internet. What you see may be old, and nothing can be changed.
    </p>
  );

export function Waiting({ error, reload }: { error: ServerError | undefined; reload: () => void }) {
  if (!error) return <Loading onRetry={() => reload()} />;
  const isAlone = isNoAnswer(error);
  return (
    <ErrorState
      title={isAlone ? 'No connection' : 'Could not load this'}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {isAlone ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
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

/** Sends one change at a time, and keeps what went wrong to show it in the page. */
export function useWork() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const working = useRef(false);
  async function run(work: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (error) {
      setProblem(problemText(error));
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return { run, busy, problem, forget: () => setProblem(undefined) };
}

export const post = <T,>(path: string, body: object, recordId?: string) =>
  callServer<T>(`${PATH}${path}`, {
    ...{ method: 'POST', timeoutMs: ANSWER_MS, body },
    ...(recordId === undefined ? {} : { recordId }),
  });
