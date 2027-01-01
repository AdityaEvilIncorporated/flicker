import type { Kind } from './db/schema';

/** Shared by the server and the screens. Nothing here may import either. */

/** What holds until the restaurant chooses. */
export const FIRST_RULES = {
  way: 'tap',
  mostMessages: 4,
  fromMinute: 9 * 60,
  toMinute: 21 * 60,
  reviewUrl: null,
  mostAMonth: null,
} as const;

/** What the screen suggests. Nothing is switched on before a manager does it. */
export const FIRST_WORDS: Readonly<Record<Kind, string>> = {
  thank_you: 'Hi {name}, thank you for coming to {restaurant}. We hope you enjoyed it.',
  win_back: 'Hi {name}, we have not seen you at {restaurant} for a while. Come by again soon.',
  birthday: 'Happy birthday, {name}! Best wishes from everyone at {restaurant}.',
};
export const FIRST_HOURS = 3;
export const FIRST_DAYS = 45;

/** After this a thank-you comes too late, counted from when it was due. */
export const THANK_YOU_HOURS = 72;
/** The same for a win-back. Otherwise switching it on would write to everybody who ever came. */
export const WIN_BACK_DAYS = 60;
/** The limit for one guest counts this many days back. */
export const LIMIT_DAYS = 30;
/** An answer, a stop or a visit this long after a message is put down to it. */
export const RESULT_DAYS = 30;

const IN_INDIA = new Intl.DateTimeFormat('en-GB', {
  ...{ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  timeZone: 'Asia/Kolkata',
});
export function minuteInIndia(at: Date): number {
  const [hours = 0, minutes = 0] = IN_INDIA.format(at).split(':').map(Number);
  return hours * 60 + minutes;
}
export const isQuiet = (at: Date, rules: { fromMinute: number; toMinute: number }): boolean => {
  const minute = minuteInIndia(at);
  return minute < rules.fromMinute || minute >= rules.toMinute;
};

const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
/** Whose birthday it is on this day, as `MM-DD`. Those born on 29 February have the 28th in other years. */
export function birthdaysOn(day: string): string[] {
  const today = day.slice(5);
  return today === '02-28' && !isLeap(Number(day.slice(0, 4))) ? [today, '02-29'] : [today];
}

/** Fills in the names. Without a name, the place for it goes, with the comma or space before it. */
export function fillWords(
  words: string,
  { name, restaurant }: { readonly name: string | null; readonly restaurant: string },
): string {
  const named =
    name === null ? words.replaceAll(/,? *\{name\}/g, '') : words.replaceAll('{name}', () => name);
  return named.replaceAll('{restaurant}', () => restaurant).trim();
}

/** What is sent. The way to stop is in every message, and no template can leave it out. */
export function wholeMessage(
  words: string,
  about: { readonly name: string | null; readonly restaurant: string; readonly page: string },
): string {
  return `${fillWords(words, about)}\n\nTell us how it was, or stop these messages: ${about.page}`;
}

/** The guest's own page, from the diner app's address. */
export const pageAddress = (diner: string, place: string, guest: string): string =>
  `${diner}/#/d/follow-ups/you/${place}/${guest}`;
