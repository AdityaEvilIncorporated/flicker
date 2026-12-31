import type { Status } from '@flicker/ui';

/** What `GET /api/docks/tables` answers. */
export const FLOOR_PATH = '/api/docks/tables';
export const FLOOR_HREF = '#/d/tables/floor';
export const PLAN_HREF = '#/d/tables/plan';

export type TileState = 'free' | 'seated' | 'new_order' | 'ready' | 'bill_due' | 'paid' | 'overdue';
export type Shape = 'square' | 'round' | 'long';
export type Bill = 'none' | 'due' | 'paid';

export interface Call {
  callId: string;
  reason: string;
  openedAt: string;
  takenByStaffId: string | null;
}
export interface Issue {
  issueId: string;
  kind: string;
  note: string | null;
  reportedAt: string;
}
export interface Section {
  id: string;
  name: string;
  version: number;
}
export interface Table {
  id: string;
  name: string;
  sectionId: string | null;
  sectionName: string | null;
  seats: number;
  shape: Shape;
  plan: { x: number; y: number } | null;
  version: number;
  state: TileState;
  needsMe: boolean;
  sittingId: string | null;
  /** Not a real table. Shown apart, and never offered to guests. */
  practice?: boolean;
  /** Only on a table without a party. */
  waitingOrders?: number;
  calls?: Call[];
  /** Something about it is on this device only. */
  unsent?: boolean;
}
export interface Sitting {
  sittingId: string;
  tables: { tableId: string; name: string }[];
  mergedSittingIds: string[];
  startedAt: string;
  handlerStaffId: string | null;
  handlerName: string | null;
  guests: number | null;
  bill: Bill;
  issues: Issue[];
  state: TileState;
  needsMe: boolean;
  owedPaise: number | null;
  waitingOrders: number;
  readyOrders: number;
  notServed: number;
  calls: Call[];
  practice?: boolean;
  /** Something about them is on this device only. */
  unsent?: boolean;
  /** What staff should know or look at, in plain words. */
  notes?: string[];
}
export interface Floor {
  sections: Section[];
  tables: Table[];
  sittings: Sitting[];
  /** Docks this person may not ask, so what they know is missing. */
  unknown: ('orders' | 'qr')[];
}

/** The floor without the practice tables: what is planned, reserved and offered to guests. */
export const realFloor = (floor: Floor): Floor =>
  floor.tables.some((t) => t.practice)
    ? {
        ...floor,
        tables: floor.tables.filter((t) => !t.practice),
        sittings: floor.sittings.filter((s) => !s.practice),
      }
    : floor;

/** Practice tables stay among themselves, and so do real ones. */
export const sameKind = (floor: Floor, party: Sitting): Floor =>
  party.practice
    ? {
        ...floor,
        tables: floor.tables.filter((t) => t.practice),
        sittings: floor.sittings.filter((s) => s.practice),
      }
    : realFloor(floor);

export const CHIP: Record<TileState, Status> = {
  free: 'free',
  seated: 'seated',
  new_order: 'newOrder',
  ready: 'ready',
  bill_due: 'billDue',
  paid: 'paid',
  overdue: 'overdue',
};

/** The tile's own colour, so a waiter reads the floor from across the room. */
export const TILE: Record<TileState, string> = {
  free: 'bg-free text-on-free border-outline',
  seated: 'bg-seated text-on-seated border-seated',
  new_order: 'bg-new-order text-on-new-order border-new-order',
  ready: 'bg-ready text-on-ready border-ready',
  bill_due: 'bg-bill-due text-on-bill-due border-bill-due',
  paid: 'bg-paid text-on-paid border-outline-variant',
  overdue: 'bg-overdue text-on-overdue border-overdue',
};

const CALLS: Record<string, string> = {
  bill: 'Asked for the bill',
  water: 'Asked for water',
  waiter: 'Waiter called',
};
export const callText = (reason: string) => CALLS[reason] ?? 'Waiter called';

export const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;

export function since(iso: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export const TO_ACCEPT = 'Order to accept';

/** The one thing a waiter should know about a party. */
export function partyLine(party: Sitting): string {
  const call = party.calls.find((c) => c.takenByStaffId === null);
  if (call) return callText(call.reason);
  if (party.issues.length > 0) return 'Problem reported';
  if (party.readyOrders > 0) return `${party.readyOrders} to pick up`;
  if (party.waitingOrders > 0) return TO_ACCEPT;
  return party.guests === null ? 'Party seated' : guestsText(party.guests);
}

export const guestsText = (guests: number) => `${guests} ${guests === 1 ? 'guest' : 'guests'}`;

/** The same for a table with no party, where a diner may have scanned the code. */
export function freeLine(table: Table): string {
  const call = table.calls?.find((c) => c.takenByStaffId === null);
  if (call) return callText(call.reason);
  if ((table.waitingOrders ?? 0) > 0) return TO_ACCEPT;
  return `${table.seats} ${table.seats === 1 ? 'seat' : 'seats'}`;
}

export const tableNames = (party: Sitting) => party.tables.map((t) => t.name).join(' + ');

/** What a saved change says about tables: the names are for whoever reads it. */
export const refsOf = (party: Sitting) =>
  party.tables.map(({ tableId, name }) => ({ tableId, name }));

/** Everyone who is this party, as this device shows it: theirs, and those that joined them. */
export const sittingsOf = (party: Sitting) => [party.sittingId, ...party.mergedSittingIds];

/** When something was loaded: the time, and the day if that is long ago. */
export function atText(at: number): string {
  const said = (options: Intl.DateTimeFormatOptions) =>
    new Date(at).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', ...options });
  const time = `at ${said({ hour: '2-digit', minute: '2-digit' })}`;
  if (Date.now() - at < 12 * 3_600_000) return time;
  return `on ${said({ day: 'numeric', month: 'short' })} ${time}`;
}

/** Tables by section, in the order the floor plan has them. */
export function bySection(floor: Floor, tables: readonly Table[] = floor.tables) {
  const groups = [...floor.sections, { id: null, name: 'Other tables' }].map((section) => ({
    id: section.id,
    name: section.name,
    tables: tables.filter((t) => t.sectionId === section.id),
  }));
  return groups.filter((g) => g.tables.length > 0);
}

/** `T1`, `T2` … going on from the highest number already used with this prefix. */
export function newNames(prefix: string, count: number, used: readonly string[]): string[] {
  const taken = new Set(used.map((n) => n.toLowerCase()));
  const names: string[] = [];
  for (let n = 1; names.length < count; n += 1) {
    const name = `${prefix}${n}`;
    if (!taken.has(name.toLowerCase())) names.push(name);
  }
  return names;
}

/** Everything a saved layout would change, to notice that someone else changed it. */
export const layoutKey = (floor: Floor) =>
  JSON.stringify([floor.sections.map((s) => s.id), floor.tables.map((t) => [t.id, t.sectionId])]);

export function move<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined) return next;
  next.splice(to, 0, item);
  return next;
}
