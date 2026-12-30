import { Button } from '@flicker/ui';
import { ArrowLeft, CircleAlert } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { wordsFor } from './api';

export function Page({
  step,
  title,
  lead,
  onBack,
  children,
}: {
  step?: string | undefined;
  title: string;
  lead?: string | undefined;
  /** One step back. */
  onBack?: () => void;
  children: ReactNode;
}) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-col gap-4 p-4 py-6 wrap-anywhere">
      <div>
        {(onBack || step) && (
          <div className="flex min-h-touch items-center">
            {onBack && (
              <button
                type="button"
                aria-label="Back"
                onClick={onBack}
                className="-ml-3 grid size-touch shrink-0 place-items-center rounded"
              >
                <ArrowLeft aria-hidden className="size-5" />
              </button>
            )}
            {step && <p className="text-label text-primary">{step}</p>}
          </div>
        )}
        <h1 className="text-headline">{title}</h1>
        {lead && <p className="mt-1 text-on-surface-variant">{lead}</p>}
      </div>
      {children}
    </main>
  );
}

export function Problem({ children }: { children: string | undefined }) {
  if (!children) return null;
  return (
    <p role="alert" className="flex items-center gap-2 text-label">
      <CircleAlert aria-hidden className="size-4 shrink-0 text-error" />
      {children}
    </p>
  );
}

/** Runs one request at a time and keeps what went wrong. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = (work: () => Promise<unknown>, words: (e: unknown) => string = wordsFor) => {
    setBusy(true);
    setError(undefined);
    work()
      .catch((e: unknown) => setError(words(e)))
      .finally(() => setBusy(false));
  };
  return { busy, error, run };
}

export function Form({
  children,
  submit,
  busy,
  disabled,
  onSubmit,
}: {
  children: ReactNode;
  /** What the button says. */
  submit: string;
  busy: boolean;
  disabled?: boolean;
  onSubmit: () => void;
}) {
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
      <Button type="submit" busy={busy} disabled={disabled} block>
        {submit}
      </Button>
    </form>
  );
}
