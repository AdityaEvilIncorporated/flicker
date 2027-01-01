import { callServer, useOnline, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import {
  CARD,
  copyText,
  dayInWords,
  dinerAddress,
  Hint,
  ManagerYes,
  NeedsInternet,
  Problem,
  ROW,
  rupees,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import { Button, Loading, PageHeader, QrDisplay, Select, Sheet, useToast } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { GuestCredit } from './Credit';
import { GUESTS, nameOf, PATH, timeText, type MemberView, type Visit } from './model';
import { REASONS } from './reasons';
import { pointsText } from './words';

/** One guest: what they have, and what each bill brought and used. */
export function GuestPage({ memberId, canChange }: { memberId: string; canChange: boolean }) {
  const { data, error, reload } = useServer<{ guest: MemberView }>(`${PATH}/guests/${memberId}`, {
    live: true,
  });
  const visits = useServer<{ visits: Visit[]; total: number }>(
    `${PATH}/guests/${memberId}/visits?limit=50`,
    { live: true },
  );
  const { isOn } = useSignedIn();
  const online = useOnline();
  const [showing, setShowing] = useState(false);
  const [removing, setRemoving] = useState<Visit>();
  const guest = data?.guest;
  if (!guest) {
    return (
      <>
        <PageHeader back={GUESTS} title="Guest" />
        <Waiting error={error} reload={reload} what="the guest" />
      </>
    );
  }
  const changes = canChange && online && !guest.deleted;
  return (
    <>
      <PageHeader back={GUESTS} title={nameOf(guest)} />
      <NeedsInternet>No internet. The points may have changed.</NeedsInternet>
      <section aria-label="Points" className="flex flex-col gap-1">
        <p className="figure text-display">{pointsText(guest.points)}</p>
        {guest.points < 0 ? (
          <Hint>They used points of a bill that was refunded. The next bills make up for it.</Hint>
        ) : (
          guest.points > 0 && <Hint>Worth {rupees(guest.worthPaise)} off a bill.</Hint>
        )}
        {guest.ending && (
          <Hint>
            {guest.ending.points === guest.points ? 'They' : pointsText(guest.ending.points)} can be
            used until {dayInWords(guest.ending.lastDay)}.
          </Hint>
        )}
        {guest.level !== null && <Hint>Level: {guest.level}</Hint>}
      </section>
      {changes && !isOn('billing') && (
        <Button onClick={() => (window.location.hash = `${GUESTS}/new/${guest.customerId}`)}>
          Add a bill
        </Button>
      )}
      {!guest.deleted && (
        <Button look="secondary" disabled={!online} onClick={() => setShowing(true)}>
          Show their page to the guest
        </Button>
      )}
      <GuestCredit guest={guest} canChange={canChange} reload={reload} />
      <section aria-labelledby="visits" className="flex flex-col gap-2">
        <h2 id="visits" className="text-title">
          Bills
        </h2>
        {!visits.data ? (
          <Waiting error={visits.error} reload={visits.reload} what="the bills" />
        ) : visits.data.visits.length === 0 ? (
          <Hint>No bills yet.</Hint>
        ) : (
          <ul className={CARD}>
            {visits.data.visits.map((visit) => (
              <VisitRow
                key={visit.id}
                visit={visit}
                onRemove={changes && visit.ended === null ? () => setRemoving(visit) : undefined}
              />
            ))}
          </ul>
        )}
      </section>
      {showing && <ShowSheet memberId={memberId} onClose={() => setShowing(false)} />}
      {removing && (
        <RemoveSheet
          visit={removing}
          onClose={() => setRemoving(undefined)}
          onDone={() => {
            setRemoving(undefined);
            reload();
            visits.reload();
          }}
        />
      )}
    </>
  );
}

/** What a bill did to the points. */
function visitText({ ended, earned, used, billId }: Visit): string {
  if (ended === 'bill_void') return 'Bill cancelled';
  if (ended !== null) return 'Removed';
  const parts = [
    used > 0 ? `used ${used}` : undefined,
    earned > 0 ? `got ${earned}` : undefined,
  ].filter((p) => p !== undefined);
  if (parts.length > 0) return parts.join(', ').replace(/^./, (c) => c.toUpperCase());
  return billId === null ? 'No points' : 'No points yet';
}

function VisitRow({ visit, onRemove }: { visit: Visit; onRemove: (() => void) | undefined }) {
  const when = timeText(visit.at);
  const words = (
    <span className="flex min-w-0 grow flex-col">
      <span className="text-label-lg">{visitText(visit)}</span>
      <span className="text-on-surface-variant">
        {when}
        {visit.spentPaise === null ? '' : `, ${rupees(visit.spentPaise)}`}
      </span>
    </span>
  );
  return (
    <li className={ROW}>
      {words}
      {onRemove && (
        <Button look="quiet" aria-label={`Remove the bill of ${when}`} onClick={onRemove}>
          Remove
        </Button>
      )}
    </li>
  );
}

const WHY = [
  { value: 'wrong_guest', label: 'Wrong guest' },
  { value: 'mistake', label: 'A mistake' },
  { value: 'misuse', label: 'Misuse' },
] as const;

function RemoveSheet({
  visit,
  onClose,
  onDone,
}: {
  visit: Visit;
  onClose: () => void;
  onDone: () => void;
}) {
  const { can } = useSignedIn();
  const { run, busy } = useWork(REASONS);
  const [id] = useState(() => crypto.randomUUID());
  const [reason, setReason] = useState<(typeof WHY)[number]['value']>('wrong_guest');
  const [problem, setProblem] = useState<string>();
  const remove = (approvalId: string | null) =>
    void run(async () => {
      setProblem(undefined);
      await callServer(`${PATH}/visits/${visit.id}/remove`, {
        method: 'POST',
        body: { id, reason, approvalId },
      });
      onDone();
    }, setProblem);
  return (
    <Sheet open onClose={onClose} title="Remove this bill from the guest?">
      <p>
        The bill of {timeText(visit.at)}. {visit.earned > 0 && `${pointsText(visit.earned)} go. `}
        The bill itself stays as it is.
      </p>
      <Select label="Why" value={reason} options={WHY} onChange={setReason} />
      <Problem text={problem} />
      {can('stamps.take_back') ? (
        <Button busy={busy} onClick={() => remove(null)}>
          Remove
        </Button>
      ) : (
        <ManagerYes action="stamps.take_back" recordId={visit.id} disabled={busy} onYes={remove} />
      )}
    </Sheet>
  );
}

function ShowSheet({ memberId, onClose }: { memberId: string; onClose: () => void }) {
  const [link, setLink] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const { run } = useWork(REASONS);
  const toast = useToast();
  useEffect(() => {
    void run(async () => {
      const { place, guest } = await callServer<{ place: string; guest: string }>(
        `${PATH}/guests/${memberId}/link`,
        { method: 'POST', body: {} },
      );
      setLink(`${dinerAddress(window.location)}/#/d/rewards/wallet/${place}/${guest}`);
    }, setProblem);
    // Once: the sheet is opened anew each time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId]);
  return (
    <Sheet open onClose={onClose} title="The guest’s page">
      <Problem text={problem} />
      {!link && !problem && <Loading />}
      {link && (
        <>
          <p>They scan this once and keep the page. Next time you scan it from their phone.</p>
          <QrDisplay value={link} label="The guest’s page" />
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
        </>
      )}
    </Sheet>
  );
}
