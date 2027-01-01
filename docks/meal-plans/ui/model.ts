import { dinerAddress } from '@flicker/dock-sdk/counter/words';
import type { GuestView, Pass } from '../api/store';
import type { BackReason, EndReason, Paid, Time } from '../rules';

export type { GuestView, Pass } from '../api/store';
export interface Plan {
  readonly id: string;
  readonly name: string;
  readonly meals: number;
  readonly times: readonly Time[];
  readonly days: number;
  readonly pricePaise: number;
  readonly active: boolean;
}

export const PATH = '/api/docks/meal-plans';
export const GUESTS = '#/d/meal-plans/guests';
export const PLANS = '#/d/meal-plans/plans';
export const guestHref = (guestId: string) => `${GUESTS}/${guestId}`;

/** What the guest keeps: their page in the diner app. */
export const guestPage = (place: string, guest: string): string =>
  `${dinerAddress(window.location)}/#/d/meal-plans/mine/${place}/${guest}`;

/** The guest's code in a scanned address, or undefined when it is another kind of code. */
export const readCode = (text: string): string | undefined =>
  /\/d\/meal-plans\/mine\/[^/\s]+\/([0-9a-z]{16})$/i.exec(text.trim())?.[1]?.toLowerCase();

export const nameOf = (guest: Pick<GuestView, 'name' | 'deleted'>): string =>
  guest.deleted ? 'Deleted guest' : (guest.name ?? 'Guest without a name');

export const isOpen = (pass: Pick<Pass, 'state'>): boolean =>
  ['running', 'paused', 'waiting'].includes(pass.state);

export const PAID_NAMES: Record<Paid, string> = {
  cash: 'Cash',
  upi: 'UPI',
  card: 'Card',
  bank: 'Bank transfer',
};
export const END_NAMES: Record<EndReason, string> = {
  guest_asked: 'The guest asked',
  moved_away: 'Moved away',
  sold_by_mistake: 'Added by mistake',
  other: 'Another reason',
};
export const BACK_NAMES: Record<BackReason, string> = {
  mistake: 'A mistake',
  wrong_guest: 'Wrong guest',
  not_eaten: 'Not eaten',
};
export const options = <K extends string>(names: Record<K, string>) =>
  (Object.entries(names) as [K, string][]).map(([value, label]) => ({ value, label }));

export const REASONS: Readonly<Record<string, string>> = {
  ended: 'This plan was ended.',
  had_already: 'They had this meal today already.',
  id_used: 'This was already saved.',
  needs_approval: 'A manager has to agree. Ask for their PIN again.',
  no_plan: 'They have no plan.',
  not_found: 'This is not there any more.',
  not_on_offer: 'This plan is not sold any more.',
  over: 'The last day of this plan has passed.',
  paused: 'The plan is paused. Let it go on first.',
  price_changed: 'The price was changed just now. Look at it again.',
  too_much: 'That is more than they paid.',
  used_up: 'All meals of this plan are used.',
  waiting: 'The plan has not begun yet.',
  wrong_day: 'Choose a day from today, at most 60 days ahead.',
  wrong_time: 'Their plan is not for this time of day.',
};

const MOMENT = new Intl.DateTimeFormat('en-IN', {
  ...({ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' } as const),
  timeZone: 'Asia/Kolkata',
});
export const momentText = (at: string): string => MOMENT.format(new Date(at));
/** Today in India. */
export const today = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
