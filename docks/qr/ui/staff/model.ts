import { ServerError } from '@flicker/dock-sdk/ui';
import { formatPaise } from '@flicker/money';
import type { MenuCategory } from '@flicker/schemas';
import type { Change, Dispute } from '../changes';

/** What the staff routes of this dock answer, as far as these screens read it. */

export const QR_PATH = '/api/docks/qr';
export const ORDERS_HREF = '#/d/qr/orders';
export const CALLS_HREF = '#/d/qr/calls';
export const PLACES_HREF = '#/d/qr/places';
export const SETTINGS_HREF = '#/d/qr/settings';

export type Amount =
  { readonly unit: 'piece'; count: number } | { readonly unit: 'gram'; grams: number };

export interface Line {
  readonly lineId: string;
  readonly itemId: string;
  readonly variantId: string | null;
  readonly name: string;
  readonly variantName: string | null;
  readonly chosenChoices: readonly { readonly choiceId: string; readonly count: number }[];
  readonly choices: readonly { readonly name: string; readonly count: number }[];
  readonly amount: Amount;
  readonly linePaise: number;
  readonly taxClass: string;
  readonly note: string | null;
  readonly cancelled: { readonly reason: string } | null;
}

export type Stage =
  'draft' | 'waiting' | 'accepted' | 'preparing' | 'ready' | 'served' | 'collected' | 'cancelled';

export interface Order {
  readonly orderId: string;
  readonly placeName: string;
  /** Sent to try things out. Never made, charged or counted. */
  readonly practice?: boolean;
  readonly placeKind: 'table' | 'room' | 'outdoor';
  readonly sittingId: string | null;
  readonly status: 'waiting' | 'accepted' | 'rejected' | 'withdrawn';
  readonly storage: 'waiting' | 'orders_dock' | 'kept' | 'closed';
  readonly stage: Stage;
  readonly markedPaid: boolean;
  readonly note: string | null;
  readonly totalPaise: number;
  readonly rejectReason: string | null;
  readonly sentAt: string;
  readonly revision: number;
  readonly lines: readonly Line[];
  /** What was asked of the guests about this order, and what they answered. */
  readonly changes: readonly Change[];
  readonly disputes: readonly Dispute[];
}

export interface OrderPage {
  readonly mayDecide: boolean;
  readonly orders: readonly Order[];
  readonly total: number;
}

export const CALL_REASONS = {
  water: 'Water',
  order_help: 'Help with ordering',
  bill: 'The bill',
  clean: 'Clean the table',
  other: 'Something else',
} as const;

export interface Call {
  readonly callId: string;
  readonly placeName: string;
  readonly sittingId: string | null;
  readonly reason: keyof typeof CALL_REASONS;
  readonly note: string | null;
  readonly openedAt: string;
  readonly takenByStaffId: string | null;
  readonly alert: string;
  readonly ringsForMe: boolean;
}

export interface Overdue {
  readonly orderId: string;
  readonly placeName: string;
  readonly sentAt: string;
  readonly ringsForMe: boolean;
}

export interface OpenDispute {
  readonly disputeId: string;
  readonly orderId: string;
  readonly placeName: string;
  readonly lineName: string;
  readonly openedAt: string;
}

export interface Calls {
  readonly calls: readonly Call[];
  readonly overdueOrders: readonly Overdue[];
  readonly disputes: readonly OpenDispute[];
}

/** What a device needs to read a diner's code, and the menu to add a dish from. */
export interface ScanData {
  readonly places: readonly { readonly code: string; readonly name: string }[];
  readonly categories: readonly MenuCategory[];
}
export const SCAN_PATH = '/api/docks/qr/scan';
/** How old the copy may get while there is internet, before it is asked for again. */
export const SCAN_FRESH_MS = 2 * 3_600_000;
export const SCAN_HREF = '#/records/scan';

export interface Service {
  readonly paused: boolean;
  readonly waitMinutes: number | null;
}

export interface Place {
  readonly placeId: string;
  readonly kind: 'table' | 'room' | 'outdoor';
  readonly name: string;
  readonly section: string | null;
  readonly sittingId: string | null;
  /** `local` places belong to this dock. The others are the tables of the Tables dock. */
  readonly source: 'local' | 'tables';
  /** Its code is only to try things out, and is not printed. */
  readonly practice?: boolean;
}

export interface Places {
  readonly tablesSource: 'tables_dock' | 'local';
  readonly places: readonly Place[];
}

