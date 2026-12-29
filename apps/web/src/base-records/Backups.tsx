import { callServer } from '@flicker/dock-sdk/ui';
import { useEffect, useState } from 'react';
import { CARD, WARNING } from './parts';
import { when } from './words';

interface Report {
  lastGood: string | null;
  old: boolean;
  runs: { at: string; ok: boolean }[];
}

/** When this restaurant's data was last backed up. Read from the server each time, never kept. */
export default function Backups({ online }: { online: boolean }) {
  const [report, setReport] = useState<Report | 'failed'>();

  useEffect(() => {
    if (!online) return;
    let current = true;
    callServer<Report>('/api/backups').then(
      (answer) => current && setReport(answer),
      () => current && setReport('failed'),
    );
    return () => void (current = false);
  }, [online]);

  return (
    <section className={CARD} aria-labelledby="backups">
      <h2 id="backups" className="text-title">
        Automatic backups
      </h2>
      {report === undefined ? (
        <p className="mt-1 text-on-surface-variant">
          {online ? 'Looking…' : 'Needs the internet to show when the last one ran.'}
        </p>
      ) : report === 'failed' ? (
        <p className="mt-1">Could not find out when the last backup ran.</p>
      ) : (
        <Told {...report} />
      )}
    </section>
  );
}

function Told({ lastGood, old, runs }: Report) {
  if (lastGood === null && runs.length === 0) {
    return <p className="mt-1">No backup has been made yet.</p>;
  }
  return (
    <>
      {old && (
        <p role="status" className={`${WARNING} mt-2`}>
          {lastGood === null
            ? 'No backup has worked yet.'
            : 'The last good backup is more than a day old.'}{' '}
          Download your own copy now.
        </p>
      )}
      {lastGood !== null && (
        <>
          <p className="mt-2">
            Last good backup
            <span className="block text-title">{when(lastGood)}</span>
          </p>
          <p className="text-caption text-on-surface-variant">
            Anything recorded after this time is not in it.
          </p>
        </>
      )}
      {runs.length > 0 && (
        <>
          <h3 className="mt-3 text-label-lg">Last runs</h3>
          <ul className="divide-y divide-outline-variant">
            {runs.map((run) => (
              <li key={run.at} className="flex justify-between gap-3 py-2">
                <span>{when(run.at)}</span>
                <span className={run.ok ? 'font-semibold' : 'font-semibold text-error'}>
                  {run.ok ? 'Done' : 'Failed'}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
