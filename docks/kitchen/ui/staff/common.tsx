import type { ServerError } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading } from '@flicker/ui';
import { ArrowLeft, CloudOff } from 'lucide-react';
import type { ReactNode } from 'react';
import { useOnline } from './data';
import { hearsNothing, type Station } from './model';

export function Waiting({ error, reload }: { error: ServerError | undefined; reload: () => void }) {
  if (!error) return <Loading />;
  return (
    <ErrorState
      title={error.code === 'OFFLINE' ? 'No connection' : 'Could not load the kitchen'}
      action={<Button onClick={reload}>Try again</Button>}
    >
      {error.code === 'OFFLINE' ? 'Check the internet, then try again.' : error.message}
    </ErrorState>
  );
}

const WARNING =
  'flex gap-2 rounded-md border border-secondary bg-secondary-container p-3 text-body-lg text-on-secondary-container';

/** Says plainly that nothing can be saved, and that what is shown may be old. */
export function ConnectionNote({
  error,
  loadedAt,
}: {
  error: ServerError | undefined;
  loadedAt?: number;
}) {
  const online = useOnline();
  if (online && !error) return null;
  const at =
    loadedAt === undefined
      ? undefined
      : new Intl.DateTimeFormat('en-IN', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(loadedAt);
  return (
    <p role="alert" className={WARNING}>
      <CloudOff aria-hidden className="size-5 shrink-0" />
      {online ? 'The server does not answer.' : 'No internet.'} Nothing can be saved, and new orders
      do not show.{at && ` This is what there was at ${at}.`}
    </p>
  );
}

export function SlipWarning({ stations }: { stations: readonly Station[] }) {
  return stations.filter(hearsNothing).map((s) => (
    <p key={s.id} role="status" className={WARNING}>
      {s.name} only has printed slips on, and printing is not built yet. Nothing reaches it: turn on
      its screen or voice.
    </p>
  ));
}

export function Header({
  back,
  title,
  children,
}: {
  back?: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-touch flex-wrap items-center gap-2">
      {back !== undefined && (
        <a
          href={back}
          aria-label="Back"
          className="-ml-3 grid size-touch shrink-0 place-items-center"
        >
          <ArrowLeft aria-hidden className="size-6" />
        </a>
      )}
      <h2 className="min-w-0 grow text-heading">{title}</h2>
      {children}
    </div>
  );
}

export const LINK =
  'inline-flex min-h-touch items-center justify-center gap-2 rounded border border-outline bg-surface-bright px-4 text-label-lg';
export const CARDS = 'grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3';
export const BIG = 'min-h-16 text-title';
export const BOARD = '#/d/kitchen/board';
