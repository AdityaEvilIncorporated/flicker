import { callServer, useOnline } from '@flicker/dock-sdk/ui';
import {
  ANSWER_MS,
  copyText,
  dinerAddress,
  GuestPicker,
  Hint,
  NeedsInternet,
  Problem,
  readRupees,
  sayProblem,
  useWork,
} from '@flicker/dock-sdk/counter';
import { Button, Field, Loading, PageHeader, QrDisplay, useToast } from '@flicker/ui';
import { useCallback, useEffect, useState } from 'react';
import {
  dinerPath,
  guestHref,
  nameOf,
  PATH,
  PRIZES,
  type BillRef,
  type BillView,
  type Kind,
  type MemberView,
} from './model';
import { REASONS } from './reasons';
import { Scan } from './Scan';
import { spendText } from './words';

/** What one paid bill brings: its scratch card, and a visit for a guest. */
export function BillPage({
  bill,
  canChange,
  onBack = () => window.history.back(),
}: {
  bill: BillRef;
  canChange: boolean;
  onBack?: () => void;
}) {
  const [view, setView] = useState<BillView>();
  const [failed, setFailed] = useState<string>();
  const about = JSON.stringify(bill);
  const load = useCallback(() => {
    setFailed(undefined);
    return callServer<BillView>(`${PATH}/bills/find`, {
      ...{ method: 'POST', body: { bill: JSON.parse(about) as BillRef }, timeoutMs: ANSWER_MS },
    }).then(setView, (error: unknown) => setFailed(sayProblem(error, REASONS)));
  }, [about]);
  useEffect(() => void load(), [load]);

  const game = (kind: Kind) => view?.games.find((g) => g.kind === kind);
  const [scratch, streak, referral] = [game('scratch'), game('streak'), game('referral')];
  const mayPlay = canChange && view?.problem === null;
  const nothing =
    view && !view.card && !view.visit && (view.problem !== null || view.games.length === 0);
  return (
    <>
      <PageHeader back={onBack} title="Games for this bill" />
      <NeedsInternet>No internet. Games need a connection.</NeedsInternet>
      {failed !== undefined && (
        <>
          <Problem text={failed} />
          <Button onClick={() => void load()}>Try again</Button>
        </>
      )}
      {!view && failed === undefined && <Loading />}
      {nothing && (
        <section className="panel flex flex-col gap-3 p-4">
          <p className="text-body-lg">
            {view.problem === null
              ? 'No game is running now.'
              : (REASONS[view.problem] ?? 'This bill cannot be played for.')}
          </p>
          {view.problem === 'bill_not_paid' && (
            <Button look="secondary" onClick={() => void load()}>
              Look again
            </Button>
          )}
        </section>
      )}
      {view?.card ? (
        <GivenCard card={view.card} />
      ) : (
        scratch &&
        mayPlay && (
          <NewCard
            bill={bill}
            fits={scratch.fits}
            minSpendPaise={scratch.minSpendPaise}
            onGiven={(card) => view && setView({ ...view, card })}
          />
        )
      )}
      {view?.visit ? (
        <section aria-labelledby="who" className="panel flex flex-col gap-1 p-4">
          <h2 id="who" className="text-title">
            {nameOf(view.visit.guest)}
          </h2>
          <Hint>This bill is noted for them.</Hint>
          <a
            href={`${guestHref(view.visit.guest.memberId)}/${view.visit.visitId}`}
            className="flex min-h-touch items-center text-label-lg text-primary underline"
          >
            See their prizes
          </a>
        </section>
      ) : (
        (streak || referral) &&
        mayPlay && (
          <NoteGuest
            bill={bill}
            friends={referral}
            onNoted={(guest) => (window.location.hash = guestHref(guest.memberId))}
          />
        )
      )}
    </>
  );
}

function NewCard({
  bill,
  fits,
  minSpendPaise,
  onGiven,
}: {
  bill: BillRef;
  fits: boolean;
  minSpendPaise: number | null;
  onGiven: (card: { place: string; code: string }) => void;
}) {
  const online = useOnline();
  const { run, busy } = useWork(REASONS);
  // One id for this bill on this page: whatever arrives twice is one card.
  const [id] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  return (
    <section aria-labelledby="card" className="panel flex flex-col gap-3 p-4">
      <h2 id="card" className="text-title">
        Scratch card
      </h2>
      <Problem text={problem} />
      {fits ? (
        <Button
          busy={busy}
          disabled={!online}
          onClick={() =>
            void run(async () => {
              setProblem(undefined);
              const { card } = await callServer<{ card: { place: string; code: string } }>(
                `${PATH}/cards`,
                { method: 'POST', body: { id, bill }, timeoutMs: ANSWER_MS },
              );
              onGiven(card);
            }, setProblem)
          }
        >
          Give a scratch card
        </Button>
      ) : (
        <Hint>{spendText(minSpendPaise)}</Hint>
      )}
    </section>
  );
}

