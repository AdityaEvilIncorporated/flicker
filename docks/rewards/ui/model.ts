import type { ShownOffer, ShownPick, Choices } from '../api/offers';
import type { CreditEntry } from '../api/credit';
import type { MemberView, ShownRules } from '../api/store';
import type { EndReason } from '../db/schema';

export type { Choices, CreditEntry, ShownOffer, ShownPick, MemberView, ShownRules };

export const PATH = '/api/docks/rewards';
export const GUESTS = '#/d/rewards/guests';
export const OFFERS = '#/d/rewards/offers';
export const RULES = '#/d/rewards/rules';
export const guestHref = (memberId: string) => `${GUESTS}/${memberId}`;

export interface Visit {
  readonly id: string;
  readonly billId: string | null;
  readonly spentPaise: number | null;
  readonly at: string;
  readonly ended: EndReason | null;
  readonly earned: number;
  readonly used: number;
}
export interface OnBill {
  readonly visitId: string | null;
  readonly guest: MemberView | null;
  readonly earned: number;
  readonly hasOffer: boolean;
  /** Null where nobody knows what is open on the bill. */
  readonly credit: { readonly paidPaise: number; readonly duePaise: number } | null;
}
export interface Ready {
  readonly toUse: boolean;
  readonly toNote: boolean;
  readonly toSell: boolean;
  readonly hasCredit: boolean;
}

/** The guest's code in a scanned address, or undefined when it is another kind of code. */
export const readWallet = (text: string): string | undefined =>
  /\/d\/rewards\/wallet\/[^/\s]+\/([0-9a-z]{16})$/i.exec(text.trim())?.[1]?.toLowerCase();

export const nameOf = (guest: Pick<MemberView, 'name' | 'deleted'>): string =>
  guest.deleted ? 'Deleted guest' : (guest.name ?? 'Guest without a name');

const TIME = new Intl.DateTimeFormat('en-IN', {
  ...{ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' },
  timeZone: 'Asia/Kolkata',
});
export const timeText = (at: string): string => TIME.format(new Date(at));

const DAY = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** `2027-01-15` as `15 January`. */
export const dayText = (day: string): string => DAY.format(new Date(`${day}T00:00:00Z`));
