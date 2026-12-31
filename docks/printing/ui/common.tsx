import { isNoAnswer, ServerError, useOnline } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading, useToast } from '@flicker/ui';
import { CloudOff } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';

const REFUSALS: Readonly<Record<string, string>> = {
  name_taken: 'Another printer has this name. Choose a different one.',
  too_many_printers: 'There is no room for more printers. Remove one, or write to us.',
  outlet_needed: 'Add this printer on a device of the outlet it stands in.',
  printer_gone: 'This printer was removed.',
  other_outlet: 'This printer belongs to another outlet.',
  already_printed: 'It has printed meanwhile.',
  being_printed: 'It is being printed now.',
  no_longer_kept: 'What was on this slip is no longer kept.',
  customer_gone: 'This customer was deleted, so the slip is no longer kept.',
  not_for_tests: 'Print a new test instead.',
};
export const refusalOf = (error: unknown): string | undefined =>
  error instanceof ServerError
    ? (error.body as { refusal?: { reason?: string } } | undefined)?.refusal?.reason
    : undefined;

export function problemText(error: unknown): string {
  const reason = refusalOf(error);
  if (reason !== undefined) return REFUSALS[reason] ?? 'That could not be saved.';
  if (isNoAnswer(error)) return 'No answer from the server. Try again.';
  return error instanceof ServerError ? error.message : 'That did not work. Try again.';
}

/** One thing at a time, and what went wrong as a message. */
export function useWork() {
  const toast = useToast();
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  async function run(work: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast(problemText(error), { failed: true, about: 'printing' });
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return { run, busy };
}

export const CARD =
  'divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright';
export const Page = ({ children }: { children: ReactNode }) => (
  <div className="mx-auto flex w-full max-w-md flex-col gap-4 wrap-anywhere">{children}</div>
);
export const Hint = ({ children }: { children: ReactNode }) => (
  <p className="text-on-surface-variant">{children}</p>
);

export function OfflineNote() {
  if (useOnline()) return null;
  return (
    <p
      role="status"
      className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      <CloudOff aria-hidden className="size-5 shrink-0" />
      No internet. Slips print once it is back.
    </p>
  );
}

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

/** One of two or three, side by side. */
export function Pick<V extends string>({
  label,
  value,
  options,
  disabled = false,
  stacked = false,
  onChange,
}: {
  label: string;
  value: V;
  options: readonly (readonly [V, string])[];
  disabled?: boolean;
  /** Below each other, for longer words. */
  stacked?: boolean;
  onChange: (value: V) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1">
      <p aria-hidden className="text-label">
        {label}
      </p>
      <div className={stacked ? 'flex flex-col gap-2' : 'flex gap-2'}>
        {options.map(([key, text]) => (
          <button
            key={key}
            type="button"
            aria-pressed={value === key}
            disabled={disabled}
            onClick={() => onChange(key)}
            className={`min-h-touch flex-1 rounded-md border px-3 text-label-lg disabled:opacity-60 ${
              value === key
                ? 'border-primary bg-primary-container text-on-primary-container'
                : 'border-outline bg-surface-bright'
            }`}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}
