import { Button } from '@flicker/ui';
import { CircleCheck, Download } from 'lucide-react';
import { useState } from 'react';
import { useOfflineStatus } from '../offline/SyncBadge';
import { takeNewVersion, useNewVersion } from './new-version';

export default function Update() {
  const version = useNewVersion();
  const { waiting, stuck } = useOfflineStatus();
  const [busy, setBusy] = useState(false);
  const unsent = waiting + stuck;
  if (!version) {
    return (
      <div className="flex flex-col items-center gap-3 text-center">
        <CircleCheck aria-hidden className="size-12 text-primary" />
        <h2 className="text-heading">No new version is waiting</h2>
      </div>
    );
  }
  return (
    <>
      <span
        aria-hidden
        className="grid size-14 place-items-center rounded-md bg-primary-container text-on-primary-container"
      >
        <Download className="size-7" />
      </span>
      <h2 className="text-heading">A new version is ready</h2>
      <p className="text-on-surface-variant">
        The app restarts and you sign in again. What is saved on this device stays.
      </p>
      {unsent > 0 && (
        <p>
          {unsent === 1 ? '1 record is' : `${unsent} records are`} not sent yet.{' '}
          {unsent === 1 ? 'It stays' : 'They stay'} here.
        </p>
      )}
      <Button
        block
        busy={busy}
        onClick={() => {
          setBusy(true);
          takeNewVersion(version);
        }}
      >
        Update now
      </Button>
      <p className="text-on-surface-variant">
        Or leave it. It updates by itself while the screen is locked and nothing is waiting.
      </p>
    </>
  );
}
