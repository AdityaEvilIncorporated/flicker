import { PIN_LENGTH, PinPad, Select } from '@flicker/ui';
import { useState } from 'react';
import { callServer, ServerError, useServer } from '../ui/index';
import { ANSWER_MS, Hint, Waiting } from './parts';

/**
 * A manager's PIN for one thing, for who may not do it alone. Needs the internet. `onYes` gets the id
 * of the approval, which the change sends along.
 */
export function ManagerYes({
  action,
  recordId,
  amountPaise,
  disabled = false,
  onYes,
}: {
  action: string;
  recordId: string;
  amountPaise?: number;
  disabled?: boolean;
  onYes: (approvalId: string) => void;
}) {
  const { data, error, reload } = useServer<{
    staff: { id: string; name: string; role: string }[];
  }>('/api/device');
  const [chosen, setChosen] = useState('');
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (!data) return <Waiting error={error} reload={reload} what="the managers" />;
  const managers = data.staff.filter((p) => p.role === 'owner' || p.role === 'manager');
  const staffId = managers.some((m) => m.id === chosen) ? chosen : managers[0]?.id;
  if (staffId === undefined) {
    return <Hint>No manager has a PIN. The owner can add one in Staff.</Hint>;
  }
  const ask = async (pin: string) => {
    setBusy(true);
    setProblem(undefined);
    try {
      const { id } = await callServer<{ id: string }>('/api/approvals', {
        method: 'POST',
        timeoutMs: ANSWER_MS,
        body: {
          id: crypto.randomUUID(),
          staffId,
          pin,
          action,
          recordId,
          ...(amountPaise === undefined ? {} : { amountPaise }),
        },
      });
      onYes(id);
    } catch (failure) {
      setProblem(
        failure instanceof ServerError ? failure.message : 'That did not work. Try again.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Select
        label="Manager"
        value={staffId}
        options={managers.map((m) => ({ value: m.id, label: m.name }))}
        onChange={setChosen}
      />
      <p className="text-center text-label">Manager’s {PIN_LENGTH}-digit PIN</p>
      <PinPad disabled={busy || disabled} error={problem} onSubmit={(pin) => void ask(pin)} />
    </>
  );
}
