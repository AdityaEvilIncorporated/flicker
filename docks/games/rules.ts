import type { Every, Prize } from './db/schema';

/** What the rules come to, without a database. The server decides with this, and the screens explain. */

/** A card is drawn out of so many. */
export const DRAWS = 1000;

/** The prize that this number brings, from 0 to 999. Undefined: the card wins nothing. */
export function drawnPrize<P extends Pick<Prize, 'chance'>>(
  prizes: readonly P[],
  drawn: number,
): P | undefined {
  let upTo = 0;
  for (const prize of prizes) {
    upTo += prize.chance;
    if (drawn < upTo) return prize;
  }
  return undefined;
}

/** What is taken of a game: prizes that were handed over, and those that a guest can still collect. */
export interface Taken {
  readonly costPaise: number;
  readonly byPrize: ReadonlyMap<string, number>;
}

/** Whether one more of this prize fits in its number and in the budget. */
export const isLeft = (
  prize: Pick<Prize, 'id' | 'costPaise' | 'most'>,
  budgetPaise: number,
  taken: Taken,
): boolean =>
  (prize.most === null || (taken.byPrize.get(prize.id) ?? 0) < prize.most) &&
  taken.costPaise + prize.costPaise <= budgetPaise;

/** What 1,000 cards cost on average, if every prize is collected. */
export const costOfDraws = (prizes: readonly Pick<Prize, 'chance' | 'costPaise'>[]): number =>
  prizes.reduce((sum, p) => sum + p.chance * p.costPaise, 0);

// Streaks

const DAY_MS = 86_400_000;
const numberOf = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const dayOf = (number: number): string => new Date(number * DAY_MS).toISOString().slice(0, 10);

export const addDays = (day: string, days: number): string => dayOf(numberOf(day) + days);

/** Days, weeks from Monday, or months, counted one after the other. */
export function periodOf(day: string, every: Every): number {
  if (every === 'day') return numberOf(day);
  // 1970 began on a Thursday.
  if (every === 'week') return Math.floor((numberOf(day) + 3) / 7);
  const [year = 0, month = 1] = day.split('-').map(Number);
  return year * 12 + month - 1;
}

/** The last day of a period. */
export function endOfPeriod(period: number, every: Every): string {
  if (every === 'day') return dayOf(period);
  if (every === 'week') return dayOf(period * 7 + 3);
  const next = period + 1;
  return new Date(Date.UTC(Math.floor(next / 12), next % 12, 0)).toISOString().slice(0, 10);
}

/**
 * How many periods in a row had a visit, up to the newest one. Periods up to `after` are left out:
 * they brought a prize already.
 */
export function inARow(
  days: readonly string[],
  every: Every,
  after: string | null,
): { readonly count: number; readonly newest: number | null } {
  const used = after === null ? -Infinity : periodOf(after, every);
  const periods = [...new Set(days.map((d) => periodOf(d, every)))]
    .filter((p) => p > used)
    .sort((a, b) => b - a);
  const newest = periods[0];
  if (newest === undefined) return { count: 0, newest: null };
  const gap = periods.findIndex((p, i) => p !== newest - i);
  return { count: gap === -1 ? periods.length : gap, newest };
}

/** Whether all of the periods that brought a prize still have a visit. */
export function stillHolds(
  days: readonly string[],
  terms: { readonly every: Every; readonly times: number },
  through: string,
): boolean {
  const have = new Set(days.map((d) => periodOf(d, terms.every)));
  const last = periodOf(through, terms.every);
  return Array.from({ length: terms.times }, (_, i) => last - i).every((p) => have.has(p));
}

/** Where a guest stands today, and the last day on which a visit keeps it going. */
export function standing(
  days: readonly string[],
  terms: { readonly every: Every; readonly times: number },
  after: string | null,
  today: string,
): { readonly done: number; readonly comeBy: string | null; readonly doneNow: boolean } {
  const { count, newest } = inARow(days, terms.every, after);
  const now = periodOf(today, terms.every);
  if (newest === null || newest < now - 1) return { done: 0, comeBy: null, doneNow: false };
  return {
    done: count,
    comeBy: endOfPeriod(newest + 1, terms.every),
    /** Nothing more to do in this day, week or month. */
    doneNow: newest >= now,
  };
}
