import { splitByWeights } from '@flicker/money';

/** Times and sums that the server and the screens work out in the same way. Nothing here reads. */

const MINUTE = 60_000;
const DAY_MINUTES = 1_440;
/** India, all year. */
const INDIA_MS = 330 * MINUTE;

/** Someone still checked in after this long went home without checking out. */
export const LONGEST_STAY_MS = 16 * 60 * MINUTE;
/** The longest that a manager may write down, and the longest shift. */
export const LONGEST_ENTRY_MS = 24 * 60 * MINUTE;
export const LONGEST_SHIFT_MINUTES = 16 * 60;

/** A minute of a day in India as a moment. More than 1,440 is the next morning. */
export const momentOf = (day: string, minute: number): Date =>
  new Date(Date.parse(`${day}T00:00:00Z`) - INDIA_MS + minute * MINUTE);

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The Monday of this day's week. */
export function mondayOf(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

/** Whole minutes worked. Nothing while there is no check-out. */
export const minutesOf = (inAt: Date, outAt: Date | null): number =>
  outAt === null ? 0 : Math.floor((outAt.getTime() - inAt.getTime()) / MINUTE);

export interface Hours {
  readonly day: string;
  readonly from: number;
  readonly to: number;
}
/** Whether two shifts of one person share any time, also past midnight. */
export function overlaps(a: Hours, b: Hours): boolean {
  const start = (s: Hours) => (Date.parse(`${s.day}T00:00:00Z`) / 86_400_000) * DAY_MINUTES;
  const [x, y] = [start(a), start(b)];
  return x + a.from < y + b.to && y + b.from < x + a.to;
}

export type TipWay = 'equal' | 'hours';
/**
 * Each person's part, adding up exactly. Undefined when it cannot be shared like that, because
 * nobody is chosen or nobody has any hours.
 */
export function shareTips(
  paise: number,
  way: TipWay,
  minutes: readonly number[],
): number[] | undefined {
  if (minutes.length === 0) return undefined;
  if (way === 'equal')
    return splitByWeights(
      paise,
      minutes.map(() => 1),
    );
  return minutes.some((m) => m > 0) ? splitByWeights(paise, minutes) : undefined;
}
