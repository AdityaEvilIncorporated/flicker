import type { WhatsAppView } from '../api/index';
import type { Assistant } from '../api/assistant';
import type { Chat, ChatView, Line } from '../api/chats';
import type { OfferPlan, ShownOffer } from '../api/offers';
import type { Result } from '../api/results';
import type { GuestView, Rules } from '../api/store';
import type { Audience, Kind, MessageKind, MessageState } from '../db/schema';
import type { GiftTerms } from '../gift';

export type {
  Assistant,
  Audience,
  Chat,
  ChatView,
  GuestView,
  Kind,
  Line,
  MessageKind,
  MessageState,
  OfferPlan,
  Result,
  Rules,
  ShownOffer,
  WhatsAppView,
};

export const PATH = '/api/docks/follow-ups';
export const SEND = '#/d/follow-ups/send';
export const GUESTS = '#/d/follow-ups/guests';
export const OFFERS = '#/d/follow-ups/offers';
export const CHATS = '#/d/follow-ups/chats';
export const SETUP = '#/d/follow-ups/setup';

/** In the order in which they are set up. */
export const KIND_NAMES: Readonly<Record<MessageKind, string>> = {
  thank_you: 'Thank you',
  win_back: 'We miss you',
  birthday: 'Birthday',
  offer: 'Offer',
};
export const KIND_LIST = ['thank_you', 'win_back', 'birthday'] as const;

export interface DueMessage {
  readonly guestId: string;
  readonly kind: MessageKind;
  readonly about: string;
  readonly name: string | null;
}
export interface Queue {
  readonly way: 'tap' | 'automatic';
  readonly quiet: boolean;
  readonly fromMinute: number;
  readonly active: boolean;
  readonly due: readonly DueMessage[];
  readonly more: boolean;
  readonly open: readonly (DueMessage & { readonly messageId: string })[];
}
export interface Template {
  readonly kind: Kind;
  readonly active: boolean;
  readonly words: string;
  readonly afterHours: number | null;
  readonly afterDays: number | null;
  readonly gift: GiftTerms | null;
}

export const nameOf = ({ name, deleted = false }: { name: string | null; deleted?: boolean }) =>
  deleted ? 'Deleted guest' : (name ?? 'Guest without a name');

const DAY = new Intl.DateTimeFormat('en-IN', {
  ...{ day: 'numeric', month: 'short', year: 'numeric' },
  timeZone: 'Asia/Kolkata',
});
const MOMENT = new Intl.DateTimeFormat('en-IN', {
  ...{ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' },
  timeZone: 'Asia/Kolkata',
});
export const momentOf = (at: string): string => MOMENT.format(new Date(at));
export const dayOf = (at: string): string => DAY.format(new Date(at));

/** `9 am`, `9:30 pm`. */
export function minuteText(minute: number): string {
  const [hour, rest] = [Math.floor(minute / 60), minute % 60];
  const minutes = rest === 0 ? '' : `:${String(rest).padStart(2, '0')}`;
  return `${hour % 12 === 0 ? 12 : hour % 12}${minutes} ${hour < 12 ? 'am' : 'pm'}`;
}

export const MONTHS = Array.from({ length: 12 }, (_, i) => ({
  value: String(i + 1).padStart(2, '0'),
  label: new Date(2000, i, 1).toLocaleString('en-IN', { month: 'long' }),
}));
export const DAYS = Array.from({ length: 31 }, (_, i) => ({
  value: String(i + 1).padStart(2, '0'),
  label: String(i + 1),
}));
/** `05-14` as `14 May`. */
export const birthdayText = (birthday: string): string =>
  `${Number(birthday.slice(3))} ${MONTHS[Number(birthday.slice(0, 2)) - 1]?.label ?? ''}`;
/** The year 2000 has a 29 February. */
export const isDay = (month: string, day: string) =>
  new Date(Date.UTC(2000, Number(month) - 1, Number(day))).getUTCDate() === Number(day);
