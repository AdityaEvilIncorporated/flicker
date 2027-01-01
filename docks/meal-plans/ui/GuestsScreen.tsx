import {
  callServer,
  useOnline,
  useServer,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import {
  CodeCamera,
  GuestPicker,
  Hint,
  NeedsInternet,
  Problem,
  useWork,
  Waiting,
  type PickedGuest,
} from '@flicker/dock-sdk/counter';
import { Button } from '@flicker/ui';
import { useState } from 'react';
import type { Time } from '../rules';
import { GuestPage } from './GuestPage';
import {
  guestHref,
  isOpen,
  nameOf,
  PATH,
  PLANS,
  REASONS,
  readCode,
  type GuestView,
  type Plan,
} from './model';
import { LINE, LIST, PAGE, Words } from './parts';
import { SellPage } from './SellPage';
import { mealsText, timesText } from './words';

/** Finding a guest, one guest, or a new plan for them: what follows `guests/` says which. */
export default function GuestsScreen({ canChange, canFinish, rest }: ScreenProps) {
  const [guestId = '', what = ''] = rest.split('/');
  return (
    <div className={PAGE}>
      {guestId === '' ? (
        <Start canChange={canChange} />
      ) : what === 'new' && canChange ? (
        <SellPage key={guestId} guestId={guestId} />
      ) : (
        <GuestPage key={guestId} guestId={guestId} canSell={canChange} canServe={canFinish} />
      )}
    </div>
  );
}

function Start({ canChange }: { canChange: boolean }) {
  const [scanning, setScanning] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork(REASONS);
  const { can } = useSignedIn();
  const online = useOnline();
  const offers = useServer<{ plans: Plan[] }>(`${PATH}/plans`).data?.plans;
  const work = (task: () => Promise<void>) => {
    setProblem(undefined);
    void run(task, setProblem);
  };
  const find = async (wanted: { code: string } | { customerId: string }) =>
    (
      await callServer<{ guest: GuestView | null }>(`${PATH}/guests/find`, {
        ...{ method: 'POST', body: wanted },
      })
    ).guest;
  const open = (guestId: string) => void (window.location.hash = guestHref(guestId));
  const pick = ({ id: customerId }: PickedGuest) =>
    work(async () => {
      const known = await find({ customerId });
      if (known !== null) return open(known.guestId);
      if (!canChange) return setProblem('They have no meal plan.');
      const { guest } = await callServer<{ guest: GuestView }>(`${PATH}/guests`, {
        ...{ method: 'POST', body: { id: crypto.randomUUID(), customerId } },
      });
      open(guest.guestId);
    });

  if (offers?.length === 0) {
    return (
      <>
        <p className="text-title">No meal plan is set up yet</p>
        {can('docks.manage') ? (
          <a href={PLANS} className="flex min-h-touch items-center text-label-lg text-primary">
            Add the first plan
          </a>
        ) : (
          <Hint>A manager can add one in Meal plans you sell.</Hint>
        )}
      </>
    );
  }
  return (
    <>
      <NeedsInternet>No internet. Meals can be used when it is back.</NeedsInternet>
      <Problem text={problem} />
      {scanning ? (
        <>
          <CodeCamera
            read={readCode}
            onRead={(code) => {
              setScanning(false);
              work(async () => {
                const guest = await find({ code });
                if (guest === null) setProblem('This code is not from this restaurant.');
                else open(guest.guestId);
              });
            }}
          />
          <Button look="secondary" onClick={() => setScanning(false)}>
            Search instead
          </Button>
        </>
      ) : (
        <>
          <Button busy={busy} disabled={!online} onClick={() => setScanning(true)}>
            Scan the guest’s code
          </Button>
          <GuestPicker busy={busy} mayAdd={canChange} onPick={pick} />
          <Today />
          <Newest />
        </>
      )}
    </>
  );
}

function Today() {
  const { data } = useServer<{ today: { time: Time; count: number }[] }>(`${PATH}/today`, {
    live: true,
  });
  const had = data?.today.filter((one) => one.count > 0) ?? [];
  if (had.length === 0) return null;
  return (
    <section aria-label="Used today" className="flex flex-col gap-2">
      <h2 className="text-title">Used today</h2>
      <dl className="panel grid grid-cols-3 gap-2 p-4">
        {had.map((one) => (
          <div key={one.time}>
            <dt className="text-on-surface-variant">{timesText([one.time])}</dt>
            <dd className="figure text-headline">{one.count}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const standing = ({ passes }: GuestView): string => {
  const open = passes.filter(isOpen);
  if (open.length === 0) return 'No plan now';
  if (open.every((one) => one.state === 'paused')) return 'Paused';
  return `${mealsText(open.reduce((sum, one) => sum + one.left, 0))} left`;
};

function Newest() {
  const { data, error, reload } = useServer<{ guests: GuestView[]; total: number }>(
    `${PATH}/guests?limit=30`,
    { live: true },
  );
  if (!data) return <Waiting error={error} reload={reload} what="the guests" />;
  if (data.total === 0) return <Hint>Nobody has a plan yet. Search for a guest to add one.</Hint>;
  return (
    <section aria-label="Newest guests" className="flex flex-col gap-2">
      <h2 className="flex justify-between gap-2 text-title">
        Newest guests
        <span className="text-body text-on-surface-variant">{data.total} in all</span>
      </h2>
      <ul className={LIST}>
        {data.guests.map((guest) => (
          <li key={guest.guestId}>
            <a href={guestHref(guest.guestId)} className={LINE}>
              <Words
                name={nameOf(guest)}
                end={<span className="text-on-surface-variant">{standing(guest)}</span>}
              />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
