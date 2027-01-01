import { Button, ErrorState, Loading, useToast } from '@flicker/ui';
import { CloudOff } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { deviceProblem, isNoAnswer, ServerError, useOnline } from '../ui/index';

/** How long to wait for the server before giving up or keeping a change on the device. */
export const ANSWER_MS = 8_000;

export const CARD =
  'divide-y divide-outline-variant rounded-md border border-outline-variant bg-surface-bright';
export const ROW = 'flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left';

/** Why the server saved nothing, from a `409 { refusal }`. */
export const refusalOf = (
  error: unknown,
): ({ readonly reason: string } & Readonly<Record<string, unknown>>) | undefined =>
  error instanceof ServerError
    ? (error.body as { refusal?: { reason: string } } | undefined)?.refusal
    : undefined;

/** Plain words for what went wrong. `reasons` are the dock's own. */
export function sayProblem(error: unknown, reasons: Readonly<Record<string, string>>): string {
  const refusal = refusalOf(error);
  if (refusal) return reasons[refusal.reason] ?? 'That could not be saved.';
  if (isNoAnswer(error)) return 'No answer from the server. Trying again is safe.';
  return error instanceof ServerError ? error.message : deviceProblem(error);
}

export const Hint = ({ children }: { children: ReactNode }) => (
  <p className="text-on-surface-variant">{children}</p>
);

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
  const alone = isNoAnswer(error);
  return (
    <ErrorState
      title={alone ? 'No connection' : `Could not load ${what}`}
      action={<Button onClick={() => reload()}>Try again</Button>}
    >
      {alone ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

/** Said while there is no internet, on a screen that needs it. */
export function NeedsInternet({ children }: { children: ReactNode }) {
  if (useOnline()) return null;
  return (
    <p
      role="status"
      className="flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
    >
      <CloudOff aria-hidden className="size-5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** Sends one change at a time, and says what went wrong. */
export function useWork(reasons: Readonly<Record<string, string>>) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  async function run(
    work: () => Promise<void>,
    onProblem?: (text: string, error: unknown) => void,
  ) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      const text = sayProblem(error, reasons);
      if (onProblem) onProblem(text, error);
      else toast(text, { failed: true });
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return { run, busy };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
