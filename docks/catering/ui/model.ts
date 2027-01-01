import type { EventView, ListedEvent, PaymentView, Sheet, VersionView } from '../api/store';
import type { UndoReason, Way } from '../db/schema';
import type { EventState } from '../rules';

export type {
  EventState,
  EventView,
  ListedEvent,
  PaymentView,
  Sheet,
  UndoReason,
  VersionView,
  Way,
};

export const PATH = '/api/docks/catering';
export const EVENTS = '#/d/catering/events';
export const SHEETS = '#/d/catering/sheets';
export const eventHref = (id: string) => `${EVENTS}/${id}`;
export const editHref = (id: string) => `${EVENTS}/${id}/edit`;
export const monthHref = (month: string) => `${EVENTS}/month/${month}`;
export const sheetHref = (id: string) => `${SHEETS}/${id}`;
export const monthPath = (month: string) => `${PATH}/events?month=${month}`;

export interface Month {
  readonly today: string;
  readonly events: readonly ListedEvent[];
  readonly asked: readonly ListedEvent[];
}
export interface Sheets {
  readonly today: string;
  readonly sheets: readonly Sheet[];
}

const STATES: Readonly<Record<EventState, string>> = {
  draft: 'Not sent',
  waiting: 'Waiting for yes',
  asked: 'Wants a change',
  expired: 'Offer ended',
  agreed: 'Booked',
  over: 'Over',
  cancelled: 'Cancelled',
};
export const stateText = ({ state, booked }: { state: EventState; booked: boolean }): string =>
  booked && state !== 'agreed' && state !== 'over' ? `Booked. ${STATES[state]}` : STATES[state];

export const titleOf = ({ title }: { title: string | null }) => title ?? 'Deleted customer';

export const WAY_LIST = [
  { value: 'cash', label: 'Cash' },
  { value: 'upi', label: 'UPI' },
  { value: 'card', label: 'Card' },
  { value: 'bank', label: 'Bank transfer' },
] as const;
export const wayText = (way: Way) => WAY_LIST.find((one) => one.value === way)?.label ?? '';

export const UNDO_LIST: readonly { readonly value: UndoReason; readonly label: string }[] = [
  { value: 'wrong_amount', label: 'Wrong amount' },
  { value: 'wrong_event', label: 'Wrong event' },
  { value: 'not_received', label: 'Never came' },
  { value: 'entered_twice', label: 'Entered twice' },
];
export const undoText = (reason: UndoReason) =>
  UNDO_LIST.find((one) => one.value === reason)?.label ?? '';

export function taxText(taxClass: string): string {
  const [, rate, inside] = /^gst_(\d+)(_incl)?$/.exec(taxClass) ?? [];
  if (rate === undefined) return 'No GST';
  return inside === undefined ? `GST ${rate}% on top` : `GST ${rate}% inside the prices`;
}
