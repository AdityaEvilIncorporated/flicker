import { callServer, useServer } from '@flicker/dock-sdk/ui';
import { Button, QrDisplay } from '@flicker/ui';
import { CircleCheck } from 'lucide-react';
import { useEffect, useState } from 'react';
import { NewDevice } from './NewDevice';
import { Page } from './parts';
import { joinAddress } from './scanned-code';

interface Shown {
  readonly id: string;
  readonly code: string;
  readonly expiresAt: string;
  readonly name: string;
}
type State = 'waiting' | 'used' | 'ended';

const ASK_EVERY_MS = 3_000;
const time = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short' });

/** The owner names a device and shows a code, the device scans it, and then the next one. */
export function AddDevice() {
  const { data, reload } = useServer<{ devices: { name: string; removedAt: string | null }[] }>(
    '/api/devices',
  );
  const [shown, setShown] = useState<Shown>();
  const [state, setState] = useState<State>('waiting');
  const id = shown?.id;

  useEffect(() => {
    if (id === undefined || state !== 'waiting') return undefined;
    const timer = window.setInterval(() => {
      callServer<{ state: State }>(`/api/device-codes/${id}`, { background: true }).then(
        (answer) => setState(answer.state),
        // Asked again in a moment.
        () => undefined,
      );
    }, ASK_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [id, state]);

  const next = () => {
    setShown(undefined);
    setState('waiting');
    reload();
  };

  return (
    <Page title="Add a phone or till" back="#/settings/devices">
      {shown === undefined ? (
        <NewDevice
          action="Show code"
          taken={data?.devices.filter((d) => !d.removedAt).map((d) => d.name) ?? []}
          onSave={async (device) => {
            const made = await callServer<Omit<Shown, 'name'>>('/api/device-codes', {
              method: 'POST',
              body: { id: crypto.randomUUID(), ...device },
            });
            setShown({ ...made, name: device.name });
          }}
        />
      ) : state === 'waiting' ? (
        <>
          <QrDisplay value={joinAddress(shown.code)} label={`Code to add ${shown.name}`} />
          <div className="text-center">
            <p className="text-title">Scan it with the camera of {shown.name}</p>
            <p className="text-on-surface-variant">
              It works once, until {time.format(new Date(shown.expiresAt))}.
            </p>
          </div>
          <Button look="quiet" onClick={next}>
            Cancel
          </Button>
        </>
      ) : (
        <div className="mx-auto flex w-full max-w-sm flex-col items-center gap-4 text-center">
          {state === 'used' && <CircleCheck aria-hidden className="size-12 text-primary" />}
          <p role="status" className="text-heading">
            {state === 'used' ? `${shown.name} is added` : 'This code has ended'}
          </p>
          <Button block onClick={next}>
            {state === 'used' ? 'Add another' : 'Make a new code'}
          </Button>
        </div>
      )}
    </Page>
  );
}
