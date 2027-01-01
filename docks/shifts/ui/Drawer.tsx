import { useDevice, useOnline, useServer } from '@flicker/dock-sdk/ui';
import { Button, Chip, PageHeader, useToast } from '@flicker/ui';
import { useRef, useState } from 'react';
import type { OpenBody } from '../offline-bodies';
import {
  CARD,
  CountCash,
  Hint,
  OfflineNote,
  Pair,
  post,
  Problem,
  problemText,
  ROW,
  saveOrKeep,
  useUnsent,
  useWork,
  Waiting,
} from './common';
import { HandoverSheet } from './HandoverSheet';
import { Ledger } from './Ledger';
import {
  differenceText,
  KIND,
  rupees,
  SHIFT_HREF,
  shiftHref,
  SHIFTS_PATH,
  shownHere,
  whenText,
  type Holder,
  type Now,
  type Row,
  type Shift,
} from './model';
import { MoveSheet } from './MoveSheet';

/** The drawer at this counter: opening it, and what happens in it until it is closed. */
export function Drawer({ canChange, canFinish }: { canChange: boolean; canFinish: boolean }) {
  const { data, error, loadedAt, reload } = useServer<Now>(`${SHIFTS_PATH}/now`, {
    ...{ live: true, keep: true },
  });
  const device = useDevice();
  const records = useUnsent(reload);
  if (!data && (error === undefined || device === undefined)) {
    return (
      <>
        <PageHeader title="Shift and cash" />
        <Waiting error={error} reload={() => reload()} />
      </>
    );
  }
  const { shift, closedHere } = shownHere(data, records ?? []);
  const people = { ...data?.people, ...shift?.people };
  return (
    <>
      <PageHeader title="Shift and cash" />
      <OfflineNote since={loadedAt}>
        What you save here is sent when the internet is back.
      </OfflineNote>
      <Unexplained />
      {shift ? (
        <OpenDrawer
          shift={shift}
          holders={data?.holders ?? []}
          limitRupees={data?.limitRupees ?? 0}
          people={people}
          canFinish={canFinish}
          reload={() => reload()}
        />
      ) : !device ? (
        <Hint>A shift is opened at the counter, on the device that stands there.</Hint>
      ) : canChange ? (
        <>
          {closedHere && (
            <p>
              Closed at {whenText(closedHere.at)} with {rupees(closedHere.paise)}. What should have
              been there shows once the internet is back.
            </p>
          )}
          <OpenForm
            last={data?.last ?? null}
            unsent={(records?.length ?? 0) > 0}
            reload={() => reload()}
          />
        </>
      ) : (
        <Hint>No shift is open at this counter.</Hint>
      )}
      <Others rows={data?.others ?? []} people={people} />
      <a
        href={`${SHIFT_HREF}/past`}
        className="flex min-h-touch items-center self-start text-label-lg text-primary underline underline-offset-4"
      >
        Closed shifts
      </a>
    </>
  );
}

function OpenForm({
  last,
  unsent,
  reload,
}: {
  last: Row | null;
  unsent: boolean;
  reload: () => void;
}) {
  const device = useDevice();
  const toast = useToast();
  const { run, busy } = useWork();
  const [paise, setPaise] = useState<number>();
  const [problem, setProblem] = useState<string>();
  /** The same shift keeps its id when it is tried again, so it is opened once. */
  const id = useRef(crypto.randomUUID());
  const open = () =>
    run(
      async () => {
        if (paise === undefined) return;
        setProblem(undefined);
        const body: OpenBody = { openingPaise: paise };
        await saveOrKeep({
          ...{ device, unsent },
          send: () => post('/shifts', id.current, body),
          keep: (here) => here.save(KIND.open, body, id.current),
        });
        toast('Shift open');
        reload();
      },
      (error) => {
        setProblem(problemText(error));
        reload();
      },
    );
  return (
    <section aria-labelledby="open-shift" className="flex flex-col gap-3">
      <h2 id="open-shift" className="text-headline">
        No shift is open
      </h2>
      {last?.countedPaise != null && (
        <Hint>
          {rupees(last.countedPaise)} was in this drawer when it closed,{' '}
          {whenText(last.closedAt ?? last.openedAt)}.
        </Hint>
      )}
      <CountCash label="Cash in the drawer now" onChange={setPaise} />
      <Problem text={problem} />
      <Button block busy={busy} disabled={paise === undefined} onClick={() => void open()}>
        {paise === undefined ? 'Count the drawer to open' : `Open with ${rupees(paise)}`}
      </Button>
    </section>
  );
}

