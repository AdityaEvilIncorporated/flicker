/** What the Kitchen routes answer, as far as the screens use it. */

export const KITCHEN_PATH = '/api/docks/kitchen';
/** For a kitchen screen that is locked. Its tickets lack what only a signed-in person needs. */
export const LOCKED_PATH = '/api/locked/docks/kitchen';

export type ItemState = 'new' | 'preparing' | 'ready' | 'served' | 'cancelled';

export interface Item {
  itemId: string;
  lineId: string;
  /** 0, or the place of the part in its combo from 1. */
  part: number;
  number: number;
  name: string;
  variantName: string | null;
  comboName: string | null;
  choices: readonly { name: string }[];
  note: string | null;
  unit: 'piece' | 'gram';
  quantity: number;
  course: number | null;
  held: boolean;
  state: ItemState;
  cancelledFrom: ItemState | null;
  menuItemId: string | null;
  startAt: string | null;
  dueAt: string | null;
  problem: { at: string | null; note: string | null } | null;
  /** The server does not have it yet, so its `itemId` means nothing there. */
  local?: true;
}

export interface Ticket {
  ticketId: string;
  batchId: string;
  number: number;
  mark: 'new' | 'added' | 'cancelled' | 'held' | 'released';
  orderId: string;
  label: string;
  typedHere: boolean;
  /** To try things out: it has no number. */
  practice: boolean;
  stationId: string;
  stationName: string;
  note: string | null;
  reason: string | null;
  sentAt: string;
  toTell: boolean;
  /** Why it is said aloud although the station has slips. */
  slipProblem?: 'names' | 'no_slip' | null;
  doneAt: string | null;
  items: readonly Item[];
  /** All of it came from this device. */
  local?: true;
  /** Something about it is on this device only. */
  unsent?: true;
  /** What to know about it, in plain words. */
  notes?: readonly string[];
}

export interface Station {
  id: string;
  name: string;
  /** Not said to a locked screen. */
  targetMinutes?: number;
  screen: boolean;
  slip: boolean;
  spoken: boolean;
  main: boolean;
  openTickets?: number;
}

export type SlipsReach = 'printed' | 'no_printer' | 'off';

export interface TicketPage {
  now: string;
  tickets: Ticket[];
  total: number;
  next: string | null;
  stations?: Station[];
  /** Whether anything prints the slips of a station that has only those. */
  slips?: SlipsReach;
  today?: { done: number; averageSeconds: number | null };
}

export const amount = ({ unit, quantity }: Pick<Item, 'unit' | 'quantity'>) =>
  unit === 'piece' ? `${quantity} ×` : `${quantity} g`;

export const itemName = (i: Pick<Item, 'name' | 'variantName'>) =>
  i.variantName ? `${i.name} (${i.variantName})` : i.name;

export const minutes = (since: string, now: number) =>
  Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));

export const cooking = (i: Item) => i.state === 'new' || i.state === 'preparing';
export const open = (i: Item) => cooking(i) || i.state === 'ready';

export const isLate = (i: Item, now: number) =>
  cooking(i) && !i.held && i.dueAt !== null && Date.parse(i.dueAt) < now;

export const outputs = (s: Station) =>
  [s.screen && 'Screen', s.slip && 'Printed slip', s.spoken && 'Told by waiter']
    .filter(Boolean)
    .join(', ');

/** Only slips on, so without a printer such a station hears nothing. */
export const onlySlips = (s: Station) => s.slip && !s.screen && !s.spoken;

export const ticketName = (t: Ticket) =>
  t.practice
    ? 'Practice ticket'
    : `${t.label}, ${t.number > 0 ? `ticket ${t.number}` : 'no number yet'}`;

export const numberOf = (t: Ticket) =>
  t.practice ? 'Not a real order' : t.number > 0 ? `#${t.number}` : 'No number yet';