function GivenCard({ card }: { card: { readonly place: string; readonly code: string } }) {
  const toast = useToast();
  const link = `${dinerAddress(window.location)}${dinerPath('card', card.place, card.code)}`;
  return (
    <section aria-labelledby="card" className="panel flex flex-col gap-3 p-4">
      <h2 id="card" className="text-title">
        Let the guest scan their card
      </h2>
      <QrDisplay value={link} label="The guest’s scratch card" />
      <Button
        look="secondary"
        onClick={() =>
          void copyText(link).then((ok) =>
            toast(ok ? 'Address copied' : 'Could not copy', { failed: !ok }),
          )
        }
      >
        Copy the address
      </Button>
    </section>
  );
}

/** A guest from the list or a new one, with who brought them if somebody did. */
function NoteGuest({
  bill,
  friends,
  onNoted,
}: {
  bill: BillRef;
  friends: BillView['games'][number] | undefined;
  onNoted: (guest: MemberView) => void;
}) {
  const { run, busy } = useWork(REASONS);
  const [id] = useState(() => crypto.randomUUID());
  const [problem, setProblem] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [invitedBy, setInvitedBy] = useState<string>();
  const note = (customerId: string) =>
    void run(async () => {
      setProblem(undefined);
      const { guest } = await callServer<{ guest: MemberView }>(`${PATH}/visits`, {
        ...{ method: 'POST', timeoutMs: ANSWER_MS },
        body: { id, bill, customerId, invitedBy: invitedBy ?? null },
      });
      onNoted(guest);
    }, setProblem);
  const scanGuest = (code: string) =>
    void run(async () => {
      setProblem(undefined);
      const { guest } = await callServer<{ guest: MemberView | null }>(`${PATH}/find`, {
        ...{ method: 'POST', body: { guest: code } },
      });
      if (guest === null || guest.deleted) setProblem('This code is not from this restaurant.');
      // Outside of this work, which ends first.
      else setTimeout(() => note(guest.customerId));
    }, setProblem);
  if (asking) {
    return (
      <section aria-labelledby="who" className="panel flex flex-col gap-3 p-4">
        <h2 id="who" className="text-title">
          The friend’s invitation
        </h2>
        <Scan
          what={['invite']}
          label="Scan the invitation"
          onRead={({ code }) => {
            setInvitedBy(code);
            setAsking(false);
          }}
        />
        <Button look="quiet" onClick={() => setAsking(false)}>
          Without an invitation
        </Button>
      </section>
    );
  }
  return (
    <section aria-labelledby="who" className="panel flex flex-col gap-3 p-4">
      <h2 id="who" className="text-title">
        {invitedBy === undefined ? 'Whose bill is it?' : 'Who is the new guest?'}
      </h2>
      <Problem text={problem} />
      {invitedBy !== undefined ? (
        <div className="flex items-center justify-between gap-3">
          <p>Both get a prize, if this guest was never here before.</p>
          <Button look="quiet" onClick={() => setInvitedBy(undefined)}>
            Remove
          </Button>
        </div>
      ) : (
        friends?.fits && (
          <Button look="secondary" disabled={busy} onClick={() => setAsking(true)}>
            They came with an invitation
          </Button>
        )
      )}
      <GuestPicker busy={busy} onPick={({ id: customerId }) => note(customerId)} />
      {invitedBy === undefined && (
        <Scan
          what={['guest']}
          label="Scan the guest’s code"
          busy={busy}
          onRead={({ code }) => scanGuest(code)}
        />
      )}
    </section>
  );
}

/** Only where Billing is off: the bill is made elsewhere, and staff type its number and amount. */
export function TypedBill({ canChange }: { canChange: boolean }) {
  const [reference, setReference] = useState('');
  const [amount, setAmount] = useState('');
  const [bill, setBill] = useState<BillRef>();
  const spentPaise = readRupees(amount);
  if (bill) {
    return <BillPage bill={bill} canChange={canChange} onBack={() => setBill(undefined)} />;
  }
  return (
    <>
      <PageHeader back={PRIZES} title="Play for a bill" />
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (spentPaise) setBill({ reference, spentPaise });
        }}
      >
        <Field
          label="Bill number"
          autoComplete="off"
          maxLength={30}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
        />
        <Field
          label="What the guest paid"
          prefix="₹"
          inputMode="decimal"
          autoComplete="off"
          maxLength={12}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        <Button type="submit" disabled={!spentPaise || !/[a-z0-9]/i.test(reference)}>
          Next
        </Button>
      </form>
    </>
  );
}
