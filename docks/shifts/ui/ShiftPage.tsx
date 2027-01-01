import { useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Field, PageHeader, useToast } from '@flicker/ui';
import { CircleAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import { CARD, Hint, Pair, post, Problem, problemText, useWork, Waiting } from './common';
import { Ledger } from './Ledger';
import { differenceText, rupees, SHIFT_HREF, SHIFTS_PATH, whenText, type Shift } from './model';

/** One shift from its first count to its last. */
export function ShiftPage({ shiftId, canFinish }: { shiftId: string; canFinish: boolean }) {
  const { data, error, reload } = useServer<{ shift: Shift }>(`${SHIFTS_PATH}/shifts/${shiftId}`, {
    live: { recordIds: [shiftId] },
  });
  if (!data) {
    return (
      <>
        <PageHeader title="Shift" back={SHIFT_HREF} />
        <Waiting error={error} reload={() => reload()} />
      </>
    );
  }
  const { shift } = data;
  const { people, sums, differencePaise, reason } = shift;
  const name = (id: string | null) => (id === null ? 'the owner' : (people[id] ?? 'staff'));
  const isClosed = shift.closedAt !== null;
  const differs = differencePaise !== null && differencePaise !== 0;
  return (
    <>
      <PageHeader title={isClosed ? 'Shift closed' : 'Open shift'} back={SHIFT_HREF} />
      <div>
        <p className="text-title">{shift.deviceName}</p>
        <p className="text-on-surface-variant">
          Opened by {name(shift.openedBy)}, {whenText(shift.openedAt)}
          {shift.closedAt !== null && (
            <>
              <br />
              Closed by {name(shift.closedBy)}, {whenText(shift.closedAt)}
            </>
          )}
        </p>
      </div>
      {isClosed && (
        <div
          role="status"
          className={`rounded-md border p-4 ${
            differs
              ? 'border-error bg-error-container text-on-error-container'
              : 'border-outline-variant bg-surface-bright'
          }`}
        >
          <p className="flex items-center gap-2 text-headline">
            {differs && <CircleAlert aria-hidden className="size-6 shrink-0" />}
            {differenceText(differencePaise)}
          </p>
          {reason !== null && <p className="mt-1 break-words">{reason}</p>}
          {differencePaise === null && (
            <p className="mt-1">
              Nobody typed the cash sales, so there is nothing to compare with.
            </p>
          )}
        </div>
      )}
      {differs && reason === null && canFinish && (
        <ReasonForm shiftId={shiftId} isShort={differencePaise < 0} onSaved={() => reload()} />
      )}
      <div className={`${CARD} *:p-3`}>
        <Pair name="Opened with" paise={shift.openingPaise} />
        {sums && <Sums sums={sums} salesPaise={shift.salesPaise} />}
        {shift.countedPaise !== null && <Pair strong name="Counted" paise={shift.countedPaise} />}
      </div>
      {shift.latePaise !== 0 && (
        <p className="rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container">
          After the count, {rupees(Math.abs(shift.latePaise))}{' '}
          {shift.latePaise > 0
            ? 'more cash of this shift arrived from a device'
            : 'of its cash was taken back'}
          . The count stays as it was.
        </p>
      )}
      <Ledger shift={shift} people={people} canUndo={false} reload={() => reload()} />
      {isClosed && (
        <Button look="secondary" className="print:hidden" onClick={() => window.print()}>
          Print
        </Button>
      )}
    </>
  );
}

function Sums({
  sums,
  salesPaise,
}: {
  sums: NonNullable<Shift['sums']>;
  salesPaise: number | null;
}) {
  const rows = [
    ['Handed over by staff', sums.handedPaise],
    ['Cash added', sums.addedPaise],
    ['Paid out', -sums.paidPaise],
    ['Put in the safe', -sums.safePaise],
  ] as const;
  return (
    <>
      <Pair
        name={salesPaise === null ? 'Cash from guests' : 'Cash sales, as typed'}
        paise={sums.cashPaise + (salesPaise ?? 0)}
      />
      {rows.flatMap(([name, paise]) =>
        paise === 0 ? [] : [<Pair key={name} name={name} paise={paise} />],
      )}
      {sums.expectedPaise !== null && (
        <Pair strong name="Should be there" paise={sums.expectedPaise} />
      )}
    </>
  );
}

function ReasonForm({
  shiftId,
  isShort,
  onSaved,
}: {
  shiftId: string;
  isShort: boolean;
  onSaved: () => void;
}) {
  const { can } = useSignedIn();
  const toast = useToast();
  const { run, busy } = useWork();
  const [why, setWhy] = useState('');
  const [problem, setProblem] = useState<string>();
  const id = useRef(crypto.randomUUID());
  const reason = why.trim();
  const save = () =>
    run(
      async () => {
        setProblem(undefined);
        await post(`/shifts/${shiftId}/reason`, id.current, { reason });
        toast('Saved');
        onSaved();
      },
      (error) => setProblem(problemText(error)),
    );
  return (
    <form
      className="flex flex-col gap-3 print:hidden"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason !== '') void save();
      }}
    >
      <Field
        label={isShort ? 'Why is cash missing?' : 'Why is there too much?'}
        autoComplete="off"
        maxLength={120}
        value={why}
        onChange={(e) => setWhy(e.target.value)}
      />
      <Problem text={problem} />
      <Button type="submit" block busy={busy} disabled={reason === ''}>
        Save reason
      </Button>
      {!can('reports.view') && <Hint>If you do not know, write that. The manager sees it.</Hint>}
    </form>
  );
}
