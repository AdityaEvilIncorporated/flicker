import type { Settings } from '../api/store';

export const PRINTING_PATH = '/api/docks/printing';
export const PRINTERS = '#/d/printing/printers';

export type Reach = 'system' | 'usb' | 'bluetooth';
export type Purpose = 'bills' | 'kitchen' | 'both';
export type { Settings };

export interface Printer {
  readonly id: string;
  readonly outletId: string;
  readonly name: string;
  readonly paperMm: 58 | 80;
  readonly reach: Reach | 'helper';
  readonly purpose: Purpose;
}

/** One slip, as the server lists it. */
export interface Job {
  readonly id: string;
  readonly kind: 'bill' | 'kitchen' | 'test';
  readonly thingId: string;
  readonly partId: string | null;
  readonly copy: boolean;
  readonly practice: boolean;
  readonly label: string | null;
  readonly state: 'asking' | 'waiting' | 'taken' | 'printed' | 'failed' | 'skipped';
  readonly error: string | null;
  readonly mayHavePrinted: boolean;
  readonly emptied: boolean;
  readonly forPrinterId: string | null;
  readonly createdAt: string;
}
export interface JobPage {
  readonly jobs: readonly Job[];
  readonly total: number;
  readonly next: string | null;
}

export const PURPOSES: Readonly<Record<Purpose, string>> = {
  both: 'Bills and kitchen slips',
  bills: 'Bills',
  kitchen: 'Kitchen slips',
};

/** Why nothing came out, and what to do about it. */
const PROBLEMS: Readonly<Record<string, string>> = {
  not_reached: 'The printer was not found. Check its power and cable.',
  no_paper: 'Out of paper. Put in a new roll.',
  cover_open: 'The cover is open. Close it.',
  refused:
    'This device may not use the printer directly. On Windows, change it to “This device’s print window”.',
  no_answer: 'The printer stopped answering.',
  closed_by_person: 'Nothing came out.',
  device_gone: 'The device that was printing it went away.',
  too_old: 'It waited for more than 12 hours.',
};
export const problemOf = (error: string | null): string =>
  PROBLEMS[error ?? ''] ?? 'Something went wrong at the printer.';

export function jobTitle({ kind, label, copy }: Pick<Job, 'kind' | 'label' | 'copy'>): string {
  const what = { bill: 'Bill', kitchen: 'Kitchen slip', test: 'Test print' }[kind];
  const name =
    kind === 'test' || label === null ? '' : kind === 'bill' ? ` ${label}` : `, ${label}`;
  return `${what}${name}${copy ? ' (copy)' : ''}`;
}

export const slipCount = (n: number) => `${n} ${n === 1 ? 'slip' : 'slips'}`;

/** Whether this slip can come out of this printer. The server decides in the end. */
export const fits = (
  job: Pick<Job, 'kind' | 'forPrinterId'>,
  printer: Pick<Printer, 'id' | 'purpose'>,
): boolean => {
  if (job.forPrinterId !== null) return job.forPrinterId === printer.id;
  return (
    printer.purpose === 'both' || printer.purpose === (job.kind === 'bill' ? 'bills' : 'kitchen')
  );
};

export function timeText(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const zone = { timeZone: 'Asia/Kolkata' } as const;
  const time = at.toLocaleTimeString('en-IN', { ...zone, hour: 'numeric', minute: '2-digit' });
  const day = (d: Date) =>
    d.toLocaleDateString('en-IN', { ...zone, day: 'numeric', month: 'short' });
  return day(at) === day(now) ? time : `${day(at)}, ${time}`;
}
