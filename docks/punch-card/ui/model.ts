import type { CardView } from '../api/store';
import type { shownRules } from '../api/store';

export type { CardView, Reward } from '../api/store';
export type Rules = ReturnType<typeof shownRules>;

export const PATH = '/api/docks/punch-card';
export const CARDS = '#/d/punch-card/cards';
export const cardHref = (cardId: string) => `${CARDS}/${cardId}`;
/** The page after a stamp shows it land. */
export const stampedHref = (cardId: string) => `${CARDS}/${cardId}/stamped`;

/** The card's code in a scanned address, or undefined when it is another kind of code. */
export const readCard = (text: string): string | undefined =>
  /\/d\/punch-card\/card\/[^/\s]+\/([0-9a-z]{16})$/i.exec(text.trim())?.[1]?.toLowerCase();

export const nameOf = (card: Pick<CardView, 'name' | 'deleted'>): string =>
  card.deleted ? 'Deleted guest' : (card.name ?? 'Guest without a name');

export const stampsText = (n: number): string => (n === 1 ? '1 stamp' : `${n} stamps`);

export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** `05-14` as `14 May`. */
export function birthdayText(birthday: string): string {
  const [month, day] = birthday.split('-').map(Number);
  return `${day} ${MONTHS[(month ?? 1) - 1]}`;
}

const TIME = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});
export const timeText = (at: string): string => TIME.format(new Date(at));
