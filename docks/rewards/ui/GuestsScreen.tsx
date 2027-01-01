import {
  callServer,
  replacePage,
  useServer,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import {
  CARD,
  Hint,
  NeedsInternet,
  Problem,
  ROW,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import { PageHeader } from '@flicker/ui';
import { useState } from 'react';
import { FindGuest, type Person } from './Choose';
import { SellCredit } from './Credit';
import { GuestPage } from './GuestPage';
import { guestHref, GUESTS, nameOf, PATH, RULES, type MemberView, type Ready } from './model';
import { REASONS } from './reasons';
import { TypedBill } from './TypedBill';
import { pointsText } from './words';

/** The list, one guest, or the guest for one bill: what follows `guests/` says which. */
export default function GuestsScreen({ canChange, rest }: ScreenProps) {
  const [first = '', second = ''] = rest.split('/');
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4">
      {first === 'for' && second !== '' && canChange ? (
        <GuestFor key={second} billId={second} />
      ) : first === 'new' && canChange ? (
        <TypedBill customerId={second} />
      ) : first === 'credit' && second !== '' && canChange ? (
        <SellCredit key={second} customerId={second} />
      ) : ['', 'for', 'new', 'credit'].includes(first) ? (
        <Start canChange={canChange} />
      ) : (
        <GuestPage key={first} memberId={first} canChange={canChange} />
      )}
    </div>
  );
}

/** Whose bill this is. Found or new, they are noted at once. */
function GuestFor({ billId }: { billId: string }) {
  const [problem, setProblem] = useState<string>();
  // One id for this bill on this page: whatever arrives twice is one visit.
  const [id] = useState(() => crypto.randomUUID());
  const { run, busy } = useWork(REASONS);
  return (
    <>
      <PageHeader back={() => window.history.back()} title="Which guest?" />
      <NeedsInternet>No internet. Add the guest once it is back.</NeedsInternet>
      <Problem text={problem} />
      <FindGuest
        busy={busy}
        onGuest={({ customerId }) =>
          void run(async () => {
            setProblem(undefined);
            const { guest } = await callServer<{ guest: MemberView }>(`${PATH}/visits`, {
              method: 'POST',
              body: { id, customerId, billId },
            });
            replacePage(guestHref(guest.memberId));
          }, setProblem)
        }
      />
    </>
  );
}

function Start({ canChange }: { canChange: boolean }) {
  const { can, isOn } = useSignedIn();
  const [problem, setProblem] = useState<string>();
  const { run, busy } = useWork(REASONS);
  const { data, error, reload } = useServer<{ guests: MemberView[]; total: number }>(
    `${PATH}/guests?limit=20`,
    { live: true },
  );
  const { data: rules } = useServer<{ rules: object | null }>(`${PATH}/points`);
  const { data: ready } = useServer<Ready>(`${PATH}/ready`);
  const byBill = isOn('billing');
  const toSell = ready?.toSell === true;

  const open = ({ customerId }: Person) =>
    void run(async () => {
      setProblem(undefined);
      const { guest } = await callServer<{ guest: MemberView | null }>(`${PATH}/guests/find`, {
        method: 'POST',
        body: { customerId },
      });
      if (guest !== null) window.location.hash = guestHref(guest.memberId);
      else if (canChange && !byBill) window.location.hash = `${GUESTS}/new/${customerId}`;
      else if (canChange && toSell) window.location.hash = `${GUESTS}/credit/${customerId}`;
      else setProblem('They have no points yet. Open their bill and add them from there.');
    }, setProblem);

  return (
    <>
      <NeedsInternet>No internet. Points need a connection.</NeedsInternet>
      {rules?.rules === null && (
        <div className="flex flex-col gap-1">
          <p className="text-title">Points are not set up yet</p>
          {can('docks.manage') ? (
            <a
              href={RULES}
              className="flex min-h-touch items-center text-label-lg text-primary underline"
            >
              Choose what a bill brings
            </a>
          ) : (
            <Hint>A manager can do it in Points rules.</Hint>
          )}
        </div>
      )}
      <Problem text={problem} />
      <FindGuest busy={busy} mayAdd={canChange && (!byBill || toSell)} onGuest={open} />
      {!data ? (
        <Waiting error={error} reload={reload} what="the guests" />
      ) : data.guests.length === 0 ? (
        <Hint>
          {byBill
            ? 'No guests yet. Open a bill and tap Add to a guest’s points.'
            : 'No guests yet. Find or add your first one.'}
        </Hint>
      ) : (
        <section aria-labelledby="newest" className="flex flex-col gap-2">
          <h2 id="newest" className="flex items-baseline justify-between text-title">
            Newest guests
            <span className="text-body text-on-surface-variant">{data.total} in all</span>
          </h2>
          <ul className={CARD}>
            {data.guests.map((guest) => (
              <li key={guest.memberId}>
                <a href={guestHref(guest.memberId)} className={`${ROW} justify-between`}>
                  <span className="min-w-0 truncate text-label-lg">{nameOf(guest)}</span>
                  <span className="shrink-0 text-on-surface-variant">
                    {pointsText(guest.points)}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
