import { callServer, useDevice, useOnline, useServer } from '@flicker/dock-sdk/ui';
import {
  CARD,
  copyText,
  dinerAddress,
  Hint,
  NeedsInternet,
  Problem,
  ROW,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import { Button, Loading, PageHeader, QrDisplay, Select, Sheet, useToast } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { pageAddress } from '../rules';
import {
  birthdayText,
  dayOf,
  DAYS,
  GUESTS,
  KIND_NAMES,
  MONTHS,
  nameOf,
  PATH,
  type GuestView,
  type Kind,
  type MessageState,
} from './model';
import { REASONS } from './reasons';

interface Answer {
  readonly guest: GuestView;
  readonly messages: readonly {
    readonly id: string;
    readonly kind: Kind;
    readonly state: MessageState;
    readonly at: string;
  }[];
}
const STATES: Readonly<Record<MessageState, string>> = {
  open: 'Opened, not confirmed',
  sent: 'Sent',
  skipped: 'Not sent',
  cancelled: 'Not sent',
  failed: 'Failed',
};

/** One guest: whether they get messages, and what they got. */
export function GuestPage({
  guestId,
  canChange,
  canFinish,
}: {
  guestId: string;
  canChange: boolean;
  canFinish: boolean;
}) {
  const { data, error, reload } = useServer<Answer>(`${PATH}/guests/${guestId}`, { live: true });
  const online = useOnline();
  const onDevice = useDevice() !== undefined;
  const toast = useToast();
  const { run, busy } = useWork(REASONS);
  const [problem, setProblem] = useState<string>();
  const [sheet, setSheet] = useState<'birthday' | 'page' | 'agree'>();
  const [visitId, setVisitId] = useState(() => crypto.randomUUID());
  if (!data) {
    return (
      <>
        <PageHeader back={GUESTS} title="Guest" />
        <Waiting error={error} reload={reload} what="the guest" />
      </>
    );
  }
  const { guest, messages } = data;
  const off = !online || busy || guest.deleted;
  const save = (path: string, body: object, done: string) =>
    void run(async () => {
      setProblem(undefined);
      await callServer(path, { method: 'POST', body });
      setSheet(undefined);
      setVisitId(crypto.randomUUID());
      toast(done);
      reload();
    }, setProblem);
  // A stop is never refused: with the dock off it goes to the restaurant's own record of the guest.
  const stop = () =>
    canFinish
      ? save(`${PATH}/guests/${guestId}/stop`, { id: crypto.randomUUID() }, 'Messages stopped')
      : save(`/api/customers/${guest.customerId}/consent`, { agreed: false }, 'Messages stopped');
  const today = new Date().toDateString();
  const wasHere =
    guest.lastVisitAt !== null && new Date(guest.lastVisitAt).toDateString() === today;
  return (
    <>
      <PageHeader back={GUESTS} title={nameOf(guest)} />
      <NeedsInternet>No internet. Changes need a connection.</NeedsInternet>
      {sheet === undefined && <Problem text={problem} />}
      <section aria-label="Messages" className="flex flex-col gap-2">
        <p className="text-title">
          {guest.messages === 'yes'
            ? 'Gets messages'
            : guest.messages === 'no'
              ? 'Gets no messages'
              : 'Not asked about messages yet'}
        </p>
        {guest.deleted ? null : guest.messages === 'yes' ? (
          <Button look="secondary" disabled={off} onClick={stop}>
            Stop messages
          </Button>
        ) : !guest.hasPhone ? (
          <Hint>There is no phone number for this guest.</Hint>
        ) : !onDevice ? (
          <Hint>Their yes is taken on a device of the restaurant.</Hint>
        ) : (
          <Button look="secondary" disabled={off || !canChange} onClick={() => setSheet('agree')}>
            They agree to messages
          </Button>
        )}
      </section>
      <dl className={CARD}>
        <div className={`${ROW} justify-between`}>
          <dt>Last visit</dt>
          <dd className="flex items-center gap-2">
            {guest.lastVisitAt === null ? 'None noted' : dayOf(guest.lastVisitAt)}
            {canChange && !wasHere && !guest.deleted && (
              <Button
                look="quiet"
                disabled={off}
                onClick={() =>
                  save(
                    `${PATH}/visits`,
                    { id: visitId, customerId: guest.customerId },
                    'Visit noted',
                  )
                }
              >
                Here today
              </Button>
            )}
          </dd>
        </div>
        <div className={`${ROW} justify-between`}>
          <dt>Birthday</dt>
          <dd className="flex items-center gap-2">
            {guest.birthday === null ? 'Not known' : birthdayText(guest.birthday)}
            {canChange && !guest.deleted && (
              <Button
                look="quiet"
                aria-label={guest.birthday === null ? 'Add the birthday' : 'Change the birthday'}
                disabled={off}
                onClick={() => setSheet('birthday')}
              >
                {guest.birthday === null ? 'Add' : 'Change'}
              </Button>
            )}
          </dd>
        </div>
      </dl>
      {!guest.deleted && (
        <Button look="secondary" disabled={!online} onClick={() => setSheet('page')}>
          Show their page to the guest
        </Button>
      )}
      {messages.length > 0 && (
        <section aria-labelledby="sent" className="flex flex-col gap-2">
          <h2 id="sent" className="text-title">
            Messages
          </h2>
          <ul className={CARD}>
            {messages.map((one) => (
              <li key={one.id} className={`${ROW} justify-between`}>
                <span className="flex flex-col">
                  <span className="text-label-lg">{KIND_NAMES[one.kind]}</span>
                  <span className="text-on-surface-variant">{dayOf(one.at)}</span>
                </span>
                <span className="shrink-0 text-on-surface-variant">{STATES[one.state]}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {sheet === 'agree' && (
        <Sheet open onClose={() => setSheet(undefined)} title="Did you ask them?">
          <div className="flex flex-col gap-4">
            <p>
              Ask the guest: may we send you messages on WhatsApp, such as a thank-you or a birthday
              wish? You can stop them at any time.
            </p>
            <Problem text={problem} />
            <Button
              busy={busy}
              onClick={() =>
                save(
                  `${PATH}/guests/${guestId}/agree`,
                  { id: crypto.randomUUID() },
                  'They get messages now',
                )
              }
            >
              They said yes
            </Button>
          </div>
        </Sheet>
      )}
      {sheet === 'birthday' && (
        <BirthdaySheet
          birthday={guest.birthday}
          busy={busy}
          problem={problem}
          onClose={() => setSheet(undefined)}
          onSave={(birthday) =>
            save(`${PATH}/guests/${guestId}/birthday`, { birthday }, 'Birthday saved')
          }
        />
      )}
      {sheet === 'page' && <PageSheet guestId={guestId} onClose={() => setSheet(undefined)} />}
    </>
  );
}

function BirthdaySheet({
  birthday,
  busy,
  problem,
  onClose,
  onSave,
}: {
  birthday: string | null;
  busy: boolean;
  problem: string | undefined;
  onClose: () => void;
  onSave: (birthday: string | null) => void;
}) {
  const [month, setMonth] = useState(birthday?.slice(0, 2) ?? '01');
  const [day, setDay] = useState(birthday?.slice(3) ?? '01');
  // The year 2000 has a 29 February.
  const isDay =
    new Date(Date.UTC(2000, Number(month) - 1, Number(day))).getUTCDate() === Number(day);
  return (
    <Sheet open onClose={onClose} title="Birthday">
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <Select label="Day" value={day} options={DAYS} onChange={setDay} />
          <Select label="Month" value={month} options={MONTHS} onChange={setMonth} />
        </div>
        <Problem text={isDay ? problem : 'There is no such day.'} />
        <div className="flex gap-2">
          {birthday !== null && (
            <Button look="secondary" disabled={busy} onClick={() => onSave(null)}>
              Remove
            </Button>
          )}
          <Button
            className="grow"
            busy={busy}
            disabled={!isDay}
            onClick={() => onSave(`${month}-${day}`)}
          >
            Save birthday
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/** The guest scans it, to say how it was or to stop messages on their own phone. */
function PageSheet({ guestId, onClose }: { guestId: string; onClose: () => void }) {
  const toast = useToast();
  const [address, setAddress] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    callServer<{ place: string; guest: string }>(`${PATH}/guests/${guestId}/link`, {
      method: 'POST',
      body: {},
    }).then(
      ({ place, guest }) => setAddress(pageAddress(dinerAddress(window.location), place, guest)),
      () => setFailed(true),
    );
  }, [guestId]);
  return (
    <Sheet open onClose={onClose} title="Their page">
      <div className="flex flex-col gap-4">
        {failed ? (
          <Problem text="No answer from the server. Close this and try again." />
        ) : address === undefined ? (
          <Loading />
        ) : (
          <>
            <p>The guest can say how it was here, or stop messages. It is only for this guest.</p>
            <QrDisplay value={address} label="The guest’s page" />
            <Button
              look="secondary"
              onClick={() =>
                void copyText(address).then((ok) =>
                  toast(ok ? 'Link copied' : 'Could not copy the link', { failed: !ok }),
                )
              }
            >
              Copy the link
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}
