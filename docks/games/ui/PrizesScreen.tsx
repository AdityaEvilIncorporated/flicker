import { callServer, useServer, useSignedIn, type ScreenProps } from '@flicker/dock-sdk/ui';
import {
  GuestPicker,
  Hint,
  NeedsInternet,
  Problem,
  sayProblem,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import { Button, Loading, PageHeader } from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import { BillPage, TypedBill } from './BillPage';
import { GuestPage } from './GuestPage';
import {
  guestHref,
  nameOf,
  PATH,
  PRIZES,
  ROW,
  ROWS,
  SETUP,
  type Kind,
  type MemberView,
  type Scanned,
  type WinView,
} from './model';
import { CardPrize } from './Prize';
import { REASONS } from './reasons';
import { Scan } from './Scan';

interface Found {
  readonly guest: MemberView | null;
  readonly card: { readonly prize: WinView | null } | null;
}
const find = (body: { card: string } | { guest: string } | { customerId: string }) =>
  callServer<Found>(`${PATH}/find`, { method: 'POST', body });

/** The start, one bill, one card or one guest: what follows `prizes/` says which. */
export default function PrizesScreen({ canChange, canFinish, rest }: ScreenProps) {
  const [first = '', second = ''] = rest.split('/');
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      {first === 'for' && second !== '' ? (
        <BillPage key={second} bill={{ billId: second }} canChange={canChange} />
      ) : first === 'card' && second !== '' ? (
        <CardPage key={second} code={second} canFinish={canFinish} />
      ) : first === 'typed' ? (
        <TypedBill canChange={canChange} />
      ) : first === '' || first === 'for' || first === 'card' ? (
        <Start canChange={canChange} />
      ) : (
        <GuestPage
          key={first}
          memberId={first}
          visitId={second === '' ? undefined : second}
          canChange={canChange}
          canFinish={canFinish}
        />
      )}
    </div>
  );
}

/** What one card won, in its own address, so that the phone's back button leads out of it. */
function CardPage({ code, canFinish }: { code: string; canFinish: boolean }) {
  const [found, setFound] = useState<Found>();
  const [problem, setProblem] = useState<string>();
  const load = useCallback(() => {
    setProblem(undefined);
    return find({ card: code }).then(setFound, (error: unknown) =>
      setProblem(sayProblem(error, REASONS)),
    );
  }, [code]);
  useEffect(() => void load(), [load]);
  return (
    <>
      <PageHeader back={PRIZES} title="Scratch card" />
      {problem !== undefined && (
        <>
          <Problem text={problem} />
          <Button onClick={() => void load()}>Try again</Button>
        </>
      )}
      {!found && problem === undefined && <Loading />}
      {found && !found.card && <Hint>This code is not from this restaurant.</Hint>}
      {found?.card && (
        <CardPrize prize={found.card.prize} canGive={canFinish} onDone={() => void load()} />
      )}
    </>
  );
}

function Start({ canChange }: { canChange: boolean }) {
  const { can, isOn } = useSignedIn();
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork(REASONS);
  const { data: ready } = useServer<{ setUp: boolean; running: Kind[] }>(`${PATH}/ready`, {
    live: true,
  });
  const { data, error, reload } = useServer<{
    guests: { memberId: string; name: string | null; deleted: boolean; open: number }[];
    total: number;
  }>(`${PATH}/guests?limit=20`, { live: true });
  const byBill = isOn('billing');

  const look = ({ kind, code }: Scanned) =>
    void run(async () => {
      setProblem(undefined);
      const found = kind === 'guest' ? undefined : await find({ card: code });
      if (found?.card) {
        window.location.hash = `${PRIZES}/card/${code}`;
        return;
      }
      const { guest } = await find({ guest: code });
      if (guest) window.location.hash = guestHref(guest.memberId);
      else setProblem('This code is not from this restaurant.');
    }, setProblem);

  return (
    <>
      <NeedsInternet>No internet. Games and prizes need a connection.</NeedsInternet>
      {ready?.setUp === false && (
        <section className="panel flex flex-col gap-1 p-4">
          <h2 className="text-title">No game is set up yet</h2>
          {can('docks.manage') ? (
            <a
              href={SETUP}
              className="flex min-h-touch items-center text-label-lg text-primary underline"
            >
              Choose a game and its prizes
            </a>
          ) : (
            <Hint>A manager can do it in Games.</Hint>
          )}
        </section>
      )}
      <Problem text={problem} />
      <section aria-labelledby="prize" className="panel flex flex-col gap-3 p-4">
        <h2 id="prize" className="text-title">
          A guest has a prize
        </h2>
        <Scan what={['card', 'guest']} label="Scan the guest’s code" busy={busy} onRead={look} />
      </section>
      {canChange && !byBill && (ready?.running.length ?? 0) > 0 && (
        <Button onClick={() => (window.location.hash = `${PRIZES}/typed`)}>Play for a bill</Button>
      )}
      <section aria-labelledby="guests" className="flex flex-col gap-3">
        <h2 id="guests" className="text-title">
          Guests
        </h2>
        <GuestPicker
          busy={busy}
          mayAdd={false}
          onPick={({ id }) =>
            void run(async () => {
              setProblem(undefined);
              const { guest } = await find({ customerId: id });
              if (guest) window.location.hash = guestHref(guest.memberId);
              else setProblem('They have not played yet. Open their paid bill and add them there.');
            }, setProblem)
          }
        />
        {!data ? (
          <Waiting error={error} reload={reload} what="the guests" />
        ) : data.guests.length === 0 ? (
          <Hint>Guests come here once a bill is noted for them.</Hint>
        ) : (
          <>
            <ul aria-label="Newest guests" className={ROWS}>
              {data.guests.map((guest) => (
                <li key={guest.memberId}>
                  <a href={guestHref(guest.memberId)} className={`${ROW} justify-between`}>
                    <span className="min-w-0 truncate text-label-lg">{nameOf(guest)}</span>
                    {guest.open > 0 && (
                      <span className="shrink-0 text-on-surface-variant">
                        {guest.open === 1 ? '1 prize' : `${guest.open} prizes`}
                      </span>
                    )}
                  </a>
                </li>
              ))}
            </ul>
            {data.total > data.guests.length && (
              <Hint>
                The newest {data.guests.length} of {data.total}. Search for the others.
              </Hint>
            )}
          </>
        )}
      </section>
    </>
  );
}
