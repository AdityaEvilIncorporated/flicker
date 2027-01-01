import type { DiscountKind, Level, PointsEnd } from './db/schema';

/** What the rules come to, without a database. The server decides with this, and the screens explain. */

export interface Off {
  readonly type: DiscountKind;
  /** Whole percent, or paise. */
  readonly value: number;
  readonly amountPaise: number;
}

/** What comes off. A percentage above its limit becomes an amount, as the bill has to say it. */
export function offOf(
  terms: {
    readonly discountKind: DiscountKind;
    readonly discountValue: number;
    readonly mostPaise: number | null;
  },
  subtotalPaise: number,
): Off {
  const { discountKind, discountValue, mostPaise } = terms;
  if (discountKind === 'percent') {
    // Rounded as the bill rounds it.
    const amountPaise = Math.floor((subtotalPaise * discountValue + 50) / 100);
    if (mostPaise === null || amountPaise <= mostPaise) {
      return { type: 'percent', value: discountValue, amountPaise };
    }
    return { type: 'amount', value: mostPaise, amountPaise: mostPaise };
  }
  const amountPaise = Math.min(discountValue, subtotalPaise);
  return { type: 'amount', value: amountPaise, amountPaise };
}

/** Far more than any bill brings. It keeps every sum in the database whole. */
const MOST_POINTS = 10_000_000;

/** Whole points only: what is left over earns nothing. */
export const pointsFor = (
  paise: number,
  { earnPaise, percent }: { readonly earnPaise: number; readonly percent: number },
): number =>
  Math.min(Math.floor((Math.max(paise, 0) * percent) / (earnPaise * 100)), MOST_POINTS);

/** How many points can be used on a bill of this much. */
export function mostPoints(
  rules: { readonly pointPaise: number; readonly mostPercent: number },
  subtotalPaise: number,
  has: number,
): number {
  const room = Math.floor((subtotalPaise * rules.mostPercent) / (100 * rules.pointPaise));
  return Math.max(0, Math.min(has, room));
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The same day so many months later, or the last one of a shorter month. */
export function addMonths(day: string, months: number): string {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const [y, m] = [first.getUTCFullYear(), first.getUTCMonth()];
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${pad(m + 1)}-${pad(Math.min(date, last))}`;
}

/** The last day for points that are earned on `day`, or null for ever. */
export function lastDayOf(
  rules: {
    readonly ends: PointsEnd;
    readonly endMonths: number | null;
    readonly endDate: string | null;
  },
  day: string,
): string | null {
  if (rules.ends === 'months' && rules.endMonths !== null) return addMonths(day, rules.endMonths);
  if (rules.ends === 'date' && rules.endDate !== null) {
    const year = Number(day.slice(0, 4));
    const end = `${year}-${rules.endDate}`;
    return end >= day ? end : `${year + 1}-${rules.endDate}`;
  }
  return null;
}

/** The highest level that these points reach. Undefined: the one everybody starts at. */
export const levelOf = (levels: readonly Level[], earned: number): Level | undefined =>
  levels.filter((l) => earned >= l.fromPoints).at(-1);

const IST_MINUTES = 330;
/** The day of the week, 0 for Monday, and the minute of the day, both in India. */
export function indiaClock(at: Date): { readonly weekday: number; readonly minute: number } {
  const there = new Date(at.getTime() + IST_MINUTES * 60_000);
  return {
    weekday: (there.getUTCDay() + 6) % 7,
    minute: there.getUTCHours() * 60 + there.getUTCMinutes(),
  };
}

/** Whether this moment is in the hours. Without hours, always. */
export function isInHours(
  terms: {
    readonly days: number | null;
    readonly fromMinute: number | null;
    readonly toMinute: number | null;
  },
  at: Date,
): boolean {
  const { days, fromMinute, toMinute } = terms;
  if (days === null || fromMinute === null || toMinute === null) return true;
  const { weekday, minute } = indiaClock(at);
  return ((days >> weekday) & 1) === 1 && minute >= fromMinute && minute < toMinute;
}

/** How many rewards so many visits have brought, less those that were used. */
export const earnedByVisits = (visits: number, every: number, used: number): number =>
  Math.max(0, Math.floor(visits / every) - used);
