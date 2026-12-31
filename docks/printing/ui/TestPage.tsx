import { callServer, leaveTo, replacePage, useServer } from '@flicker/dock-sdk/ui';
import { Button, PageHeader, useToast } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { Hint, OfflineNote, Page, useWork, Waiting } from './common';
import { isWindows } from './connect';
import { PRINTERS, PRINTING_PATH, problemOf, type Job, type Printer } from './model';

/** A slip that has not come out by then will not come by itself. */
const PATIENCE_MS = 20_000;

/** Makes a test slip and opens its page. The device with the printer prints it by itself. */
export function useTest() {
  const { run, busy } = useWork();
  const start = (printerId: string, instead = false) =>
    run(async () => {
      const { job } = await callServer<{ job: Job }>(
        `${PRINTING_PATH}/printers/${printerId}/test`,
        {
          method: 'POST',
          body: {},
        },
      );
      const page = `${PRINTERS}/test/${printerId}/${job.id}`;
      if (instead) replacePage(page);
      else window.location.hash = page;
    });
  return { start, busy };
}

export function TestPage({ printer, jobId }: { printer: Printer; jobId: string }) {
  const { data, error, reload } = useServer<{ job: Job }>(`${PRINTING_PATH}/jobs/${jobId}`, {
    live: { recordIds: [jobId] },
  });
  const test = useTest();
  const toast = useToast();
  const [nothing, setNothing] = useState(false);
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!data) return <Waiting error={error} reload={() => reload()} />;
  const { state, error: why } = data.job;
  const printed = state === 'printed';
  const bad = nothing || (!printed && (late || state === 'failed' || state === 'skipped'));
  return (
    <Page>
      <PageHeader back={PRINTERS} title="Test print" />
      <OfflineNote />
      {bad ? (
        <>
          <h2 className="text-heading">Nothing came out of {printer.name}</h2>
          {state === 'failed' && <p role="alert">{problemOf(why)}</p>}
          <ul className="list-disc pl-5">
            <li>It is switched on, with paper in it and the cover closed.</li>
            <li>The cable is in at both ends, or Bluetooth is on.</li>
            <li>
              {printer.reach === 'system'
                ? 'It works from other programs on this device, and it was chosen in the print window.'
                : isWindows()
                  ? 'Windows keeps USB printers for itself. Change it to “This device’s print window”.'
                  : 'No other program or window is using it.'}
            </li>
          </ul>
          <Button busy={test.busy} onClick={() => void test.start(printer.id, true)}>
            Try again
          </Button>
          <a
            href={`${PRINTERS}/edit/${printer.id}`}
            className="flex min-h-touch items-center justify-center text-label-lg text-primary"
          >
            Change this printer
          </a>
        </>
      ) : printed ? (
        <>
          <h2 className="text-heading">Did a slip come out of {printer.name}?</h2>
          <Button
            onClick={() => {
              toast(`${printer.name} is ready.`);
              leaveTo(PRINTERS);
            }}
          >
            Yes, it works
          </Button>
          <Button look="secondary" onClick={() => setNothing(true)}>
            Nothing came out
          </Button>
        </>
      ) : (
        <div role="status">
          <h2 className="text-heading">Printing a test</h2>
          <Hint>It comes out of {printer.name}.</Hint>
        </div>
      )}
    </Page>
  );
}
