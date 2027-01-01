import { useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Chip, Sheet, useToast } from '@flicker/ui';
import { useRef, useState } from 'react';
import {
  approve,
  CARD,
  Hint,
  ManagerPin,
  PinRefused,
  post,
  Problem,
  problemText,
  ROW,
  useWork,
  type Manager,
} from './common';
import { ACTION, clockText, MOVE, rupees, type Shift } from './model';

interface Line {
  readonly id: string;
  readonly path: string;
  readonly at: string;
  readonly title: string;
  readonly detail: string;
  /** What the drawer got or gave. */
  readonly paise: number;
  /** What a manager says yes to. */
  readonly amountPaise: number;
  readonly isUndone: boolean;
  readonly unsent: boolean;
}

function linesOf(shift: Shift, people: Readonly<Record<string, string>>): Line[] {
  const name = (id: string | null) => (id === null ? 'Owner' : (people[id] ?? 'You'));
  const moves = shift.moves.map((m) => ({
    ...{ id: m.id, path: `/moves/${m.id}/undo`, at: m.at, title: m.reason },
    detail: [
      ...[clockText(m.at), MOVE[m.kind].toLowerCase(), name(m.staffId)],
      ...(m.approvedBy === null ? [] : [`allowed by ${name(m.approvedBy)}`]),
    ].join(', '),
    paise: m.kind === 'added' ? m.amountPaise : -m.amountPaise,
    ...{ amountPaise: m.amountPaise, isUndone: m.isUndone, unsent: m.unsent === true },
  }));
  const handovers = shift.handovers.map((h) => ({
    ...{ id: h.id, path: `/handovers/${h.id}/undo`, at: h.at },
    title: `From ${name(h.fromStaffId)}`,
    detail: [
      ...[clockText(h.at), `taken by ${name(h.staffId)}`],
      ...(h.reason === null ? [] : [`${rupees(h.expectedPaise)} was expected: ${h.reason}`]),
    ].join(', '),
    ...{ paise: h.countedPaise, amountPaise: h.countedPaise, isUndone: h.isUndone, unsent: false },
  }));
  return [...moves, ...handovers].sort((a, b) => a.at.localeCompare(b.at));
}

/** What went in and out of the drawer besides the guests' own payments. */
export function Ledger({
  shift,
  people,
  canUndo,
  reload,
}: {
  shift: Shift;
  people: Readonly<Record<string, string>>;
  canUndo: boolean;
  reload: () => void;
}) {
  const [undoing, setUndoing] = useState<Line>();
  const lines = linesOf(shift, people);
  if (lines.length === 0) return null;
  return (
    <section aria-labelledby="in-and-out" className="flex flex-col gap-2">
      <h2 id="in-and-out" className="text-title">
        In and out
      </h2>
      <ul className={CARD}>
        {lines.map((line) => (
          <li key={line.id} className={`${ROW} items-start`}>
            <span className="min-w-0 grow">
              <span
                className={`block break-words text-label-lg ${line.isUndone ? 'line-through' : ''}`}
              >
                {line.title}
              </span>
              <span className="block text-caption text-on-surface-variant">
                {line.detail}
                {line.isUndone && '. Taken back'}
              </span>
            </span>
            {line.unsent && <Chip status="queued" label="Not sent" />}
            <span className="flex shrink-0 flex-col items-end">
              <span className={`tabular-nums ${line.isUndone ? 'line-through' : 'text-label-lg'}`}>
                {line.paise > 0 && '+'}
                {rupees(line.paise)}
              </span>
              {canUndo && !line.isUndone && !line.unsent && (
                <button
                  type="button"
                  className="min-h-touch text-label text-primary underline underline-offset-4 print:hidden"
                  aria-label={`Take back ${line.title}, ${rupees(line.amountPaise)}`}
                  onClick={() => setUndoing(line)}
                >
                  Take back
                </button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {undoing && (
        <UndoSheet
          line={undoing}
          onClose={() => setUndoing(undefined)}
          onSaved={() => {
            setUndoing(undefined);
            reload();
          }}
        />
      )}
    </section>
  );
}

function UndoSheet({
  line,
  onClose,
  onSaved,
}: {
  line: Line;
  onClose: () => void;
  onSaved: () => void;
}) {
  const alone = useSignedIn().can(ACTION);
  const toast = useToast();
  const { run, busy } = useWork();
  const [problem, setProblem] = useState<string>();
  const [pinError, setPinError] = useState<string>();
  const id = useRef(crypto.randomUUID());
  const undo = (manager?: Manager) =>
    run(
      async () => {
        setProblem(undefined);
        setPinError(undefined);
        const about = { recordId: line.id, amountPaise: line.amountPaise };
        const approvalId = manager ? await approve(manager, about) : null;
        await post(line.path, id.current, { approvalId });
        toast('Taken back');
        onSaved();
      },
      (error) => {
        if (error instanceof PinRefused) setPinError(error.message);
        else setProblem(problemText(error));
      },
    );
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Take back ${line.title}, ${rupees(line.amountPaise)}?`}
      actions={
        alone && (
          <Button block look="danger" busy={busy} onClick={() => void undo()}>
            Take back
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-3">
        <Hint>For something that was written down wrongly. It stays in the list, struck out.</Hint>
        <Problem text={problem} />
        {!alone && <ManagerPin error={pinError} disabled={busy} onPin={(m) => void undo(m)} />}
      </div>
    </Sheet>
  );
}
