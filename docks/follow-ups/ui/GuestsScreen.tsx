import {
  callServer,
  useDevice,
  useOnline,
  useServer,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import {
  CARD,
  GuestPicker,
  Hint,
  NeedsInternet,
  Problem,
  ROW,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import { Button, Empty, PageHeader } from '@flicker/ui';
import { useState } from 'react';
import { GuestPage } from './GuestPage';
import { dayOf, GUESTS, nameOf, PATH, type GuestView } from './model';
import { REASONS } from './reasons';
import { Upload } from './Upload';

/** The list, those who stopped, a file, or one guest: what follows `guests/` says which. */
export default function GuestsScreen({ canChange, canFinish, rest }: ScreenProps) {
  const { can } = useSignedIn();
  const [first = ''] = rest.split('/');
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      {first === '' ? (
        <List canChange={canChange} />
      ) : first === 'stopped' ? (
        <Stopped />
      ) : first === 'file' && canChange && can('docks.manage') ? (
        <Upload />
      ) : (
        <GuestPage key={first} guestId={first} canChange={canChange} canFinish={canFinish} />
      )}
    </div>
  );
}

const SAYS = { yes: 'Gets messages', no: 'No messages', never: 'Not asked yet' } as const;

function List({ canChange }: { canChange: boolean }) {
  const { can } = useSignedIn();
  const online = useOnline();
  const onDevice = useDevice() !== undefined;
  const [limit, setLimit] = useState(20);
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork(REASONS);
  const { data, error, reload } = useServer<{ guests: GuestView[]; total: number }>(
    `${PATH}/guests?limit=${limit}`,
    { live: true },
  );
  const open = (customerId: string) =>
    void run(async () => {
      setProblem(undefined);
      const { guest } = await callServer<{ guest: GuestView | null }>(
        `${PATH}/guests${canChange ? '' : '/find'}`,
        { method: 'POST', body: { customerId } },
      );
      if (guest === null) setProblem('There is nothing about this guest here.');
      else window.location.hash = `${GUESTS}/${guest.guestId}`;
    }, setProblem);
  return (
    <>
      <NeedsInternet>No internet. Guests need a connection.</NeedsInternet>
      <Problem text={problem} />
      <GuestPicker busy={busy} mayAdd={canChange} onPick={({ id }) => open(id)} />
      {!data ? (
        <Waiting error={error} reload={reload} what="the guests" />
      ) : data.guests.length === 0 ? (
        <Empty title="No guests yet">
          Find or add one above.{' '}
          {can('docks.manage') ? 'You can also add many at once from a file.' : ''}
        </Empty>
      ) : (
        <section aria-labelledby="newest" className="flex flex-col gap-2">
          <h2 id="newest" className="flex items-baseline justify-between text-title">
            Newest guests
            <span className="text-body text-on-surface-variant">{data.total} in all</span>
          </h2>
          <ul className={CARD}>
            {data.guests.map((guest) => (
              <li key={guest.guestId}>
                <a href={`${GUESTS}/${guest.guestId}`} className={`${ROW} justify-between`}>
                  <span className="min-w-0 truncate text-label-lg">{nameOf(guest)}</span>
                  {!guest.deleted && (
                    <span className="shrink-0 text-on-surface-variant">{SAYS[guest.messages]}</span>
                  )}
                </a>
              </li>
            ))}
          </ul>
          {data.total > limit && limit < 200 && (
            <Button look="secondary" onClick={() => setLimit(200)}>
              Show more
            </Button>
          )}
          {limit === 200 && data.total > 200 && <Hint>Find older ones by name or number.</Hint>}
        </section>
      )}
      <ul className={CARD}>
        <li>
          <a href={`${GUESTS}/stopped`} className={`${ROW} text-label-lg`}>
            Who stopped messages
          </a>
        </li>
        {can('docks.manage') && canChange && online && (
          <li>
            <a href={`${GUESTS}/file`} className={`${ROW} text-label-lg`}>
              Add guests from a file
            </a>
          </li>
        )}
      </ul>
      {!onDevice && canChange && (
        <Hint>A guest’s yes is taken on a device of the restaurant, or comes with a file.</Hint>
      )}
    </>
  );
}

interface StoppedGuest {
  readonly guestId: string;
  readonly name: string | null;
  readonly by: 'guest' | 'staff';
  readonly at: string;
}

function Stopped() {
  const { data, error, reload } = useServer<{ stopped: StoppedGuest[]; next: string | null }>(
    `${PATH}/stopped?limit=200`,
    { live: true },
  );
  return (
    <>
      <PageHeader back={GUESTS} title="Who stopped messages" />
      {!data ? (
        <Waiting error={error} reload={reload} what="the list" />
      ) : data.stopped.length === 0 ? (
        <Empty title="Nobody has stopped messages">
          Every message has a link to stop. If a guest answers STOP instead, open the guest and
          switch messages off.
        </Empty>
      ) : (
        <>
          <Hint>They get nothing any more, also not through a file.</Hint>
          <ul aria-label="Guests who stopped" className={CARD}>
            {data.stopped.map((one) => (
              <li key={one.guestId}>
                <a href={`${GUESTS}/${one.guestId}`} className={`${ROW} justify-between`}>
                  <span className="min-w-0 truncate text-label-lg">{nameOf(one)}</span>
                  <span className="shrink-0 text-on-surface-variant">
                    {one.by === 'staff' ? 'Told staff, ' : ''}
                    {dayOf(one.at)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
          {data.next !== null && <Hint>These are the newest 200.</Hint>}
        </>
      )}
    </>
  );
}
