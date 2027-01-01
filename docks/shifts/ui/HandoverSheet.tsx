import { Button, Field, Sheet, useToast } from '@flicker/ui';
import { useRef, useState } from 'react';
import { Hint, post, Problem, problemText, refusalOf, RupeeField, useWork } from './common';
import { readRupees, rupees, type Holder } from './model';

/** Somebody brings the cash they have on them. Counted in front of both. */
export function HandoverSheet({
  shiftId,
  name,
  holder,
  onClose,
  onChanged,
  onSaved,
}: {
  shiftId: string;
  name: string;
  holder: Holder;
  onClose: () => void;
  /** The amount on the screen is old. */
  onChanged: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const { run, busy } = useWork();
  const [typed, setTyped] = useState('');
  const [why, setWhy] = useState('');
  const [problem, setProblem] = useState<string>();
  const tried = useRef<{ key: string; id: string }>(undefined);
  const { staffId, heldPaise } = holder;
  const countedPaise = readRupees(typed);
  const differs = countedPaise !== undefined && countedPaise !== heldPaise;
  const reason = why.trim();
  const ok = countedPaise !== undefined && (!differs || reason !== '');
  const save = () =>
    run(
      async () => {
        if (!ok) return;
        setProblem(undefined);
        const body = { staffId, heldPaise, countedPaise, reason: differs ? reason : null };
        const key = JSON.stringify(body);
        const id = tried.current?.key === key ? tried.current.id : crypto.randomUUID();
        tried.current = { key, id };
        await post(`/shifts/${shiftId}/handovers`, id, body);
        toast(`${rupees(countedPaise)} taken from ${name}`);
        onSaved();
      },
      (error) => {
        setProblem(problemText(error));
        if (refusalOf(error) === 'held_changed') onChanged();
      },
    );
  return (
    <Sheet
      open
      onClose={onClose}
      title={`${name} has ${rupees(heldPaise)}`}
      actions={
        <Button block busy={busy} disabled={!ok} onClick={() => void save()}>
          {countedPaise === undefined ? 'Count it first' : `Take ${rupees(countedPaise)}`}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Hint>Count it together. It goes into this drawer.</Hint>
        <RupeeField label="Cash you counted" value={typed} onChange={setTyped} />
        {differs && (
          <Field
            label={`Why is it ${rupees(Math.abs(countedPaise - heldPaise))} ${
              countedPaise < heldPaise ? 'less' : 'more'
            }?`}
            autoComplete="off"
            maxLength={120}
            value={why}
            onChange={(e) => setWhy(e.target.value)}
          />
        )}
        <Problem text={problem} />
      </div>
    </Sheet>
  );
}
