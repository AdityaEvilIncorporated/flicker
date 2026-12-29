import { callsAreHeld } from '@flicker/dock-sdk/ui';
import { Button } from '@flicker/ui';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { Failure } from '../base/parts';
import { useOfflineStatus } from '../offline/SyncBadge';
import { CARD } from './parts';

async function download(): Promise<void> {
  if (callsAreHeld()) throw new Error('No connection');
  const res = await fetch('/api/export', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'X-Record-Id': crypto.randomUUID() },
  });
  if (!res.ok) throw new Error(String(res.status));
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1];
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name ?? 'data.zip';
  link.click();
  // The browser may still be reading it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function problem(error: unknown): string {
  const status = error instanceof Error ? error.message : '';
  if (status === '503') return 'Another download is being made. Try again in half a minute.';
  if (status === '401' || status === '403') return 'Only the owner may do this. Sign in again.';
  if (status === '429') return 'Too many tries. Wait a few minutes.';
  return 'The download failed. Check the internet and try again.';
}

export default function Data() {
  const { online, waiting, stuck } = useOfflineStatus();
  const unsent = waiting + stuck;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);

  const start = async () => {
    setBusy(true);
    setError(undefined);
    setDone(false);
    try {
      await download();
      setDone(true);
    } catch (caught) {
      setError(problem(caught));
    }
    setBusy(false);
  };

  return (
    <>
      <section className={CARD}>
        <h2 className="text-title">Your own copy</h2>
        <p className="mt-1 text-on-surface-variant">
          Everything this restaurant has recorded, as spreadsheet files (CSV) in one zip file. It
          holds names and phone numbers, so keep it somewhere safe. The activity log notes each
          download.
        </p>
      </section>
      {unsent > 0 && (
        <p>
          {unsent === 1 ? '1 record on this device is' : `${unsent} records on this device are`} not
          on the server, so the copy will not have {unsent === 1 ? 'it' : 'them'}.
        </p>
      )}
      <p className="text-on-surface-variant">
        The app cannot show yet when the last automatic backup ran.
      </p>
      <Failure>{error}</Failure>
      {done && <p role="status">Downloaded. Look in this device’s Downloads.</p>}
      {!online && <p role="status">No connection. The download needs the internet.</p>}
      <Button
        block
        busy={busy}
        disabled={!online}
        icon={<Download aria-hidden className="size-5" />}
        onClick={() => void start()}
      >
        Download my data
      </Button>
    </>
  );
}
