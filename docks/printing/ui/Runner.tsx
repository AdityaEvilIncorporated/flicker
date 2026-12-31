import { callServer, useDevice, useOnline, useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { Button, useToast } from '@flicker/ui';
import { Printer as PrinterIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useWork } from './common';
import { pickPrinter } from './connect';
import { setLink, useLinks, type Links } from './links';
import {
  fits,
  jobTitle,
  PRINTERS,
  PRINTING_PATH,
  problemOf,
  slipCount,
  type JobPage,
  type Printer,
} from './model';
import type { Trouble } from './outcome';
import { printWaiting, type Desk, type Ready } from './work';

/** While slips wait for a printer in trouble, it is looked at again this often. */
const LOOK_AGAIN_MS = 15_000;
/** Without a word the print window has printed, so that the next slip is not held up. */
const ANSWER_IN_MS = 8_000;

/** On every page of a device that prints: prints, and says what did not come out. */
export default function Runner() {
  const links = useLinks();
  const { person } = useSignedIn();
  if (person.staffId === undefined || Object.keys(links).length === 0) return null;
  return <Working links={links} />;
}

function Working({ links }: { links: Links }) {
  const device = useDevice();
  const online = useOnline();
  const toast = useToast();
  const { run, busy } = useWork();
  const printers = useServer<{ printers: Printer[] }>(`${PRINTING_PATH}/printers`, {
    live: { recordIds: Object.keys(links) },
  });
  const jobs = useServer<JobPage>(`${PRINTING_PATH}/jobs?show=open`, {
    live: true,
    liveEveryMs: 1_500,
  });
  const [troubles, setTroubles] = useState<
    Readonly<Record<string, Trouble | 'choose' | undefined>>
  >({});
  const [question, setQuestion] = useState<{ title: string; answer: (yes: boolean) => void }>();
  const [kick, setKick] = useState(0);
  const again = () => setKick((n) => n + 1);

  const ready = useMemo<Ready[]>(
    () =>
      (printers.data?.printers ?? []).flatMap((printer) => {
        const link = links[printer.id];
        // Somebody changed how it is reached, so it has to be connected again.
        return link && link.reach === printer.reach ? [{ printer, link }] : [];
      }),
    [printers.data, links],
  );

  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  const desk = useMemo<Desk>(
    () => ({
      isOpen: () => open.current,
      trouble: (id, what) =>
        setTroubles((all) => (all[id] === what ? all : { ...all, [id]: what })),
      cameOut: (title) =>
        new Promise((resolve) => {
          const answer = (yes: boolean) => {
            clearTimeout(timer);
            setQuestion(undefined);
            resolve(yes);
          };
          const timer = setTimeout(() => answer(true), ANSWER_IN_MS);
          setQuestion({ title, answer });
        }),
      lost: (title) =>
        toast(`${title}: the printer could not write some names. The slip says where.`, {
          failed: true,
          about: 'printing-names',
        }),
    }),
    [toast],
  );

  const list = jobs.data?.jobs ?? [];
  const waiting = list.filter(
    (j) => j.state === 'waiting' && ready.some(({ printer }) => fits(j, printer)),
  );
  const wanted = useRef(ready);
  useEffect(() => {
    // Only the printers that something waits for: looking at a printer opens it.
    wanted.current = ready.filter(({ printer }) => waiting.some((j) => fits(j, printer)));
  });
  const { data } = jobs;
  useEffect(() => {
    if (online && wanted.current.length > 0) void printWaiting(wanted.current, device, desk);
  }, [data, ready, online, kick, device, desk]);

  const stuck = waiting.length > 0;
  useEffect(() => {
    if (!stuck) return undefined;
    const timer = setInterval(again, LOOK_AGAIN_MS);
    const usb = (navigator as { usb?: EventTarget }).usb;
    usb?.addEventListener('connect', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(timer);
      usb?.removeEventListener('connect', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [stuck]);

  const decide = (id: string, to: 'retry' | 'print' | 'skip') =>
    run(async () => {
      await callServer(`${PRINTING_PATH}/jobs/${id}/${to}`, { method: 'POST', body: {} });
      jobs.reload({ background: true });
    });

  const slips = list.filter((j) => j.kind !== 'test');
  const failed = slips.filter((j) => j.state === 'failed');
  const [first] = failed;
  const ask = slips.findLast((j) => j.state === 'asking');
  const down = ready.find(
    ({ printer }) =>
      troubles[printer.id] !== undefined &&
      waiting.some((j) => j.kind !== 'test' && fits(j, printer)),
  );

  const rows: ReactNode[] = [];
  if (question) {
    rows.push(
      <Row key="question" text={`Did it come out? ${question.title}`}>
        <Button look="secondary" onClick={() => question.answer(true)}>
          Yes
        </Button>
        <Button look="secondary" onClick={() => question.answer(false)}>
          No
        </Button>
      </Row>,
    );
  }
  if (down) {
    const { printer, link } = down;
    const trouble = troubles[printer.id];
    const count = waiting.filter((j) => j.kind !== 'test' && fits(j, printer)).length;
    rows.push(
      <Row
        key="down"
        loud
        text={`${printer.name}: ${
          trouble === 'choose' ? 'connect it again.' : problemOf(trouble ?? null)
        } ${slipCount(count)} ${count === 1 ? 'waits' : 'wait'}.`}
      >
        {trouble === 'choose' ? (
          <Button
            look="secondary"
            busy={busy}
            onClick={() =>
              void run(async () => {
                const picked = await pickPrinter(link.reach);
                if (picked) setLink(printer.id, picked);
              })
            }
          >
            Connect
          </Button>
        ) : (
          <Button look="secondary" onClick={again}>
            Try now
          </Button>
        )}
      </Row>,
    );
  }
  if (first) {
    rows.push(
      <Row
        key="failed"
        loud
        text={
          failed.length > 1
            ? `${slipCount(failed.length)} did not print.`
            : `${jobTitle(first)} did not print. ${problemOf(first.error)}`
        }
      >
        {failed.length === 1 && !first.mayHavePrinted && !first.emptied && (
          <Button look="secondary" busy={busy} onClick={() => void decide(first.id, 'retry')}>
            Print again
          </Button>
        )}
        <a href={PRINTERS} className="flex min-h-touch items-center px-3 text-label-lg underline">
          See {failed.length > 1 ? 'them' : 'it'}
        </a>
      </Row>,
    );
  }
  if (ask) {
    rows.push(
      <Row key={ask.id} text={`Print ${jobTitle(ask).replace(/^\w/, (l) => l.toLowerCase())}?`}>
        <Button look="secondary" busy={busy} onClick={() => void decide(ask.id, 'print')}>
          Print
        </Button>
        <Button look="secondary" disabled={busy} onClick={() => void decide(ask.id, 'skip')}>
          No
        </Button>
      </Row>,
    );
  }
  if (rows.length === 0) return null;
  return (
    <section aria-label="Printing" className="sticky top-0 z-20 print:hidden lg:pl-60">
      {rows}
    </section>
  );
}

function Row({
  text,
  loud = false,
  children,
}: {
  text: string;
  loud?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-2 ${
        loud
          ? 'border-secondary bg-secondary-container text-on-secondary-container'
          : 'border-outline-variant bg-surface-bright'
      }`}
    >
      <PrinterIcon aria-hidden className="size-5 shrink-0" />
      <p role={loud ? 'alert' : 'status'} className="min-w-0 grow basis-52 wrap-anywhere">
        {text}
      </p>
      <div className="flex gap-2">{children}</div>
    </div>
  );
}
