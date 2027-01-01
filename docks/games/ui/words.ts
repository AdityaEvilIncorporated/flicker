import { dayInWords, rupees } from '@flicker/dock-sdk/counter/words';
import type { Every } from '../db/schema';

/** Words for both the staff's screens and the guests' pages. */

const UNITS: Readonly<Record<Every, readonly [string, string]>> = {
  day: ['day', 'days'],
  week: ['week', 'weeks'],
  month: ['month', 'months'],
};
export const periodsText = (n: number, every: Every): string =>
  `${n} ${UNITS[every][n === 1 ? 0 : 1]}`;

const NEXT: Readonly<Record<Every, string>> = {
  day: 'tomorrow',
  week: 'next week',
  month: 'next month',
};
/** What to do so that a streak goes on. */
export function comeText(streak: {
  readonly every: Every;
  readonly comeBy: string | null;
  readonly doneNow: boolean;
}): string {
  const { every, comeBy, doneNow } = streak;
  if (comeBy === null) return 'The next visit begins it.';
  if (every === 'day') return doneNow ? 'Come again tomorrow.' : 'Come today to keep it.';
  return doneNow
    ? `Come again ${NEXT[every]}, by ${dayInWords(comeBy)}.`
    : `Come by ${dayInWords(comeBy)} to keep it.`;
}

export const spendText = (minSpendPaise: number | null): string =>
  minSpendPaise === null ? '' : `For bills from ${rupees(minSpendPaise)}.`;

/** `k3f9 2abc …`: easier to read out and to type. */
export const codeText = (code: string): string => code.replace(/(.{4})(?=.)/g, '$1 ');