function OpenDrawer({
  shift,
  holders,
  limitRupees,
  people,
  canFinish,
  reload,
}: {
  shift: Shift;
  holders: readonly Holder[];
  limitRupees: number;
  people: Readonly<Record<string, string>>;
  canFinish: boolean;
  reload: () => void;
}) {
  const online = useOnline();
  const [moving, setMoving] = useState(false);
  const [taking, setTaking] = useState<Holder>();
  const unsent = shift.unsent === true || shift.moves.some((m) => m.unsent);
  const { sums } = shift;
  const opener = people[shift.openedBy];
  return (
    <>
      <section aria-labelledby="this-shift" className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <h2 id="this-shift" className="text-headline">
            Open since {whenText(shift.openedAt)}
          </h2>
          {unsent && <Chip status="queued" label="Not sent" />}
        </div>
        <p>
          {opener === undefined ? 'Opened' : `${opener} opened it`} with{' '}
          {rupees(shift.openingPaise)}.
        </p>
        {sums?.expectedPaise != null && (
          <div className={`${CARD} *:px-4 *:py-3`}>
            <Pair strong name="Should be in the drawer" paise={sums.expectedPaise} />
            <Pair name="Cash from guests" paise={sums.cashPaise} />
          </div>
        )}
        {canFinish && (
          <div className="grid grid-cols-2 gap-2">
            <Button look="secondary" onClick={() => setMoving(true)}>
              Cash in or out
            </Button>
            <Button onClick={() => (window.location.hash = `${SHIFT_HREF}/close`)}>
              Close shift
            </Button>
          </div>
        )}
      </section>
      {holders.length > 0 && (
        <section aria-labelledby="with-staff" className="flex flex-col gap-2">
          <h2 id="with-staff" className="text-title">
            Cash with staff
          </h2>
          <ul className={CARD}>
            {holders.map((h) => (
              <li key={h.staffId} className={ROW}>
                <span className="min-w-0 grow truncate">{people[h.staffId] ?? 'Staff'}</span>
                <span className="text-label-lg tabular-nums">{rupees(h.heldPaise)}</span>
                {canFinish && (
                  <Button
                    look="quiet"
                    disabled={!online || unsent}
                    aria-label={`Take cash from ${people[h.staffId] ?? 'staff'}`}
                    onClick={() => setTaking(h)}
                  >
                    Take
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {!online && <Hint>Taking it needs the internet, to know how much each has.</Hint>}
        </section>
      )}
      <Ledger shift={shift} people={people} canUndo={canFinish && online} reload={reload} />
      {moving && (
        <MoveSheet
          shiftId={shift.id}
          limitRupees={limitRupees}
          unsent={unsent}
          onClose={() => setMoving(false)}
          onSaved={() => {
            setMoving(false);
            reload();
          }}
        />
      )}
      {taking && (
        <HandoverSheet
          shiftId={shift.id}
          name={people[taking.staffId] ?? 'Staff'}
          holder={holders.find((h) => h.staffId === taking.staffId) ?? taking}
          onClose={() => setTaking(undefined)}
          onChanged={reload}
          onSaved={() => {
            setTaking(undefined);
            reload();
          }}
        />
      )}
    </>
  );
}

function Others({ rows, people }: { rows: readonly Row[]; people: Now['people'] }) {
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="others" className="flex flex-col gap-2">
      <h2 id="others" className="text-title">
        Open at other counters
      </h2>
      <ul className={CARD}>
        {rows.map((row) => (
          <li key={row.id} className={`${ROW} flex-col items-start justify-center gap-0`}>
            <span className="text-label-lg">{row.deviceName}</span>
            <span className="text-caption text-on-surface-variant">
              {people[row.openedBy] ?? 'Staff'}, since {whenText(row.openedAt)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Closed drawers that were short or over, and nobody has said why. */
function Unexplained() {
  const { data } = useServer<{ shifts: Row[] }>(`${SHIFTS_PATH}/shifts?show=unexplained&limit=3`, {
    live: true,
  });
  if (!data || data.shifts.length === 0) return null;
  return (
    <section aria-label="Without a reason">
      <ul className={CARD}>
        {data.shifts.map((row) => (
          <li key={row.id}>
            <a href={shiftHref(row.id)} className={ROW}>
              <span className="min-w-0 grow">
                <span className="block text-label-lg">{differenceText(row.differencePaise)}</span>
                <span className="block text-caption text-on-surface-variant">
                  {row.deviceName}, closed {whenText(row.closedAt ?? row.openedAt)}
                </span>
              </span>
              <span className="text-label-lg text-primary underline">Say why</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
