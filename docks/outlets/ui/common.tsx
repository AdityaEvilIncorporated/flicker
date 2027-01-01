import {
  callServer,
  isNoAnswer,
  ServerError,
  useOnline,
  type ServerError as Failure,
} from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Field, Loading, useToast } from '@flicker/ui';
import { ChevronRight } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { OUTLETS_PATH, refusalOf, refusalText, type Typed } from './model';

export const PAGE = 'column flex flex-col gap-5';
export const LIST = 'panel-rows divide-y divide-outline-variant';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left';

export function problemText(error: unknown): string {
  const refusal = refusalOf(error);
  if (refusal !== undefined) return refusalText(refusal);
  if (isNoAnswer(error)) {
    return 'No answer from the server. It may or may not have saved. Trying again is safe.';
  }
  return error instanceof ServerError ? error.message : 'That did not work. Try again.';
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
export const NeedsInternet = () =>
  useOnline() ? null : <Hint>This needs the internet. It is off right now.</Hint>;

export function Waiting({ error, reload }: { error: Failure | undefined; reload: () => void }) {
  if (!error) return <Loading onRetry={reload} />;
  return (
    <ErrorState
      title={isNoAnswer(error) ? 'No connection' : 'Could not load this'}
      action={<Button onClick={reload}>Try again</Button>}
    >
      {isNoAnswer(error) ? 'Check the internet, then try again.' : problemText(error)}
    </ErrorState>
  );
}

/** A name, a smaller line under it, and what stands at the end. It leads on, or opens something. */
export function Line({
  href,
  onClick,
  name,
  under,
  end,
}: {
  href?: string;
  onClick?: () => void;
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
      {end !== undefined && <span className="shrink-0 text-right text-label-lg">{end}</span>}
      {(href !== undefined || onClick !== undefined) && (
        <ChevronRight aria-hidden className="size-5 shrink-0" />
      )}
    </>
  );
  return (
    <li>
      {href !== undefined ? (
        <a href={href} className={ROW}>
          {inside}
        </a>
      ) : onClick !== undefined ? (
        <button type="button" onClick={onClick} className={ROW}>
          {inside}
        </button>
      ) : (
        <div className={ROW}>{inside}</div>
      )}
    </li>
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

/** The same id while the same thing is tried again, and a new one for anything else. */
export function useSend() {
  const ids = useRef(new Map<string, string>());
  return async <T,>(
    path: string,
    body: { readonly id?: string; readonly [field: string]: unknown },
    method: 'POST' | 'PATCH' = 'POST',
  ): Promise<T> => {
    const what = JSON.stringify([method, path, body]);
    const recordId = body.id ?? ids.current.get(what) ?? crypto.randomUUID();
    ids.current.set(what, recordId);
    const answer = await callServer<T>(`${OUTLETS_PATH}${path}`, { method, recordId, body });
    ids.current.delete(what);
    return answer;
  };
}

/** The boxes for one price. Parcel and delivery are there where the dish is sold that way. */
export function PriceFields({
  typed,
  wrong,
  channels,
  perKg,
  menuPrice,
  onChange,
}: {
  typed: Typed;
  wrong: Partial<Record<keyof Typed, string>>;
  channels: readonly string[];
  perKg: boolean;
  /** What counts while the first box is empty. */
  menuPrice?: string;
  onChange: (typed: Typed) => void;
}) {
  const box = (key: keyof Typed, label: string, rest: { hint?: string; placeholder?: string }) => (
    <Field
      label={perKg ? `${label} per kg` : label}
      prefix="₹"
      inputMode="decimal"
      autoComplete="off"
      value={typed[key]}
      error={wrong[key]}
      onChange={(e) => onChange({ ...typed, [key]: e.target.value })}
      {...rest}
    />
  );
  const same = { placeholder: 'Same as above' };
  return (
    <div className="flex flex-col gap-3">
      {box('price', channels.includes('dine_in') ? 'Dine-in' : 'Price', {
        ...(menuPrice === undefined ? {} : { hint: `Empty: the menu price, ${menuPrice}` }),
      })}
      {(channels.includes('parcel') || typed.parcel !== '') && box('parcel', 'Parcel', same)}
      {(channels.includes('delivery') || typed.delivery !== '') &&
        box('delivery', 'Delivery', same)}
    </div>
  );
}
