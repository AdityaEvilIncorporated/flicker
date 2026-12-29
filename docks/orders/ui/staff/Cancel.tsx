import { callServer, ServerError, useOnline, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, Field, PIN_LENGTH, PinPad, Select, useToast } from '@flicker/ui';
import { useRef, useState } from 'react';
import { Header, problemText, send, Reason, useFresh, useSave, Waiting } from './common';
import {
  amountText,
  IN_KITCHEN,
  lineName,
  orderHref,
  orderTitle,
  rupees,
  type Order,
} from './model';

const REASONS = [
  'Guest changed their mind',
  'Entered by mistake',
  'Item not available',
  'Waited too long',
  'Other',
].map((r) => ({ value: r, label: r }));

interface Person {
  id: string;
  name: string;
  role: string;
}

/** Cancels one line, or all of them (`all`). Once sent, it needs a manager. */
export function Cancel({ orderId, lineId }: { orderId: string; lineId: string }) {
  const { data, error, reload } = useFresh<{ order: Order }>(`/api/docks/orders/orders/${orderId}`);
  const { can } = useSignedIn();
  const online = useOnline();
  const { run, busy } = useSave();
  const toast = useToast();
  const [reason, setReason] = useState(REASONS[0]?.value ?? '');
  const [other, setOther] = useState('');
  const [pinError, setPinError] = useState<string>();
  const [chosen, setChosen] = useState('');
  const recordId = useRef(crypto.randomUUID());
  // What the manager is shown. If it changes, the PIN starts again.
  const [seen, setSeen] = useState<{ paise: number; changed: boolean }>();

  if (!online) {
    return (
      <>
        <Header back={orderHref(orderId)} title="Cancel" />
        <Reason>Cancelling needs the internet.</Reason>
      </>
    );
  }
  if (!data) return <Waiting error={error} reload={reload} what="the order" />;
  const { order } = data;
  const line = order.lines.find((l) => l.lineId === lineId);
  const back = orderHref(orderId);
  if (lineId !== 'all' && !line) return <a href={back}>Back to the order</a>;

  const amountPaise = line ? line.linePaise : order.totalPaise;
  if (seen?.paise !== amountPaise) setSeen({ paise: amountPaise, changed: seen !== undefined });
  const what = line ? `${amountText(line.amount)} ${lineName(line)}` : 'the whole order';
  const needsPin = IN_KITCHEN.has(order.stage) && !can('orders.cancel_accepted');
  const why = reason === 'Other' ? other.trim() : reason;
  const path = line ? `/orders/${orderId}/lines/${lineId}/cancel` : `/orders/${orderId}/cancel`;

  const cancel = (approve: () => Promise<string | null>) =>
    run(async () => {
      try {
        setPinError(undefined);
        const approvalId = await approve();
        await send(path, { body: { reason: why, approvalId }, recordId: recordId.current });
        toast('Cancelled');
        window.location.hash = back;
      } catch (failure) {
        // A wrong PIN stays here to be typed again.
        if (failure instanceof ServerError && failure.code.startsWith('PIN')) {
          setPinError(failure.message);
        } else {
          toast(problemText(failure), { failed: true });
          reload();
        }
        recordId.current = crypto.randomUUID();
      }
    });

  return (
    <>
      <Header back={back} title={line ? 'Cancel item' : 'Cancel order'} />
      <div className="rounded-md border border-error bg-error-container p-3 text-on-error-container">
        <p className="text-title">
          Cancel {what} ({rupees(amountPaise)})
        </p>
        <p>{orderTitle(order)}</p>
      </div>
      {seen?.changed && (
        <p role="alert" className="text-error">
          The amount changed to {rupees(amountPaise)}. Check it, then enter the PIN again.
        </p>
      )}
      <Select label="Reason" value={reason} options={REASONS} onChange={setReason} />
      {reason === 'Other' && (
        <Field
          label="What happened"
          maxLength={80}
          value={other}
          onChange={(e) => setOther(e.target.value)}
        />
      )}
      {needsPin ? (
        <ManagerPin
          key={amountPaise}
          chosen={chosen}
          onChoose={setChosen}
          error={pinError}
          disabled={busy || why === ''}
          onPin={(staffId, pin) =>
            void cancel(async () => {
              const { id } = await callServer<{ id: string }>('/api/approvals', {
                method: 'POST',
                body: {
                  id: crypto.randomUUID(),
                  staffId,
                  pin,
                  action: 'orders.cancel_accepted',
                  recordId: line ? lineId : orderId,
                  amountPaise,
                },
              });
              return id;
            })
          }
        />
      ) : (
        <Button
          look="danger"
          busy={busy}
          disabled={why === ''}
          onClick={() => void cancel(() => Promise.resolve(null))}
        >
          Cancel {line ? 'item' : 'order'}
        </Button>
      )}
    </>
  );
}

function ManagerPin({
  chosen,
  onChoose,
  onPin,
  error,
  disabled,
}: {
  chosen: string;
  onChoose: (id: string) => void;
  onPin: (staffId: string, pin: string) => void;
  error: string | undefined;
  disabled: boolean;
}) {
  const device = useServer<{ staff: Person[] }>('/api/device');
  if (!device.data) {
    return <Waiting error={device.error} reload={device.reload} what="the managers" />;
  }
  const managers = device.data.staff.filter((p) => p.role === 'owner' || p.role === 'manager');
  const staffId = chosen || managers[0]?.id;
  if (!staffId) return <p>No manager has a PIN. The owner can add one in Staff.</p>;
  return (
    <>
      <Select
        label="Manager"
        value={staffId}
        options={managers.map((m) => ({ value: m.id, label: m.name }))}
        onChange={onChoose}
      />
      <p className="text-center text-label">Manager's {PIN_LENGTH}-digit PIN</p>
      <PinPad disabled={disabled} error={error} onSubmit={(pin) => onPin(staffId, pin)} />
    </>
  );
}