export interface Code {
  readonly id: string;
  readonly code: string;
  readonly placeId: string | null;
}

export const rupees = (paise: number): string => formatPaise(paise);

export const liveLines = (order: Order): readonly Line[] =>
  order.lines.filter((line) => line.cancelled === null);

export const amountText = (amount: Amount): string =>
  amount.unit === 'piece' ? `${amount.count} ×` : `${amount.grams} g`;

export const lineTitle = (line: Line): string =>
  line.variantName === null ? line.name : `${line.name} (${line.variantName})`;

export const choiceText = (line: Line): string =>
  line.choices.map((c) => (c.count > 1 ? `${c.count} × ${c.name}` : c.name)).join(', ');

/** "just now", "4 min", "2 h 5 min". */
export function waited(since: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export interface Problem {
  readonly lineId: string;
  readonly problem: 'sold_out' | 'price_changed' | 'not_on_now' | 'not_on_menu' | 'bad_choice';
  readonly wasPaise?: number;
  readonly nowPaise?: number;
  readonly wasTaxClass?: string;
  readonly nowTaxClass?: string;
}

export const problemsOf = (error: unknown): readonly Problem[] =>
  error instanceof ServerError
    ? ((error.body as { problems?: Problem[] } | undefined)?.problems ?? [])
    : [];

export const reasonOf = (error: unknown): string | undefined =>
  error instanceof ServerError
    ? (error.body as { reason?: string } | undefined)?.reason
    : undefined;

export function problemLine(problem: Problem, name: string): string {
  switch (problem.problem) {
    case 'sold_out':
      return `${name} is sold out.`;
    case 'price_changed':
      return problem.wasPaise === problem.nowPaise
        ? `The tax on ${name} has changed.`
        : `${name} was ${rupees(problem.wasPaise ?? 0)} and is now ${rupees(problem.nowPaise ?? 0)}.`;
    case 'not_on_now':
      return `${name} is not served at this hour.`;
    case 'not_on_menu':
      return `${name} is no longer on the menu.`;
    case 'bad_choice':
      return `The choices for ${name} have changed on the menu.`;
  }
}

const REFUSALS: Record<string, string> = {
  already_accepted: 'Someone has already accepted this order.',
  already_rejected: 'This order has already been rejected.',
  already_withdrawn: 'The guests have taken this order back.',
  order_changed: 'This order has changed. Check it and try again.',
  table_closed: 'This table has been freed, so the order cannot be accepted. Reject it.',
  tables_unavailable: 'Tables is switched off, so this table cannot be opened.',
  order_empty: 'Nothing is left on this order. Reject it.',
  change_waiting: 'The guests have not answered your change yet.',
  nothing_changed: 'Nothing is different. Change something first.',
  guests_must_agree: 'The price has changed. Ask the guests first.',
  order_closed: 'This order is finished. Take a new one.',
  order_full: 'This order is full. Take a new one.',
  orders_unavailable: 'Orders did not answer. Try again.',
  busy: 'This table just changed. Try again.',
  already_taken: 'Someone else has got it.',
  call_closed: 'This call is over.',
  pin_needed: 'Sign in with your PIN to take a call.',
  free_first: 'Free this place first.',
  places_full: 'There is no room for more places. Remove one you no longer use.',
  archive_full: 'Too many places were removed to add another. Rename one instead.',
  tables_dock_active: 'Tables is on. Add and free tables there.',
};

/** What to tell the person when a change did not go through. */
export function failureText(error: unknown): string {
  const reason = reasonOf(error);
  if (reason === 'already_decided') {
    const { decision } = (error as ServerError).body as { decision?: string };
    return decision === 'agreed'
      ? 'The guests said OK a moment ago.'
      : decision === 'declined'
        ? 'The guests said no a moment ago.'
        : 'Someone else answered this first.';
  }
  if (reason !== undefined && REFUSALS[reason]) return REFUSALS[reason];
  if (!(error instanceof ServerError)) return 'That could not be saved.';
  if (error.code === 'OFFLINE') {
    return 'No answer from the server. It may or may not have saved: check before trying again.';
  }
  if (error.code === 'FORBIDDEN') return 'You are not allowed to do this.';
  return error.message;
}

/** What waits, in the same words on the home screen and on a locked one. */
export const needWords = {
  orders: (count: number) => (count === 1 ? '1 QR order waiting' : `${count} QR orders waiting`),
  calls: (count: number) => (count === 1 ? '1 table is calling' : `${count} calls from tables`),
};
