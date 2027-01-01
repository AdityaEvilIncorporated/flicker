import {
  callServer,
  isNoAnswer,
  replacePage,
  useDevice,
  useServer,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Button, Empty, PageHeader, Sheet, useToast } from '@flicker/ui';
import { LockKeyhole, ScanLine } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CheckBody } from '../offline-bodies';
import { CodeCamera } from './CodeCamera';
import {
  Group,
  Hint,
  Line,
  OfflineNote,
  PAGE,
  post,
  Problem,
  problemText,
  refusalOf,
  useRecordId,
  useUnsent,
  useWork,
  Waiting,
} from './common';
import {
  CHECK_KIND,
  clockText,
  dayText,
  lengthText,
  MINE_HREF,
  rupees,
  spanText,
  STAFF_PATH,
  stayOf,
  today,
  type Entry,
  type Mine,
} from './model';
import { readWish, setWish, useWish } from './scanned';

const SHOWN = 7;

/** For everybody on the staff: coming, leaving, and what is planned for them. */
export default function MineScreen({ canChange, canFinish, rest }: ScreenProps) {
  const { person } = useSignedIn();
  const loaded = useServer<Mine>(`${STAFF_PATH}/mine`, { live: true, keep: true });
  const { data, error, loadedAt, reload } = loaded;
  const isPoint = usePoint(data?.person ? data.isPoint : undefined);
  const records = useUnsent(reload);

  // A scanned code has been remembered by now. It is no address to come back to.
  useEffect(() => {
    if (rest !== '') replacePage(MINE_HREF);
  }, [rest]);

  const isStaff = person.staffId !== undefined;
  if (!isStaff || data?.person === false) {
    return (
      <div className={PAGE}>
        <PageHeader title="Check in and shifts" />
        <Empty title="You are signed in by email">
          To check in yourself, sign in with your PIN on a device that is set up for staff.
        </Empty>
      </div>
    );
  }
  // Without internet and nothing kept, they can still check in.
  if (!data && !isNoAnswer(error)) {
    return (
      <div className={PAGE}>
        <PageHeader title="Check in and shifts" />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  const { stay, unsent } = stayOf(data?.current, records ?? [], person.staffId);
  const shifts = data?.shifts ?? [];
  const next = shifts.find((one) => one.day === today());
  return (
    <div className={PAGE}>
      <PageHeader title="Check in and shifts" />
      <OfflineNote since={loadedAt}>You can still check in and out.</OfflineNote>
      <section aria-label="Now" className="panel flex flex-col gap-4 p-4">
        <div>
          {stay ? (
            <>
              <p className="text-on-surface-variant">Checked in since</p>
              <p className="figure text-[3.25rem] leading-none">{clockText(stay.inAt)}</p>
              {unsent && <Hint>Saved on this device. It sends when the internet is back.</Hint>}
            </>
          ) : (
            <p className="text-headline">Not checked in</p>
          )}
          {next && <p className="mt-1">Your shift today is {spanText(next)}.</p>}
        </div>
        <Check
          isIn={stay !== undefined}
          unsent={unsent}
          isPoint={isPoint}
          allowed={stay ? canFinish : canChange}
          onSaved={() => reload()}
        />
      </section>
      {data && (
        <>
          {shifts.length === 0 ? (
            <Hint>No shifts are planned for you yet.</Hint>
          ) : (
            <Group title="Your next shifts">
              {shifts.slice(0, SHOWN).map((one) => (
                <Line key={`${one.day} ${one.from}`} name={dayText(one.day)} end={spanText(one)} />
              ))}
            </Group>
          )}
          <Group title="This month">
            <Line
              name="Worked"
              end={<span className="text-label-lg">{lengthText(data.month.minutes)}</span>}
            />
            {data.month.tipsPaise > 0 && (
              <Line
                name="Your share of tips"
                end={<span className="text-label-lg">{rupees(data.month.tipsPaise)}</span>}
              />
            )}
          </Group>
        </>
      )}
    </div>
  );
}

/** Whether this device stands in the restaurant. Kept on it, for when there is no internet. */
function usePoint(told: boolean | undefined): boolean {
  const device = useDevice();
  const [kept, setKept] = useState(false);
  useEffect(() => {
    let gone = false;
    device
      ?.change<boolean>('point', (was) => told ?? was ?? false)
      .then(
        (is) => !gone && setKept(is),
        () => undefined,
      );
    return () => void (gone = true);
  }, [device, told]);
  return told ?? kept;
}

function Check({
  isIn,
  unsent,
  isPoint,
  allowed,
  onSaved,
}: {
  isIn: boolean;
  unsent: boolean;
  isPoint: boolean;
  allowed: boolean;
  onSaved: () => void;
}) {
  const device = useDevice();
  const toast = useToast();
  const { run, busy } = useWork();
  const recordId = useRecordId();
  useWish();
  const scanned = readWish()?.code ?? null;
  const [camera, setCamera] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [done, setDone] = useState(false);
  const action = isIn ? 'out' : 'in';
  const word = isIn ? 'Check out' : 'Check in';

  const check = (code: string | null) =>
    run(
      async () => {
        setProblem(undefined);
        const body: CheckBody = { action, code };
        const id = recordId({ body, isIn });
        const alone = device !== undefined && (!device.online() || unsent);
        let entry: Entry | undefined;
        try {
          if (!alone) ({ entry } = await post<{ entry: Entry }>('/checks', id, body));
        } catch (error) {
          if (device === undefined || !isNoAnswer(error)) throw error;
        }
        if (entry === undefined) await device?.save(CHECK_KIND, body, id);
        setWish(undefined);
        setDone(true);
        const at = (action === 'in' ? entry?.inAt : entry?.outAt) ?? new Date();
        toast(`Checked ${action} at ${clockText(at)}`);
        onSaved();
      },
      (error) => {
        // Whatever was wrong with the code, it will not get better.
        setWish(undefined);
        setProblem(problemText(error));
        if (['already_in', 'not_in'].includes(refusalOf(error) ?? '')) onSaved();
      },
    );

  if (!allowed) return <Hint>Staff is read-only for now, so nobody can check in.</Hint>;
  return (
    <div className="flex flex-col gap-3">
      <Problem text={problem} />
      {done && isPoint ? (
        <>
          <Button
            block
            icon={<LockKeyhole aria-hidden className="size-5" />}
            onClick={() =>
              void callServer('/api/staff-session/lock', { method: 'POST', body: {} }).catch(
                () => undefined,
              )
            }
          >
            Lock for the next person
          </Button>
          <Button look="secondary" block busy={busy} onClick={() => void check(null)}>
            {word}
          </Button>
        </>
      ) : scanned !== null || isPoint ? (
        <Button block busy={busy} onClick={() => void check(isPoint ? null : scanned)}>
          {word}
        </Button>
      ) : (
        <>
          <Button
            block
            busy={busy}
            icon={<ScanLine aria-hidden className="size-5" />}
            onClick={() => setCamera(true)}
          >
            Scan to {word.toLowerCase()}
          </Button>
          <Hint>The code is on the screen at the counter.</Hint>
        </>
      )}
      <Sheet open={camera} onClose={() => setCamera(false)} title={`Scan to ${word.toLowerCase()}`}>
        {camera && (
          <CodeCamera
            onCode={(code) => {
              setCamera(false);
              void check(code);
            }}
          />
        )}
      </Sheet>
    </div>
  );
}
