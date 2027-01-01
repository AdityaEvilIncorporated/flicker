import { deviceProblem, useDevice, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Field, Sheet, useToast } from '@flicker/ui';
import { useRef, useState } from 'react';
import { needsManager, type MoveBody, type MoveKind } from '../offline-bodies';
import {
  approve,
  ManagerPin,
  PinRefused,
  post,
  Problem,
  problemText,
  RupeeField,
  saveOrKeep,
  useWork,
  type Manager,
} from './common';
import { ACTION, KIND, MOVE, readRupees, rupees } from './model';

const KINDS = [
  ['paid', 'Pay out', 'What for'],
  ['added', 'Add cash', 'Where from'],
  ['safe', 'To the safe', 'Note'],
] as const satisfies readonly (readonly [MoveKind, string, string])[];

/** Petty cash, change that was brought, or cash that is put away. */
export function MoveSheet({
  shiftId,
  limitRupees,
  unsent,
  onClose,
  onSaved,
}: {
  shiftId: string;
  limitRupees: number;
  unsent: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { can } = useSignedIn();
  const device = useDevice();
  const toast = useToast();
  const { run, busy } = useWork();
  const [kind, setKind] = useState<MoveKind>('paid');
  const [typed, setTyped] = useState('');
  const [why, setWhy] = useState('');
  const [problem, setProblem] = useState<string>();
  const [pinError, setPinError] = useState<string>();
  /** What was tried with this id. Anything else is another movement. */
  const tried = useRef<{ key: string; id: string }>(undefined);

  const amountPaise = readRupees(typed) ?? 0;
  const reason = why.trim() || (kind === 'safe' ? 'Safe' : '');
  const ok = amountPaise > 0 && reason !== '';
  const needsPin = ok && !can(ACTION) && needsManager({ kind, amountPaise }, limitRupees);

  const save = (manager?: Manager) =>
    run(
      async () => {
        setProblem(undefined);
        setPinError(undefined);
        const move = { kind, amountPaise, reason };
        const key = JSON.stringify(move);
        const id = tried.current?.key === key ? tried.current.id : crypto.randomUUID();
        tried.current = { key, id };
        const body: MoveBody = { shiftId, ...move };
        await saveOrKeep({
          ...{ device, unsent },
          async send() {
            const approvalId = manager
              ? await approve(manager, { recordId: id, amountPaise })
              : null;
            return post(`/shifts/${shiftId}/moves`, id, { ...move, approvalId });
          },
          async keep(here) {
            let approval;
            if (manager) {
              try {
                approval = await here.approve({ ...manager, action: ACTION, recordId: id });
              } catch (error) {
                throw new PinRefused(deviceProblem(error));
              }
            }
            await here.save(KIND.move, body, id, approval);
          },
        });
        toast(`${MOVE[kind]}: ${rupees(amountPaise)}`);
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
      title="Cash in or out"
      actions={
        !needsPin && (
          <Button block busy={busy} disabled={!ok} onClick={() => void save()}>
            {amountPaise > 0 ? `Save ${rupees(amountPaise)}` : 'Save'}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-4">
        <div role="group" aria-label="What happens" className="grid grid-cols-3 gap-2">
          {KINDS.map(([value, name]) => (
            <button
              key={value}
              type="button"
              aria-pressed={kind === value}
              onClick={() => setKind(value)}
              className={`min-h-touch rounded-md border px-2 text-label-lg ${
                kind === value
                  ? 'border-primary bg-primary-container text-on-primary-container'
                  : 'border-outline bg-surface-bright'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
        <RupeeField label="Amount" value={typed} onChange={setTyped} />
        <Field
          label={`${KINDS.find(([value]) => value === kind)?.[2]}${kind === 'safe' ? ' (if you want)' : ''}`}
          autoComplete="off"
          maxLength={120}
          value={why}
          onChange={(e) => setWhy(e.target.value)}
        />
        <Problem text={problem} />
        {needsPin && (
          <ManagerPin error={pinError} disabled={busy} onPin={(manager) => void save(manager)} />
        )}
      </div>
    </Sheet>
  );
}
