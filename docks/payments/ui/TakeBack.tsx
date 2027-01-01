import { callServer, ServerError, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Field, PIN_LENGTH, PinPad, Select, Sheet, useToast } from '@flicker/ui';
import { useRef, useState } from 'react';
import { ANSWER_MS, Hint, Problem, problemText, useWork, Waiting } from './common';
import { METHOD, PAYMENTS_PATH, rupees, type Payment } from './model';

const OTHER = 'Other';
const REASONS = ['Wrong amount', 'Paid another way', 'The money did not come', 'Wrong bill', OTHER];
const ACTION = 'payments.reverse';

interface Manager {
  readonly staffId: string;
  readonly pin: string;
}

/** A payment that was recorded by mistake. A manager says yes, and it stays in the list. */
export function TakeBack({
  payment,
  onClose,
  onDone,
}: {
  payment: Payment;
  onClose: () => void;
  onDone: () => void;
}) {
  const { can } = useSignedIn();
  const toast = useToast();
  const { run, busy } = useWork();
  const [picked, setPicked] = useState(REASONS[0] ?? OTHER);
  const [other, setOther] = useState('');
  const [problem, setProblem] = useState<string>();
  const [pinError, setPinError] = useState<string>();
  const id = useRef(crypto.randomUUID());
  const reason = picked === OTHER ? other.trim() : picked;
  const { amountPaise } = payment;

  const save = (manager?: Manager) =>
    run(
      async () => {
        setProblem(undefined);
        setPinError(undefined);
        let approvalId: string | null = null;
        if (manager) {
          const about = { action: ACTION, recordId: payment.id, amountPaise };
          const yes = await callServer<{ id: string }>('/api/approvals', {
            ...{ method: 'POST', timeoutMs: ANSWER_MS },
            body: { id: crypto.randomUUID(), ...manager, ...about },
          });
          approvalId = yes.id;
        }
        await callServer(`${PAYMENTS_PATH}/payments/${payment.id}/reverse`, {
          ...{ method: 'POST', recordId: id.current, timeoutMs: ANSWER_MS },
          body: { reason, approvalId },
        });
        toast('Payment taken back');
        onDone();
      },
      (error) => {
        if (error instanceof ServerError && error.code.startsWith('PIN')) {
          setPinError(error.message);
        } else setProblem(problemText(error));
      },
    );
  return (
    <Sheet
      open
      onClose={onClose}
      title={`Take back ${METHOD[payment.method]} ${rupees(amountPaise)}?`}
      actions={
        can(ACTION) && (
          <Button
            block
            look="danger"
            busy={busy}
            disabled={reason === ''}
            onClick={() => void save()}
          >
            Take back
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-3">
        <Hint>For a payment that was written down wrongly. It stays in the list, struck out.</Hint>
        <Select
          label="Reason"
          value={picked}
          options={REASONS.map((r) => ({ value: r, label: r }))}
          onChange={setPicked}
        />
        {picked === OTHER && (
          <Field
            label="In your words"
            maxLength={80}
            value={other}
            onChange={(e) => setOther(e.target.value)}
          />
        )}
        <Problem text={problem} />
        {!can(ACTION) && (
          <ManagerPin
            error={pinError}
            disabled={busy || reason === ''}
            onPin={(manager) => void save(manager)}
          />
        )}
      </div>
    </Sheet>
  );
}

function ManagerPin({
  onPin,
  error,
  disabled,
}: {
  onPin: (manager: Manager) => void;
  error: string | undefined;
  disabled: boolean;
}) {
  const listed = useServer<{ staff: { id: string; name: string; role: string }[] }>('/api/device');
  const [chosen, setChosen] = useState('');
  if (!listed.data) return <Waiting error={listed.error} reload={() => listed.reload()} />;
  const managers = listed.data.staff.filter((p) => p.role === 'owner' || p.role === 'manager');
  const staffId = managers.find((m) => m.id === chosen)?.id ?? managers[0]?.id;
  if (staffId === undefined) {
    return <Hint>No manager has a PIN. The owner can add one in Staff.</Hint>;
  }
  return (
    <>
      <Select
        label="Manager"
        value={staffId}
        options={managers.map((m) => ({ value: m.id, label: m.name }))}
        onChange={setChosen}
      />
      <p className="text-center text-label">Manager’s {PIN_LENGTH}-digit PIN</p>
      <PinPad disabled={disabled} error={error} onSubmit={(pin) => onPin({ staffId, pin })} />
    </>
  );
}
