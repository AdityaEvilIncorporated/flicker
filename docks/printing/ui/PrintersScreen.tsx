import {
  callServer,
  useOnline,
  useServer,
  useSignedIn,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Button, Empty, PageHeader } from '@flicker/ui';
import { ChevronRight } from 'lucide-react';
import { ChoicesPage } from './ChoicesPage';
import { CARD, Hint, OfflineNote, Page, useWork, Waiting } from './common';
import { canReach, pickPrinter } from './connect';
import { setLink, useLinks } from './links';
import {
  jobTitle,
  PRINTERS,
  PRINTING_PATH,
  problemOf,
  PURPOSES,
  timeText,
  type Job,
  type JobPage,
  type Printer,
} from './model';
import { PrinterForm } from './PrinterForm';
import { RecentPage } from './RecentPage';
import { TestPage, useTest } from './TestPage';

export default function PrintersScreen({ canChange, canFinish, rest }: ScreenProps) {
  const printers = useServer<{ printers: Printer[] }>(`${PRINTING_PATH}/printers`, { live: true });
  const { can } = useSignedIn();
  const mayManage = can('devices.manage');
  const mayChoose = can('docks.manage');
  const [page = '', id = '', more = ''] = rest.split('/');
  if (page === 'what-prints' && mayChoose) return <ChoicesPage canChange={canChange} />;
  if (page === 'recent') return <RecentPage canChange={canChange} />;
  const list = printers.data?.printers;
  if (!list) {
    return (
      <Page>
        <OfflineNote />
        <Waiting error={printers.error} reload={() => printers.reload()} />
      </Page>
    );
  }
  if (page === 'new' && mayManage && canChange) return <PrinterForm key="new" />;
  const chosen = list.find((p) => p.id === id);
  if (page === 'edit' && chosen && mayManage) {
    return <PrinterForm key={id} printer={chosen} canChange={canChange} />;
  }
  if (page === 'test' && chosen) return <TestPage key={more} printer={chosen} jobId={more} />;
  return (
    <List
      printers={list}
      mayManage={mayManage}
      mayChoose={mayChoose}
      canChange={canChange}
      canFinish={canFinish}
    />
  );
}

