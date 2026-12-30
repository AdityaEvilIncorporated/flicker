import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useDevice,
  useOnline,
  useServer,
  useSignedIn,
} from '@flicker/dock-sdk/ui';
import { Button, Field, PIN_LENGTH, PinPad, Select, useToast } from '@flicker/ui';
import { useEffect, useRef, useState } from 'react';
import type { OfflineCancel } from '../../offline-bodies';
import {
  ANSWER_MS,
  Header,
  OfflineNote,
  problemText,
  Reason,
  send,
  useRemember,
  useSave,
  Waiting,
} from './common';
import { amountText, IN_KITCHEN, lineName, orderHref, orderTitle, rupees } from './model';
import { useOrder } from './orders';
import { isStopped } from './unsent';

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
}
interface Manager {
  staffId: string;
  pin: string;
}
const ACTION = 'orders.cancel_accepted';

/** The PIN was not taken, so it stays on the screen to be typed again. */
class PinRefused extends Error {}

/** Cancels one line, or all of them (`all`). Once sent, it needs a manager. */
export function Cancel({ orderId, lineId }: { orderId: string; lineId: string }) {
  const { order, since, error, reload } = useOrder(orderId);
  const { can } = useSignedIn();
  const online = useOnline();
  const device = useDevice();
  const remember = useRemember();
  const { run, busy } = useSave();
  const toast = useToast();
  const [reason, setReason] = useState(REASONS[0]?.value ?? '');
  const [other, setOther] = useState('');
  const [pinError, setPinError] = useState<string>();
  const [chosen, setChosen] = useState('');
  const recordId = useRef(crypto.randomUUID());
  // What the manager is shown. If it changes, the PIN starts again.
  const [seen, setSeen] = useState<{ paise: number; changed: boolean }>();

  const back = orderHref(orderId);
  if (!online && !device) {
    return (
      <>
        <Header back={back} title="Cancel" />
        <Reason>Cancelling needs the internet.</Reason>
      </>
    );
  }
  if (!order) return <Waiting error={error} reload={reload} what="the order" />;
  const line = order.lines.find((l) => l.lineId === lineId);
  const lines = order.lines.filter((l) => l.cancelled === null && (!line || l === line));
  if ((lineId !== 'all' && !line) || lines.length === 0 || isStopped(order)) {
    return <a href={back}>Back to the order</a>;
  }

  const amountPaise = line ? line.linePaise : order.totalPaise;
  if (seen?.paise !== amountPaise) setSeen({ paise: amountPaise, changed: seen !== undefined });
  const what = line ? `${amountText(line.amount)} ${lineName(line)}` : 'the whole order';
  const needsPin = IN_KITCHEN.has(order.stage) && !can(ACTION);
  const why = reason === 'Other' ? other.trim() : reason;

  async function onServer(manager: Manager | undefined) {
    let approvalId: string | null = null;
    if (manager) {
      try {
        const approval = await callServer<{ id: string }>('/api/approvals', {
          method: 'POST',
          ...(device ? { timeoutMs: ANSWER_MS } : {}),
          body: {
            id: crypto.randomUUID(),
            ...manager,
            action: ACTION,
            recordId: line ? lineId : orderId,
            amountPaise,
          },
        });
        approvalId = approval.id;
      } catch (failure) {
        if (failure instanceof ServerError && failure.code.startsWith('PIN')) {
          throw new PinRefused(failure.message);
        }
        throw failure;
      }
    }
    const path = line ? `/orders/${orderId}/lines/${lineId}/cancel` : `/orders/${orderId}/cancel`;
    const answer = await send(path, {
      body: { reason: why, approvalId },
      recordId: recordId.current,
      ...(device ? { timeoutMs: ANSWER_MS } : {}),
    });
    await remember(answer.order);
  }

  /** The lines that are on the screen, and no others: more may have been added elsewhere. */
  async function onDevice(manager: Manager | undefined) {
    if (!device || !order) return;
    const id = recordId.current;
    const names = lines.map((l) => `${amountText(l.amount)} ${lineName(l)}`).join(', ');
    const body: OfflineCancel = {
      orderId,
      lineIds: lines.map((l) => l.lineId),
      all: !line,
      what: `${orderTitle(order)}: ${names}`.slice(0, 200).trim(),
      reason: why,
      amountPaise,
    };
    let approval;
    if (manager) {
      try {
        approval = await device.approve({ ...manager, action: ACTION, recordId: id });
      } catch (failure) {
        throw new PinRefused(deviceProblem(failure));
      }
    }
    await device.save('orders.order.cancel', body, id, approval);
  }

  const cancel = (manager?: Manager) =>
    run(async () => {
      let here = false;
      try {
        setPinError(undefined);
        // What is on the device already goes first, or the server would not know the order yet.
        here = device !== undefined && (!device.online() || order.unsent);
        if (!here) {
          try {
            await onServer(manager);
          } catch (failure) {
            // It may have arrived. The same lines are then cancelled already, and nothing changes.
            if (!device || !isNoAnswer(failure)) throw failure;
            here = true;
          }
        }
        if (here) await onDevice(manager);
        toast('Cancelled', { about: 'cancel' });
        window.location.hash = back;
      } catch (failure) {
        if (failure instanceof PinRefused) setPinError(failure.message);
        else {
          toast(here ? deviceProblem(failure) : problemText(failure), {
            failed: true,
            about: 'cancel',
          });
          reload();
        }
        recordId.current = crypto.randomUUID();
      }
    });

  return (
    <>
      <Header back={back} title={line ? 'Cancel item' : 'Cancel order'} />
      <OfflineNote since={since}>
        No internet. Items that others added since are not cancelled.
      </OfflineNote>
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
          onPin={(staffId, pin) => void cancel({ staffId, pin })}
        />
      ) : (
        <Button look="danger" busy={busy} disabled={why === ''} onClick={() => void cancel()}>
          Cancel {line ? 'item' : 'order'}
        </Button>
      )}
    </>
  );
}

/** Whose PIN will do: as the server lists them or, without internet, those this device knows. */
function useManagers() {
  const online = useOnline();
  const device = useDevice();
  const listed = useServer<{ staff: (Person & { role: string })[] }>('/api/device');
  const [known, setKnown] = useState<readonly Person[]>();
  const alone = device !== undefined && (!online || isNoAnswer(listed.error));
  useEffect(() => {
    if (!alone) return undefined;
    let gone = false;
    device.approvers(ACTION).then(
      (all) => !gone && setKnown(all.map((p) => ({ id: p.staffId, name: p.name }))),
      () => !gone && setKnown([]),
    );
    return () => void (gone = true);
  }, [alone, device]);
  const managers = alone
    ? known
    : listed.data?.staff.filter((p) => p.role === 'owner' || p.role === 'manager');
  return { managers, alone, error: listed.error, reload: listed.reload };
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
  const { managers, alone, error: failed, reload } = useManagers();
  if (!managers) {
    return <Waiting error={alone ? undefined : failed} reload={reload} what="the managers" />;
  }
  const staffId = managers.some((m) => m.id === chosen) ? chosen : managers[0]?.id;
  if (!staffId) {
    return (
      <Reason>
        {alone
          ? 'No manager has signed in here in the last 14 days, so this needs the internet.'
          : 'No manager has a PIN. The owner can add one in Staff.'}
      </Reason>
    );
  }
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
