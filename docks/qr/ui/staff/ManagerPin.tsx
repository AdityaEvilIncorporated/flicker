import { callServer, ServerError, useServer } from '@flicker/dock-sdk/ui';
import { Button, PinPad, Select } from '@flicker/ui';
import { useState } from 'react';
import { failureText } from './model';

/** A manager enters their PIN on this screen. The id it gives is spent by the change it allows. */
export function ManagerPin({
  action,
  recordId,
  amountPaise,
  onApproved,
}: {
  action: 'orders.cancel_accepted' | 'tables.close_unpaid';
  recordId: string;
  /** What the manager sees. The server refuses if it has changed since. */
  amountPaise: number;
  /** Throws what went wrong, to be shown on the pad. A toast would cover its keys. */
  onApproved: (approvalId: string) => Promise<unknown>;
}) {
  const { data, error, reload } = useServer<{
    staff: { id: string; name: string; role: string }[];
  }>('/api/device');
  const [who, setWho] = useState('');
  const [problem, setProblem] = useState<string>();
  const [checking, setChecking] = useState(false);

  if (!data) {
    return error ? (
      <Button look="secondary" onClick={() => reload()}>
        Could not load the managers. Try again
      </Button>
    ) : (
      <p className="text-on-surface-variant">Loading the managers…</p>
    );
  }
  const managers = data.staff.filter((s) => s.role === 'owner' || s.role === 'manager');
  const chosen = who || managers[0]?.id;

  async function approve(pin: string) {
    if (!chosen) return;
    setChecking(true);
    setProblem(undefined);
    const id = crypto.randomUUID();
    try {
      await callServer('/api/approvals', {
        method: 'POST',
        body: { id, staffId: chosen, pin, action, recordId, amountPaise },
      });
      await onApproved(id);
    } catch (e) {
      if (e instanceof ServerError) {
        setProblem(e.code === 'PIN_INCORRECT' ? 'That PIN is not right.' : failureText(e));
      } else {
        setProblem(e instanceof Error ? e.message : failureText(e));
      }
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <Select
        label="Manager"
        value={chosen ?? ''}
        options={managers.map((m) => ({ value: m.id, label: m.name }))}
        onChange={setWho}
      />
      <PinPad onSubmit={(pin) => void approve(pin)} error={problem} disabled={checking} />
    </div>
  );
}