function List({
  printers,
  mayManage,
  mayChoose,
  canChange,
  canFinish,
}: {
  printers: readonly Printer[];
  mayManage: boolean;
  mayChoose: boolean;
  canChange: boolean;
  canFinish: boolean;
}) {
  const online = useOnline();
  const { person } = useSignedIn();
  const links = useLinks();
  const { run, busy } = useWork();
  const test = useTest();
  const atDevice = person.staffId !== undefined;
  return (
    <Page>
      <PageHeader title="Printers" />
      <OfflineNote />
      <Unprinted canFinish={canFinish} />
      {printers.length === 0 ? (
        <Empty title="No printers yet">
          {mayManage
            ? 'Add one on the device it is connected to.'
            : 'The owner or a manager can add one.'}
        </Empty>
      ) : (
        <ul aria-label="Printers" className={CARD}>
          {printers.map((p) => {
            const here = links[p.id]?.reach === p.reach;
            return (
              <li key={p.id} className="flex flex-col gap-2 px-4 py-3">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 grow">
                    <p className="text-title">{p.name}</p>
                    <Hint>
                      {PURPOSES[p.purpose]}, {p.paperMm} mm
                      {atDevice && (here ? '. Prints from this device.' : '. Not on this device.')}
                    </Hint>
                  </div>
                  {mayManage && (
                    <a
                      href={`${PRINTERS}/edit/${p.id}`}
                      aria-label={`Change ${p.name}`}
                      className="flex min-h-touch shrink-0 items-center px-2 text-label-lg text-primary"
                    >
                      Change
                    </a>
                  )}
                </div>
                {atDevice && canChange && (
                  <div>
                    {here ? (
                      <Button
                        look="secondary"
                        disabled={!online || test.busy}
                        aria-label={`Test print on ${p.name}`}
                        onClick={() => void test.start(p.id)}
                      >
                        Test print
                      </Button>
                    ) : canReach(p.reach) ? (
                      <Button
                        look="secondary"
                        disabled={!online || busy || test.busy}
                        aria-label={`Use ${p.name} on this device`}
                        onClick={() =>
                          void run(async () => {
                            const link = await pickPrinter(p.reach);
                            if (!link) return;
                            setLink(p.id, link);
                            await test.start(p.id);
                          })
                        }
                      >
                        Use on this device
                      </Button>
                    ) : (
                      <Hint>
                        This browser cannot reach it. Use Chrome or Edge on the device it is
                        connected to.
                      </Hint>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {printers.length > 0 && !atDevice && (
        <Hint>To print, open this page on the device that the printer is connected to.</Hint>
      )}
      {mayManage && canChange && (
        <Button
          look={printers.length === 0 ? 'primary' : 'secondary'}
          disabled={!online}
          onClick={() => (window.location.hash = `${PRINTERS}/new`)}
        >
          Add printer
        </Button>
      )}
      <ul className={CARD}>
        {mayChoose && <Way href={`${PRINTERS}/what-prints`}>What prints</Way>}
        <Way href={`${PRINTERS}/recent`}>Recent slips</Way>
      </ul>
    </Page>
  );
}

const Way = ({ href, children }: { href: string; children: string }) => (
  <li>
    <a href={href} className="flex min-h-14 items-center justify-between gap-3 px-4 text-label-lg">
      {children}
      <ChevronRight aria-hidden className="size-5 text-on-surface-variant" />
    </a>
  </li>
);

const whyNot = (job: Job): string => {
  if (job.state === 'waiting') return 'Waits for a printer.';
  if (job.state === 'taken') return 'Printing now.';
  if (job.state === 'asking') return 'Print it?';
  return `${problemOf(job.error)}${job.mayHavePrinted ? ' It may be out already: look at the printer first.' : ''}`;
};

/** What has not come out, with a way to end each. Nothing at all when everything has. */
function Unprinted({ canFinish }: { canFinish: boolean }) {
  const online = useOnline();
  const jobs = useServer<JobPage>(`${PRINTING_PATH}/jobs?show=open`, {
    live: true,
    liveEveryMs: 1_500,
  });
  const { run, busy } = useWork();
  const open = (jobs.data?.jobs ?? []).filter((j) => j.kind !== 'test');
  if (open.length === 0) return null;
  const decide = (id: string, to: 'retry' | 'print' | 'skip') =>
    void run(async () => {
      try {
        await callServer(`${PRINTING_PATH}/jobs/${id}/${to}`, { method: 'POST', body: {} });
      } finally {
        jobs.reload({ background: true });
      }
    });
  const off = !online || busy || !canFinish;
  const total = jobs.data?.total ?? 0;
  return (
    <section aria-labelledby="unprinted" className="flex flex-col gap-2">
      <h2 id="unprinted" className="text-title">
        Not printed
      </h2>
      <ul className={CARD}>
        {open.map((j) => (
          <li key={j.id} className="flex flex-col gap-2 px-4 py-3">
            <div>
              <p className="text-title">{jobTitle(j)}</p>
              <Hint>
                {timeText(j.createdAt)}. {whyNot(j)}
              </Hint>
            </div>
            {j.state !== 'taken' && (
              <div className="flex gap-2">
                {j.state !== 'waiting' && !j.emptied && (
                  <Button
                    disabled={off}
                    onClick={() => decide(j.id, j.state === 'asking' ? 'print' : 'retry')}
                  >
                    {j.state === 'asking' ? 'Print' : 'Print again'}
                  </Button>
                )}
                <Button look="secondary" disabled={off} onClick={() => decide(j.id, 'skip')}>
                  Do not print
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {jobs.data?.next != null && <Hint>These are the newest of {total}.</Hint>}
    </section>
  );
}
