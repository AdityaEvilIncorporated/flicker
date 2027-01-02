import { formatPaise, parseRupees } from '@flicker/money';
import { FEATURES } from '@flicker/schemas';

/** ₹500, or ₹499.50 when there are paise. */
export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
/** For a price box: 500 or 499.50. */
export const plainRupees = (paise: number) =>
  paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
/** What someone typed as whole paise, or null if it is no price. */
export function readPrice(typed: string): number | null {
  const paise = parseRupees(typed);
  return paise === null || paise < 0 || paise > 100_000_000 ? null : paise;
}

/** For a payment, which can be far more than a month's price. */
export function readAmount(typed: string): number | null {
  const paise = parseRupees(typed);
  return paise === null || paise < 0 || paise > 10_000_000_000 ? null : paise;
}

/** Today in India, as a date box wants it: 2027-01-31. */
export const today = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const partsOf = (date: string) => date.split('-').map(Number) as [number, number, number];

export function dayAfter(date: string): string {
  const [y, m, d] = partsOf(date);
  return isoDay(Date.UTC(y, m - 1, d + 1));
}

export function daysAfter(date: string, days: number): string {
  const [y, m, d] = partsOf(date);
  return isoDay(Date.UTC(y, m - 1, d + days));
}

/** The last day of the month that a date is in. */
export function endOfMonth(date: string): string {
  const [y, m] = partsOf(date);
  return isoDay(Date.UTC(y, m, 0));
}

/** The last day of the month of service that starts on `date`: from 1 May, 31 May. */
export function monthEnd(date: string): string {
  const [y, m, d] = partsOf(date);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  // A month without that date ends with it: from 31 January, the end of February.
  return isoDay(Date.UTC(y, m, d > last ? last : d - 1));
}

export const featureName = (dockId: string) =>
  FEATURES.find((f) => f.dockId === dockId)?.name ?? dockId;

const zone = { timeZone: 'Asia/Kolkata' } as const;
const dayFormat = new Intl.DateTimeFormat('en-IN', { ...zone, dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat('en-IN', {
  ...zone,
  dateStyle: 'medium',
  timeStyle: 'short',
});
/** What a payment was for: "setup and 5 Jan 2027 to 4 Feb 2027". */
export const paidFor = (setupPaise: number, from?: string | null, to?: string | null): string =>
  [setupPaise > 0 && 'setup', from && to && `${day(from)} to ${day(to)}`]
    .filter(Boolean)
    .join(' and ');
const clockFormat = new Intl.DateTimeFormat('en-IN', { ...zone, timeStyle: 'short' });
export const day = (at: string) => dayFormat.format(new Date(at));
export const dayAndTime = (at: string) => timeFormat.format(new Date(at));
export const clock = (at: string) => clockFormat.format(new Date(at));

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const ACTIONS: Record<string, string> = {
  'request.approved': 'Approved the restaurant',
  'request.asked': 'Asked the owner a question',
  'request.declined': 'Declined the request',
  'plan.changed': 'Changed features or prices',
  'restaurant.suspended': 'Suspended the restaurant',
  'restaurant.restored': 'Opened the restaurant again',
  'restaurant.suspend_advised': 'Recommended to suspend it',
  'restaurant.advice_closed': 'Decided not to suspend it',
  'restaurant.viewed': 'Viewed private data',
  'restaurant.setup_started': 'Started the setup',
  'payment.recorded': 'Recorded a payment',
  'payment.corrected': 'Corrected a payment',
  'payment.refund_asked': 'Sent money back',
  'pay.settings_changed': 'Changed the ways to pay',
  'ordering.stopped': 'Turned off ordering in the app',
  'ordering.started': 'Turned on ordering in the app again',
  'messages.limit_changed': 'Changed the monthly limit for WhatsApp messages',
  'message.done': 'Answered a message',
  'message.deleted': 'Deleted a message',
  'site.published': 'Published a site page',
  // As the restaurant's own activity log names them.
  'agreement.accepted': 'Agreed to the features and price',
  'legal.change_asked': 'Asked to change the legal details',
  'legal.changed': 'Changed the legal details',
  'restaurant.more_days': 'Gave more days to pay',
  'plan.removal_planned': 'Set the last day of a feature',
  'plan.removal_cancelled': 'Kept a feature after all',
  'platform.read_only': 'Paid features read-only until paid',
  'platform.more_days': 'Gave more days to pay',
  'platform.removal_planned': 'Set the last day of a feature',
  'platform.removal_cancelled': 'Kept a feature after all',
  'platform.approved': 'Approved the restaurant',
  'platform.plan_changed': 'Changed features or prices',
  'platform.ordering_stopped': 'Turned off ordering in the app',
  'platform.ordering_started': 'Turned on ordering in the app again',
  'platform.messages_changed': 'Changed the monthly limit for WhatsApp messages',
  'platform.data_viewed': 'Viewed private data',
};
/** A code such as `staff.changed` in words, also for the ones docks add later. */
export function actionWords(action: string): string {
  const known = ACTIONS[action];
  if (known !== undefined) return known;
  const words = action.replace(/[._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Why ordering in the app is off, and who turned it off, for those who may know. */
export const stopWords = (stop: { by: string | null; reason: string | null }): string =>
  [stop.reason, stop.by && `By ${stop.by}`].filter(Boolean).join('. ');
