/** What the shift screens read from the server, and small words for it. Nothing here runs there. */
import type { DeviceRecord } from '@flicker/dock-sdk/ui';
import { businessDate, formatPaise } from '@flicker/money';
import type { CloseBody, MoveBody, MoveKind, OpenBody } from '../offline-bodies';

export const SHIFTS_PATH = '/api/docks/shifts';
export const SHIFT_HREF = '#/d/shifts/shift';
export const EVENTS_HREF = '#/d/shifts/events';
export const shiftHref = (id: string) => `${SHIFT_HREF}/${id}`;

export const KIND = {
  open: 'shifts.shift.open',
  move: 'shifts.cash.move',
  close: 'shifts.shift.close',
} as const;
/** What a manager's PIN allows here. */
export const ACTION = 'cash.adjust';

export const MOVE: Readonly<Record<MoveKind, string>> = {
  paid: 'Paid out',
  added: 'Cash added',
  safe: 'Put in the safe',
};

type People = Readonly<Record<string, string>>;
export interface Move {
  readonly id: string;
  readonly kind: MoveKind;
  readonly amountPaise: number;
  readonly reason: string;
  readonly staffId: string | null;
  readonly approvedBy: string | null;
  readonly at: string;
  readonly isUndone: boolean;
  /** Only on this device so far. */
  readonly unsent?: boolean;
}
export interface Handover {
  readonly id: string;
  readonly fromStaffId: string;
  readonly expectedPaise: number;
  readonly countedPaise: number;
  readonly reason: string | null;
  readonly staffId: string | null;
  readonly at: string;
  readonly isUndone: boolean;
}
export interface Row {
  readonly id: string;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly openedBy: string;
  readonly openedAt: string;
  readonly closedBy: string | null;
  readonly closedAt: string | null;
  readonly countedPaise: number | null;
  readonly differencePaise: number | null;
  readonly reason: string | null;
}
export interface Shift extends Row {
  readonly openingPaise: number;
  /** Cash sales that staff typed. */
  readonly salesPaise: number | null;
  /** Null while it is open, for those who must not know before they count. */
  readonly sums: {
    readonly cashPaise: number;
    readonly handedPaise: number;
    readonly paidPaise: number;
    readonly addedPaise: number;
    readonly safePaise: number;
    readonly expectedPaise: number | null;
  } | null;
  readonly latePaise: number;
  readonly moves: readonly Move[];
  readonly handovers: readonly Handover[];
  readonly people: People;
  readonly unsent?: boolean;
}
export interface Holder {
  readonly staffId: string;
  readonly heldPaise: number;
}
export interface Now {
  readonly shift: Shift | null;
  readonly last: Row | null;
  readonly others: readonly Row[];
  readonly holders: readonly Holder[];
  readonly knowsSales: boolean;
  readonly limitRupees: number;
  readonly people: People;
}
export interface Checks {
  readonly unpaid: readonly {
    readonly kind: 'bill' | 'table';
    readonly id: string;
    readonly name: string;
    readonly duePaise: number;
  }[];
  readonly unpaidTotal: number;
  readonly holders: readonly Holder[];
  readonly quiet: readonly {
    readonly id: string;
    readonly name: string;
    readonly lastSeenAt: string;
  }[];
  readonly people: People;
}

export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
const inIndia = { timeZone: 'Asia/Kolkata' } as const;
export const clockText = (at: string) =>
  new Date(at).toLocaleTimeString('en-IN', { ...inIndia, hour: 'numeric', minute: '2-digit' });
export const today = () => businessDate(new Date());
/** The time, and the day too unless it was today. */
export function whenText(at: string): string {
  if (businessDate(new Date(at)) === today()) return clockText(at);
  const day = new Date(at).toLocaleDateString('en-IN', {
    ...inIndia,
    day: 'numeric',
    month: 'short',
  });
  return `${day}, ${clockText(at)}`;
}

export function differenceText(paise: number | null): string {
  if (paise === null) return 'Not compared';
  if (paise === 0) return 'Nothing missing';
  return paise < 0 ? `Short by ${rupees(-paise)}` : `Over by ${rupees(paise)}`;
}

/** What somebody typed, in paise. Undefined when it is no amount. */
export function readRupees(text: string): number | undefined {
  const clean = text.replaceAll(',', '').trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(clean)) return undefined;
  return Math.round(Number(clean) * 100);
}

export const NOTES = [500, 200, 100, 50, 20, 10] as const;
/** Adds up a drawer from how many there are of each note, and the coins in rupees. */
export function addNotes(counts: Readonly<Record<string, string>>): number | undefined {
  let sum = 0;
  for (const note of NOTES) {
    const text = (counts[note] ?? '').trim();
    if (text === '') continue;
    if (!/^\d{1,5}$/.test(text)) return undefined;
    sum += Number(text) * note * 100;
  }
  const coins = (counts['coins'] ?? '').trim();
  if (coins === '') return sum;
  const paise = readRupees(coins);
  return paise === undefined ? undefined : sum + paise;
}

type Saved = Pick<DeviceRecord, 'id' | 'kind' | 'body' | 'madeAt' | 'staffId'>;

/** What the drawer at this device looks like with what the device saved and has not sent. */
export function shownHere(
  server: Pick<Now, 'shift' | 'last'> | undefined,
  records: readonly Saved[],
): { readonly shift: Shift | null; readonly closedHere: { at: string; paise: number } | null } {
  let shift = server?.shift ?? null;
  let closedHere: { at: string; paise: number } | null = null;
  for (const { id, kind, body, madeAt, staffId } of records) {
    if (kind === KIND.open && shift?.id !== id && server?.last?.id !== id) {
      closedHere = null;
      shift = {
        ...{ id, deviceId: '', deviceName: '', openedBy: staffId, openedAt: madeAt },
        ...{ closedBy: null, closedAt: null, countedPaise: null, differencePaise: null },
        ...{ reason: null, salesPaise: null, sums: null, latePaise: 0, moves: [], handovers: [] },
        ...{ people: {}, openingPaise: (body as OpenBody).openingPaise, unsent: true },
      };
    } else if (kind === KIND.move && shift !== null) {
      const { shiftId, ...move } = body as MoveBody;
      if (shiftId !== shift.id || shift.moves.some((m) => m.id === id)) continue;
      const saved = { ...move, id, staffId, approvedBy: null, at: madeAt, isUndone: false };
      shift = { ...shift, moves: [...shift.moves, { ...saved, unsent: true }] };
    } else if (kind === KIND.close) {
      const { shiftId, countedPaise } = body as CloseBody;
      if (shiftId !== shift?.id) continue;
      shift = null;
      closedHere = { at: madeAt, paise: countedPaise };
    }
  }
  return { shift, closedHere };
}
