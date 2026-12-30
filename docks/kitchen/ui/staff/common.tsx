import { useOnline, type ServerError } from '@flicker/dock-sdk/ui';
import { Button, ErrorState, Loading } from '@flicker/ui';
import { ArrowLeft, CloudOff, QrCode, ScanLine } from 'lucide-react';
import type { ReactNode } from 'react';
import { useCanSave } from './data';
import { onlySlips, type SlipsReach, type Station } from './model';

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

const clock = (at: number) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    // Not from today: say which day.
    ...(Date.now() - at < 12 * 3_600_000 ? {} : { day: 'numeric', month: 'short' }),
  }).format(at);

/** Says plainly what still works without an answer from the server, and how old the screen is. */
export function ConnectionNote({
  error,
  loadedAt,
  looking = false,
  locked = false,
}: {
  error: ServerError | undefined;
  loadedAt?: number;
  /** A page that saves nothing on the device. */
  looking?: boolean;
  /** Nobody is signed in, so nothing can be scanned. */
  locked?: boolean;
}) {
  const online = useOnline();
  const can = useCanSave(error);
  if (can.reaches) return null;
  const taps = locked || (can.taps && !looking);
  return (
    <div role="alert" className={`${WARNING} flex-col`}>
      <p className="flex gap-2">
        <CloudOff aria-hidden className="size-5 shrink-0" />
        <span>
          {online ? 'The server does not answer.' : 'No internet.'}{' '}
          {taps
            ? 'New orders do not arrive by themselves: scan them from the waiter’s phone. What you tap is saved here and sent later.'
            : 'Nothing can be saved, and new orders do not show.'}
          {loadedAt !== undefined &&
            loadedAt > 0 &&
            ` This is what the server had at ${clock(loadedAt)}.`}
        </span>
      </p>
      {taps && !locked && (
        <span className="flex flex-wrap gap-2">
          <a href="#/records/scan" className={LINK}>
            <ScanLine aria-hidden className="size-5" />
            Scan an order
          </a>
          <a href="#/records/send" className={LINK}>
            <QrCode aria-hidden className="size-5" />
            Pass on by QR
          </a>
        </span>
      )}
    </div>
  );
}

export function SlipWarning({
  stations,
  slips,
}: {
  stations: readonly Station[];
  slips: SlipsReach | undefined;
}) {
  if (slips === undefined || slips === 'printed') return null;
  return stations.filter(onlySlips).map((s) => (
    <p key={s.id} role="status" className={WARNING}>
      {slips === 'off'
        ? `${s.name} only has printed slips on, and nothing prints them. Nothing reaches it: turn on its screen or voice.`
        : `${s.name} only has printed slips on, and no printer is set up for the kitchen. Nothing reaches it: add a printer, or turn on its screen or voice.`}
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
