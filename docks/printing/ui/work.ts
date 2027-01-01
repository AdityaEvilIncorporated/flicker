import { callServer, isNoAnswer, type DockDevice } from '@flicker/dock-sdk/ui';
import type { OfflinePrinted } from '../offline-bodies';
import { losesText, readLogo, type Logo, type Slip } from '../slips';
import { refusalOf } from './common';
import { checkPrinter, sendSlip } from './connect';
import type { Link } from './links';
import { fromBase64 } from './logo';
import { jobTitle, PRINTING_PATH, type Job, type Printer } from './model';
import type { Outcome, Trouble } from './outcome';
import { openPrintWindow } from './paper';

/**
 * Takes slips from the server and puts them on paper, one at a time, for as long as somebody is signed
 * in here. Only one window of a browser is at it, because only one can hold the printer.
 */

export interface Ready {
  readonly printer: Printer;
  readonly link: Link;
}
/** What the person at this device is told, and can answer. */
export interface Desk {
  /** Still the same person's screen. */
  readonly isOpen: () => boolean;
  readonly trouble: (printerId: string, what: Trouble | 'choose' | undefined) => void;
  /** After the print window: did it come out? Resolves to yes by itself after a few seconds. */
  readonly cameOut: (title: string) => Promise<boolean>;
  /** The printer could not write every name on it. */
  readonly lost: (title: string) => void;
}
interface Taken {
  readonly job: Job;
  readonly slip: Slip;
  readonly logoId: string | null;
}

const LOCK = 'flicker-printing';
const ANSWER_MS = 8_000;

/** The same question again when its answer was lost, so that the slip is not lost with it. */
const asked = new Map<string, string>();

async function take(printerId: string): Promise<Taken | null> {
  const takeId = asked.get(printerId) ?? crypto.randomUUID();
  asked.set(printerId, takeId);
  try {
    const { taken } = await callServer<{ taken: Taken | null }>(`${PRINTING_PATH}/jobs/take`, {
      method: 'POST',
      body: { takeId, printerId },
      background: true,
      timeoutMs: ANSWER_MS,
    });
    if (taken === null) asked.delete(printerId);
    return taken;
  } catch (error) {
    if (!isNoAnswer(error)) asked.delete(printerId);
    if (refusalOf(error) !== undefined) return null;
    throw error;
  }
}

let kept: { id: string; logo: Logo | undefined } | undefined;
async function logoOf(id: string | null): Promise<Logo | undefined> {
  if (id === null) return undefined;
  if (kept?.id === id) return kept.logo;
  try {
    const { pbm } = await callServer<{ pbm: string | null }>(`${PRINTING_PATH}/logo`, {
      background: true,
      timeoutMs: ANSWER_MS,
    });
    kept = { id, logo: pbm === null ? undefined : readLogo(fromBase64(pbm)) };
    return kept.logo;
  } catch {
    // A bill without its picture is still a bill.
    return undefined;
  }
}

/** Says what came of it. Without an answer, that it printed is kept on the device and sent later. */
async function report(
  device: DockDevice | undefined,
  { job }: Taken,
  printerId: string,
  takeId: string,
  outcome: Outcome,
): Promise<void> {
  const result =
    outcome === 'printed' ? { result: 'printed' } : { result: 'failed', error: outcome };
  try {
    await callServer(`${PRINTING_PATH}/jobs/${job.id}/result`, {
      method: 'POST',
      body: { takeId, ...result },
      background: true,
      timeoutMs: ANSWER_MS,
    });
  } catch (error) {
    if (!isNoAnswer(error) || outcome !== 'printed' || job.kind === 'test' || !device) return;
    const { thingId, partId, practice } = job;
    // The server knows from `takeId` whether it is a copy.
    const body: OfflinePrinted = { thingId, partId, practice, copy: false, printerId, takeId };
    await device
      .save(`printing.${job.kind}.printed`, body, crypto.randomUUID())
      .catch(() => undefined);
  }
}

async function put(link: Link, { job, slip, logoId }: Taken, desk: Desk): Promise<Outcome> {
  const logo = slip.content.kind === 'bill' ? await logoOf(logoId) : undefined;
  if (link.reach !== 'system') return sendSlip(link, slip, logo);
  const { clear } = await openPrintWindow(slip, logo);
  try {
    // The page of a test asks this itself.
    if (job.kind === 'test') return 'printed';
    return (await desk.cameOut(jobTitle(job))) ? 'printed' : 'closed_by_person';
  } finally {
    clear();
  }
}

async function empty({ printer, link }: Ready, device: DockDevice | undefined, desk: Desk) {
  // A print window that nobody sees would stop the page behind it.
  if (link.reach === 'system' && document.visibilityState !== 'visible') return;
  const trouble = await checkPrinter(link);
  if (!desk.isOpen()) return;
  desk.trouble(printer.id, trouble);
  // Nothing is taken for a printer that cannot print: the slips wait, or another device has them.
  if (trouble !== undefined) return;
  while (desk.isOpen()) {
    const taken = await take(printer.id);
    if (taken === null) return;
    const takeId = asked.get(printer.id) ?? '';
    const outcome = await put(link, taken, desk).catch((): Outcome => 'no_answer');
    asked.delete(printer.id);
    await report(device, taken, printer.id, takeId, outcome);
    if (outcome === 'printed' && taken.job.kind !== 'test' && losesText(taken.slip)) {
      desk.lost(jobTitle(taken.job));
    }
    if (outcome !== 'printed' && outcome !== 'closed_by_person') return;
  }
}

let turn: Promise<void> = Promise.resolve();

/** Prints what waits for these printers. Runs after whatever is being printed now. */
export function printWaiting(
  ready: readonly Ready[],
  device: DockDevice | undefined,
  desk: Desk,
): Promise<void> {
  const work = async () => {
    // Without an answer from the server the rest waits as well.
    for (const each of ready) if (desk.isOpen()) await empty(each, device, desk);
  };
  const alone = async () => {
    // Missing on an address without https.
    const locks = (navigator as { locks?: LockManager }).locks;
    await (locks ? locks.request(LOCK, work) : work());
  };
  turn = turn.then(alone).catch(() => undefined);
  return turn;
}
