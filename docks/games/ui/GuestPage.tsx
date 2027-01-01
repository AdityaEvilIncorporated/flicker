import { callServer, useOnline, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import {
  copyText,
  dinerAddress,
  Hint,
  ManagerYes,
  NeedsInternet,
  Problem,
  useWork,
  Waiting,
} from '@flicker/dock-sdk/counter';
import { Button, Loading, PageHeader, QrDisplay, Select, Sheet, useToast } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { dinerPath, nameOf, PATH, PRIZES, ROWS, type MemberView, type WinView } from './model';
import { GiveSheet, PrizeRow } from './Prize';
import { REASONS } from './reasons';
import { Streak } from './Streak';

/** One guest: their prizes, their streak and the friends they brought. */
export function GuestPage({
  memberId,
  visitId,
  canChange,
  canFinish,
}: {
  memberId: string;
  /** The bill that staff came from, which can be taken off this guest. */
  visitId?: string | undefined;
  canChange: boolean;
  canFinish: boolean;
}) {
  const { data, error, reload } = useServer<{ guest: MemberView }>(`${PATH}/guests/${memberId}`, {
    live: true,
  });
  const online = useOnline();
  const [showing, setShowing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [giving, setGiving] = useState<WinView>();
  const guest = data?.guest;
  if (!guest) {
    return (
      <>
        <PageHeader back={PRIZES} title="Guest" />
        <Waiting error={error} reload={reload} what="the guest" />
      </>
    );
  }
  const { streak, friends, prizes } = guest;
  return (
    <>
      <PageHeader back={PRIZES} title={nameOf(guest)} />
      <NeedsInternet>No internet. The prizes may have changed.</NeedsInternet>
      <section aria-labelledby="prizes" className="flex flex-col gap-2">
        <h2 id="prizes" className="text-title">
          Prizes
        </h2>
        {prizes.length === 0 ? (
          <Hint>None yet.</Hint>
        ) : (
          <ul className={ROWS}>
            {prizes.map((prize) => (
              <PrizeRow
                key={prize.winId}
                prize={prize}
                canGive={canFinish && !guest.deleted}
                onGive={() => setGiving(prize)}
              />
            ))}
          </ul>
        )}
      </section>
      {streak && !guest.deleted && (
        <section aria-label="Visit streak" className="panel flex flex-col gap-2 p-4">
          <Streak streak={streak} />
          <Hint>Prize: {streak.prize}</Hint>
        </section>
      )}
      {friends !== null && !guest.deleted && (
        <p>
          {friends === 0
            ? 'No friends brought yet.'
            : `${friends} ${friends === 1 ? 'friend' : 'friends'} brought.`}
        </p>
      )}
      {!guest.deleted && (
        <Button look="secondary" disabled={!online} onClick={() => setShowing(true)}>
          Show their page to the guest
        </Button>
      )}
      {visitId !== undefined && canChange && !guest.deleted && (
        <Button look="quiet" disabled={!online} onClick={() => setRemoving(true)}>
          This bill is not theirs
        </Button>
      )}
      {giving && (
        <GiveSheet
          prize={giving}
          onClose={() => setGiving(undefined)}
          onDone={() => {
            setGiving(undefined);
            reload();
          }}
        />
      )}
      {showing && <ShowSheet memberId={memberId} onClose={() => setShowing(false)} />}
      {removing && visitId !== undefined && (
        <RemoveSheet
          visitId={visitId}
          onClose={() => setRemoving(false)}
          onDone={() => window.history.back()}
        />
      )}
    </>
  );
}

const WHY = [
  { value: 'wrong_guest', label: 'Wrong guest' },
  { value: 'mistake', label: 'A mistake' },
  { value: 'misuse', label: 'Misuse' },
] as const;

function RemoveSheet({
  visitId,
  onClose,
  onDone,
}: {
  visitId: string;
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
      await callServer(`${PATH}/visits/${visitId}/remove`, {
        method: 'POST',
        body: { id, reason, approvalId },
      });
      onDone();
    }, setProblem);
  return (
    <Sheet open onClose={onClose} title="Take this bill off the guest?">
      <p>Prizes that it brought and that are not handed over yet go too. The bill itself stays.</p>
      <Select label="Why" value={reason} options={WHY} onChange={setReason} />
      <Problem text={problem} />
      {can('stamps.take_back') ? (
        <Button busy={busy} onClick={() => remove(null)}>
          Take it off
        </Button>
      ) : (
        <ManagerYes action="stamps.take_back" recordId={visitId} disabled={busy} onYes={remove} />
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
      setLink(`${dinerAddress(window.location)}${dinerPath('guest', place, guest)}`);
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
          <p>They scan this once and keep the page. It has their prizes, streak and invitation.</p>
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
