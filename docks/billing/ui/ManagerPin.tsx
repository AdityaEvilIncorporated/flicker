import {
  callServer,
  deviceProblem,
  isNoAnswer,
  ServerError,
  useDevice,
  useOnline,
  useServer,
} from '@flicker/dock-sdk/ui';
import { PIN_LENGTH, PinPad, Select } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { ANSWER_MS, Hint, Waiting } from './common';

export interface Manager {
  readonly staffId: string;
  readonly pin: string;
}
interface Person {
  id: string;
  name: string;
}

/** The PIN was not taken, so it stays on the screen to be typed again. */
export class PinRefused extends Error {}

/** A manager's yes for one thing, from the server. Gives back the id that the change sends along. */
export async function approve(
  manager: Manager,
  about: { action: string; recordId: string; amountPaise: number },
): Promise<string> {
  try {
    const { id } = await callServer<{ id: string }>('/api/approvals', {
      method: 'POST',
      timeoutMs: ANSWER_MS,
      body: { id: crypto.randomUUID(), ...manager, ...about },
    });
    return id;
  } catch (error) {
    if (error instanceof ServerError && error.code.startsWith('PIN')) {
      throw new PinRefused(error.message);
    }
    throw error;
  }
}

/** The same on this device alone, for what is saved here. */
export async function approveHere(
  device: NonNullable<ReturnType<typeof useDevice>>,
  manager: Manager,
  about: { action: string; recordId: string },
) {
  try {
    return await device.approve({ ...manager, ...about });
  } catch (error) {
    throw new PinRefused(deviceProblem(error));
  }
}

/** Whose PIN will do: as the server lists them or, without internet, those this device knows. */
function useManagers(action: string) {
  const online = useOnline();
  const device = useDevice();
  const listed = useServer<{ staff: (Person & { role: string })[] }>('/api/device');
  const [known, setKnown] = useState<readonly Person[]>();
  const alone = device !== undefined && (!online || isNoAnswer(listed.error));
  useEffect(() => {
    if (!alone) return undefined;
    let gone = false;
    device.approvers(action).then(
      (all) => !gone && setKnown(all.map((p) => ({ id: p.staffId, name: p.name }))),
      () => !gone && setKnown([]),
    );
    return () => void (gone = true);
  }, [alone, device, action]);
  const managers = alone
    ? known
    : listed.data?.staff.filter((p) => p.role === 'owner' || p.role === 'manager');
  return { managers, alone, error: listed.error, reload: listed.reload };
}

export function ManagerPin({
  action,
  onPin,
  error,
  disabled,
}: {
  action: string;
  onPin: (manager: Manager) => void;
  error: string | undefined;
  disabled: boolean;
}) {
  const { managers, alone, error: failed, reload } = useManagers(action);
  const [chosen, setChosen] = useState('');
  if (!managers) {
    return <Waiting error={alone ? undefined : failed} reload={reload} what="the managers" />;
  }
  const staffId = managers.some((m) => m.id === chosen) ? chosen : managers[0]?.id;
  if (!staffId) {
    return (
      <Hint>
        {alone
          ? 'No manager has signed in here in the last 14 days, so this needs the internet.'
          : 'No manager has a PIN. The owner can add one in Staff.'}
      </Hint>
    );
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
