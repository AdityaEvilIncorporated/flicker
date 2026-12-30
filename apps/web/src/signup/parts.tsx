import { leaveTo } from '@flicker/dock-sdk/ui';
import { Button, cx } from '@flicker/ui';
import { ArrowLeft, CircleAlert } from 'lucide-react';
import { createContext, useContext, useState, type FormEvent, type ReactNode } from 'react';
import { wordsFor } from './api';

/** Who is signed in, and the way out. */
export const AccountContext = createContext<{ email: string; signOut: () => void } | undefined>(
  undefined,
);

export function Page({
  bar = 'Sign up',
  step,
  title,
  lead,
  onBack = () => leaveTo('#/'),
  beside,
  children,
}: {
  /** What the arrow is beside. */
  bar?: string;
  step?: string | undefined;
  title: string;
  lead?: string | undefined;
  /** One step back. Left out: to the start page. */
  onBack?: () => void;
  /** The other half of a wide screen. */
  beside?: ReactNode;
  children: ReactNode;
}) {
  const account = useContext(AccountContext);
  const who = account && (
    <>
      <span className="wrap-anywhere">{account.email}</span>
      <button
        type="button"
        className="min-h-touch shrink-0 underline underline-offset-4"
        onClick={account.signOut}
      >
        Sign out
      </button>
    </>
  );
  return (
    <>
      <header className="flex min-h-14 items-center gap-1 border-b border-outline-variant px-4 py-1">
        <button
          type="button"
          aria-label="Back"
          onClick={onBack}
          className="-ml-3 grid size-touch shrink-0 place-items-center rounded"
        >
          <ArrowLeft aria-hidden className="size-5" />
        </button>
        <p className="grow text-title">{bar}</p>
        {step && (
          <p className={cx('text-on-surface-variant', beside !== undefined && 'lg:hidden')}>
            {step}
          </p>
        )}
        {who && <div className="ml-4 hidden items-center gap-3 lg:flex">{who}</div>}
      </header>
      <div
        className={cx('mx-auto grid w-full', beside !== undefined && 'lg:max-w-5xl lg:grid-cols-2')}
      >
        <main className="mx-auto flex w-full max-w-md flex-col gap-4 p-4 py-6 wrap-anywhere">
          <div>
            <h1 className="text-headline">{title}</h1>
            {lead && <p className="mt-1 text-body-lg text-on-surface-variant">{lead}</p>}
          </div>
          {children}
        </main>
        {beside && (
          <aside className="mx-auto hidden w-full max-w-sm self-start py-6 lg:block">
            {beside}
          </aside>
        )}
      </div>
      {who && (
        <div className="mx-auto flex w-full max-w-md items-center justify-between gap-3 px-4 pb-6 text-on-surface-variant lg:hidden">
          {who}
        </div>
      )}
    </>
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
