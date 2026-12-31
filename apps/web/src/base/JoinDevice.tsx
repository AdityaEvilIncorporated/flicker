import { callServer } from '@flicker/dock-sdk/ui';
import { AppShell, Button } from '@flicker/ui';
import { useSyncExternalStore } from 'react';
import { useOfflineStatus } from '../offline/SyncBadge';
import { flags } from './flags';
import { Failure, useSend } from './parts';
import { onScannedCode, scannedCode } from './scanned-code';
import { isCode } from './sign-in';

const leave = () => {
  window.location.hash = '';
};

/** What a new phone shows once it has scanned the code on the owner's screen. */
export default function JoinDevice({ name }: { name: string }) {
  const scanned = useSyncExternalStore(onScannedCode, scannedCode);
  const { waiting, stuck } = useOfflineStatus();
  const { busy, error, send, setError } = useSend();

  const join = () =>
    void send(async () => {
      try {
        await callServer('/api/devices/join', {
          method: 'POST',
          body: scanned,
          quiet: true,
          signInStep: true,
        });
      } catch (caught) {
        if (!isCode(caught, 'CONFLICT')) throw caught;
        return setError('This device is already set up, or another one has taken its name.');
      }
      flags.setDevice(true);
      flags.setUnheard(false);
      leave();
    });

  return (
    <AppShell title={name} mark>
      <div className="mx-auto flex w-full max-w-sm flex-col gap-4">
        <h2 className="text-headline">Use this device for staff</h2>
        {scanned ? (
          <>
            <p>
              Staff will sign in here with their PIN. If you are signed in by email here, that ends.
            </p>
            {waiting + stuck > 0 && (
              <p role="status">This browser still holds records that were not sent.</p>
            )}
            <Failure>{error}</Failure>
            <Button block busy={busy} onClick={join}>
              Set up device
            </Button>
          </>
        ) : (
          <p>Scan the code on the owner’s screen again.</p>
        )}
        <Button look="quiet" disabled={busy} onClick={leave}>
          Not now
        </Button>
      </div>
    </AppShell>
  );
}
