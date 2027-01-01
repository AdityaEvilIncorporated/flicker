import { deviceProblem, isNoAnswer, ServerError } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, KeyCap, Loading, useToast } from '@flicker/ui';
import { useRef, useState, type ReactNode } from 'react';
import { rupees } from './model';

/** How long to wait for the server before a payment is kept on the device instead. */
export const ANSWER_MS = 8_000;
export const CARD = 'panel-rows divide-y divide-outline-variant';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left';

const REFUSALS: Readonly<Record<string, string>> = {
  bill_missing: 'This bill has not arrived yet. Try again in a moment.',
  bill_void: 'This bill is void, so nothing is to pay on it.',
  claim_answered: 'Somebody has just answered this.',
  claim_over: 'That is more than what is to pay.',
  claim_maybe_taken: 'A UPI payment of the same amount is written down already.',
  due_changed: 'What is to pay has changed. Look at the new amount.',
  given_back: 'Part of this was given back to the guest, so it cannot be taken back.',
  id_used: 'This was already saved.',
  more_than_over: 'That is more than the guest paid too much.',
  needs_approval: 'A manager has to allow this. Enter the PIN again.',
  no_billing: 'Billing is off, so no payment can be saved.',
  paid_more: 'That is more than what is to pay.',
  reversed_already: 'This payment was already taken back.',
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

/** A name and an amount, as on paper. */
export const Pair = ({
  name,
  paise,
  strong = false,
}: {
  name: ReactNode;
  paise: number;
  strong?: boolean;
}) => (
  <p className={`flex justify-between gap-3 ${strong ? 'text-title' : ''}`}>
    <span className="min-w-0 break-words">{name}</span>
    <span className="shrink-0">{rupees(paise)}</span>
  </p>
);

/** Choices side by side. */
export function Pick<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V | undefined;
  /** The value, its word and, if it has one, its key. */
  options: readonly (readonly [V, string, string?])[];
  onChange: (value: V) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`grid gap-2 ${options.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}
    >
      {options.map(([key, text, shortcut]) => (
        <button
          key={key}
          type="button"
          aria-pressed={value === key}
          aria-keyshortcuts={shortcut}
          onClick={() => onChange(key)}
          className="pick"
        >
          {text}
          {shortcut && <KeyCap keys={shortcut} />}
        </button>
      ))}
    </div>
  );
}

/** Sends one change at a time. */
export function useOneAtATime() {
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  async function run(work: () => Promise<void>, onProblem: (error: unknown) => void) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      onProblem(error);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return { run, busy };
}

/** The same in the staff app, which can say what went wrong by itself. */
export function useWork() {
  const toast = useToast();
  const { run, busy } = useOneAtATime();
  return {
    busy,
    run: (
      work: () => Promise<void>,
      onProblem = (error: unknown) => {
        toast(problemText(error), { failed: true });
      },
    ) => run(work, onProblem),
  };
}
