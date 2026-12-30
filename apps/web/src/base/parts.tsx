import { ServerError } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading } from '@flicker/ui';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { errorText } from './errors';
import { useHeld } from './hold';
import { isNoAnswer } from './sign-in';

export const LIST =
  'divide-y divide-outline-variant overflow-hidden rounded-md border border-outline-variant bg-surface-bright';
export const ROW =
  'flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left -outline-offset-2 hover:bg-surface-container';

/** A settings page: the way back, then the content. The app's header carries the title. */
export function Page({
  back = '#/settings',
  children,
}: {
  /** Null: there is nowhere to go back to. */
  back?: string | null | undefined;
  children: ReactNode;
}) {
  const held = useHeld();
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4">
      {!held && back !== null && (
        <a href={back} className="flex min-h-touch items-center gap-2 self-start text-primary">
          <ArrowLeft aria-hidden className="size-5" />
          Back
        </a>
      )}
      {children}
    </div>
  );
}

export function RowText({ title, note }: { title: ReactNode; note?: ReactNode }) {
  return (
    <span className="min-w-0 grow">
      <span className="block text-title">{title}</span>
      {note && <span className="block text-on-surface-variant">{note}</span>}
    </span>
  );
}

export function LinkRow({ href, title, note }: { href: string; title: string; note?: string }) {
  return (
    <li>
      <a href={href} className={ROW}>
        <RowText title={title} note={note} />
        <ChevronRight aria-hidden className="size-5 shrink-0 text-on-surface-variant" />
      </a>
    </li>
  );
}

/** Loading, no connection and failure, in place of a list that has not arrived. */
export function Waiting({ error, retry }: { error: ServerError | undefined; retry: () => void }) {
  if (!error) return <Loading />;
  return (
    <ErrorState
      title={isNoAnswer(error) ? 'No connection' : 'Could not load'}
      action={<Button onClick={retry}>Try again</Button>}
    >
      {errorText(error)}
    </ErrorState>
  );
}

export function Failure({ children }: { children: string | undefined }) {
  if (!children) return null;
  return (
    <p role="alert" className="rounded-md border border-error bg-error-container p-3">
      {children}
    </p>
  );
}

/** One thing sent to the server at a time, with what went wrong. */
export function useSend() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const send = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (caught) {
      setError(errorText(caught));
    }
    setBusy(false);
  };
  return { busy, error, send, setError };
}
