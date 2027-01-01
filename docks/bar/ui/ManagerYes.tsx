import { callServer, ServerError, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, PIN_LENGTH, PinPad, Select, Sheet } from '@flicker/ui';
import { useState } from 'react';
import { Hint, post, Problem, problemText, useRecordId, useWork, Waiting, Why } from './common';

interface Person {
  readonly id: string;
  readonly name: string;
  readonly role: string;
}

/**
 * Takes something back with a reason. Who may not do it alone hands the device to a manager, whose PIN
 * counts for this one thing and this sum.
 */
export function TakeBack({
  open,
  onClose,
  onDone,
  title,
  note,
  button,
  usual,
  path,
  action,
  recordId,
  amountPaise,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
  title: string;
  note: string;
  button: string;
  usual: readonly string[];
  path: string;
  action: 'bills.void' | 'orders.cancel_accepted';
  recordId: string;
  amountPaise: number;
}) {
  const { can } = useSignedIn();
  const [reason, setReason] = useState<string>();
  const [asksManager, setAsksManager] = useState(false);
  const [problem, setProblem] = useState<string>();
  const changeId = useRecordId();
  const { run, busy } = useWork();
  const alone = can(action);

  const send = (manager?: { staffId: string; pin: string }) =>
    run(
      async () => {
        setProblem(undefined);
        let approvalId = null;
        if (manager) {
          const about = { action, recordId, amountPaise };
          const body = { id: crypto.randomUUID(), ...manager, ...about };
          ({ id: approvalId } = await callServer<{ id: string }>('/api/approvals', {
            ...{ method: 'POST', body },
          }));
        }
        await post(path, changeId({ path, reason }), { reason, approvalId });
        onDone();
      },
      (error) => {
        const isPin = error instanceof ServerError && error.code.startsWith('PIN');
        setProblem(isPin ? error.message : problemText(error));
      },
    );
  const close = () => {
    setAsksManager(false);
    setReason(undefined);
    setProblem(undefined);
    onClose();
  };
  return (
    <Sheet
      open={open}
      onClose={close}
      title={title}
      {...(asksManager
        ? {}
        : {
            actions: (
              <Button
                block
                look="danger"
                busy={busy}
                disabled={reason === undefined}
                onClick={() => (alone ? void send() : setAsksManager(true))}
              >
                {alone ? button : 'Ask a manager'}
              </Button>
            ),
          })}
    >
      {asksManager ? (
        <ManagerPin problem={problem} busy={busy} onPin={(manager) => void send(manager)} />
      ) : (
        <>
          <Hint>{note}</Hint>
          <Why usual={usual} onChange={setReason} />
          <Problem text={problem} />
        </>
      )}
    </Sheet>
  );
}

function ManagerPin({
  problem,
  busy,
  onPin,
}: {
  problem: string | undefined;
  busy: boolean;
  onPin: (manager: { staffId: string; pin: string }) => void;
}) {
  const { data, error, reload } = useServer<{ staff: readonly Person[] }>('/api/device');
  const [chosen, setChosen] = useState('');
  if (!data) return <Waiting error={error} reload={() => reload()} />;
  const managers = data.staff.filter((one) => one.role === 'owner' || one.role === 'manager');
  const staffId = managers.some((one) => one.id === chosen) ? chosen : managers[0]?.id;
  if (staffId === undefined) {
    return <Hint>No manager has a PIN. The owner can add one in Staff.</Hint>;
  }
  return (
    <>
      <Select
        label="Manager"
        value={staffId}
        options={managers.map((one) => ({ value: one.id, label: one.name }))}
        onChange={setChosen}
      />
      <p className="text-center text-label">Manager’s {PIN_LENGTH}-digit PIN</p>
      <PinPad disabled={busy} error={problem} onSubmit={(pin) => onPin({ staffId, pin })} />
    </>
  );
}
