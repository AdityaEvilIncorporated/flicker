import { LiveProvider, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { CircleCheck, CookingPot, WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useVisit } from './visit';

interface Board {
  readonly ready: readonly string[];
  readonly preparing: readonly string[];
}

const clock = new Intl.DateTimeFormat('en-IN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
  timeZone: 'Asia/Kolkata',
});

/** Asked again even when nothing was heard, in case the connection died without saying so. */
const CHECK_MS = 5 * 60_000;

/** Token numbers for a TV, readable from across the room. No names, ever. */
export default function PickupScreen({ rest }: ScreenProps) {
  const visit = useVisit(rest);
  useEffect(() => {
    document.title = visit.restaurant ? `${visit.restaurant} · Pickup` : 'Pickup';
  }, [visit.restaurant]);
  useAwake();
  useDark();

  return (
    <div className="fixed inset-0 z-30 flex flex-col overflow-hidden bg-surface text-on-surface">
      {visit.problem === 'gone' || visit.problem === 'off' ? (
        <p className="m-auto p-6 text-center text-headline">
          {visit.problem === 'gone'
            ? 'This address no longer works. Ask for the new one.'
            : 'The pickup screen is switched off.'}
        </p>
      ) : visit.visitId ? (
        <LiveProvider value={visit.feed}>
          <Tokens visitId={visit.visitId} restaurant={visit.restaurant} renew={visit.renew} />
        </LiveProvider>
      ) : (
        <p role="status" className="m-auto text-headline">
          {visit.problem ? 'No connection. Trying again.' : 'Opening…'}
        </p>
      )}
    </div>
  );
}

function Tokens({
  visitId,
  restaurant,
  renew,
}: {
  visitId: string;
  restaurant: string;
  renew: () => void;
}) {
  const { data, error, reload } = useServer<Board>(`/api/visits/${visitId}/docks/orders/board`, {
    live: true,
  });
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 15_000);
    const check = setInterval(() => reload({ background: true }), CHECK_MS);
    return () => {
      clearInterval(tick);
      clearInterval(check);
    };
  }, [reload]);
  useEffect(() => {
    if (error?.status === 401) renew();
  }, [error, renew]);

  return (
    <>
      <header className="flex items-center justify-between gap-4 border-b border-outline-variant px-6 py-4">
        <h1 className="min-w-0 truncate text-headline">{restaurant}</h1>
        <p className="flex items-center gap-3 text-headline">
          {error && (
            <span role="status" className="flex items-center gap-2 text-title">
              <WifiOff aria-hidden className="size-6" /> Reconnecting
            </span>
          )}
          <time>{clock.format(now)}</time>
        </p>
      </header>
      <div className="grid min-h-0 grow grid-cols-1 gap-4 p-4 sm:grid-cols-2">
        <Column
          title="Ready to collect"
          icon={<CircleCheck aria-hidden className="size-8" />}
          tokens={data?.ready}
          big
        />
        <Column
          title="Preparing"
          icon={<CookingPot aria-hidden className="size-8" />}
          tokens={data?.preparing}
        />
      </div>
    </>
  );
}

function Column({
  title,
  icon,
  tokens,
  big = false,
}: {
  title: string;
  icon: React.ReactNode;
  tokens: readonly string[] | undefined;
  big?: boolean;
}) {
  return (
    <section
      aria-label={title}
      className={`flex min-h-0 flex-col gap-4 rounded-lg border p-4 ${big ? 'border-on-surface border-2' : 'border-outline-variant'}`}
    >
      <h2 className="flex items-center gap-3 text-headline uppercase">
        {icon}
        {title}
      </h2>
      <ul className="flex flex-wrap content-start gap-4 overflow-hidden">
        {/* The newest ready ones first, so that a long wait never pushes them off the screen. */}
        {(big ? [...(tokens ?? [])].reverse() : (tokens ?? [])).map((token) => (
          <li
            key={token}
            className={`rounded-md bg-surface-low px-6 py-3 font-bold leading-tight tabular-nums ${big ? 'text-[clamp(2.5rem,6vw,6rem)]' : 'text-[clamp(1.75rem,3vw,3rem)]'}`}
          >
            {token}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Dark whatever the TV is set to: it shows all day in a dining room. */
function useDark() {
  useEffect(() => {
    const root = document.documentElement;
    const before = root.dataset['theme'];
    root.dataset['theme'] = 'dark';
    return () => {
      if (before === undefined) delete root.dataset['theme'];
      else root.dataset['theme'] = before;
    };
  }, []);
}

/** Asks the TV or tablet not to dim, where the browser allows it. */
function useAwake() {
  useEffect(() => {
    const ask = () => {
      if (document.visibilityState === 'visible') {
        navigator.wakeLock?.request('screen').catch(() => undefined);
      }
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => document.removeEventListener('visibilitychange', ask);
  }, []);
}
