import { callServer, useOnline, useServer } from '@flicker/dock-sdk/ui';
import { Button, Empty, PageHeader, useToast } from '@flicker/ui';
import { useState } from 'react';
import { CARD, Hint, OfflineNote, Page, useWork, Waiting } from './common';
import { jobTitle, PRINTERS, PRINTING_PATH, timeText, type Job, type JobPage } from './model';

const STATES: Readonly<Record<Job['state'], string>> = {
  asking: 'Not printed yet',
  waiting: 'Waits for a printer',
  taken: 'Printing now',
  printed: 'Printed',
  failed: 'Did not print',
  skipped: 'Not printed',
};

/** The slips of the last days, for one more copy. */
export function RecentPage({ canChange }: { canChange: boolean }) {
  const online = useOnline();
  const toast = useToast();
  const first = useServer<JobPage>(`${PRINTING_PATH}/jobs?show=all`, {
    live: true,
    liveEveryMs: 3_000,
  });
  const [older, setOlder] = useState<JobPage>();
  const { run, busy } = useWork();
  if (!first.data) {
    return <Waiting error={first.error} reload={() => first.reload()} />;
  }
  const next = older ? older.next : first.data.next;
  const known = new Set(first.data.jobs.map((j) => j.id));
  const jobs = [...first.data.jobs, ...(older?.jobs ?? []).filter((j) => !known.has(j.id))].filter(
    (j) => j.kind !== 'test',
  );
  const more = () =>
    run(async () => {
      const page = await callServer<JobPage>(`${PRINTING_PATH}/jobs?show=all&after=${next}`);
      setOlder((had) => ({ ...page, jobs: [...(had?.jobs ?? []), ...page.jobs] }));
    });
  const copy = (job: Job) =>
    run(async () => {
      await callServer(`${PRINTING_PATH}/jobs/${job.id}/copy`, { method: 'POST', body: {} });
      toast('A copy is on its way to the printer.');
    });
  return (
    <Page>
      <PageHeader back={PRINTERS} title="Recent slips" />
      <OfflineNote />
      {jobs.length === 0 ? (
        <Empty title="No slips yet">Slips of the last 15 days are listed here.</Empty>
      ) : (
        <ul aria-label="Recent slips" className={CARD}>
          {jobs.map((j) => (
            <li key={j.id} className="flex min-h-16 items-center gap-3 px-3 py-2">
              <div className="min-w-0 grow">
                <p className="text-title">{jobTitle(j)}</p>
                <Hint>
                  {timeText(j.createdAt)}. {STATES[j.state]}
                  {j.practice ? ', practice' : ''}
                </Hint>
              </div>
              {canChange && !j.emptied && ['printed', 'skipped', 'failed'].includes(j.state) && (
                <Button
                  look="secondary"
                  disabled={!online || busy}
                  aria-label={`Print a copy of ${jobTitle(j)}`}
                  onClick={() => void copy(j)}
                >
                  Copy
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {next !== null && (
        <Button look="secondary" busy={busy} disabled={!online} onClick={() => void more()}>
          Show older slips
        </Button>
      )}
    </Page>
  );
}
