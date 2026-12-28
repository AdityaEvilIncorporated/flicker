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

export const featureName = (dockId: string) =>
  FEATURES.find((f) => f.dockId === dockId)?.name ?? dockId;

const zone = { timeZone: 'Asia/Kolkata' } as const;
const dayFormat = new Intl.DateTimeFormat('en-IN', { ...zone, dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat('en-IN', {
  ...zone,
  dateStyle: 'medium',
  timeStyle: 'short',
});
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
  'site.published': 'Published a site page',
  // As the restaurant's own activity log names them.
  'platform.approved': 'Approved the restaurant',
  'platform.plan_changed': 'Changed features or prices',
  'platform.data_viewed': 'Viewed private data',
};
/** A code such as `staff.changed` in words, also for the ones docks add later. */
export function actionWords(action: string): string {
  const known = ACTIONS[action];
  if (known !== undefined) return known;
  const words = action.replace(/[._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
