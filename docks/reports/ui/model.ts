/** Days, words and lengths for the report screens. Nothing here runs on the server. */
import { businessDate, formatPaise } from '@flicker/money';
import type { HourCount, SoldItem } from '@flicker/schemas';
import type { Span } from '../figures';

export const REPORTS_PATH = '/api/docks/reports';
const HREF = '#/d/reports/reports';
export const MAX_DAYS = 366;
const DAY_MS = 86_400_000;

export const PAGES = ['summary', 'items', 'hours', 'tax'] as const;
export type Page = (typeof PAGES)[number];
export const PRESETS = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7-days', label: 'Last 7 days' },
  { value: 'month', label: 'This month' },
  { value: 'last-month', label: 'Last month' },
] as const;

export const today = () => businessDate(new Date());
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, many: number) =>
  new Date(utc(day) + many * DAY_MS).toISOString().slice(0, 10);
export const countDays = ({ fromDay, toDay }: Span) => (utc(toDay) - utc(fromDay)) / DAY_MS + 1;
const isDay = (text: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(utc(text)) && addDays(text, 0) === text;

export function spanProblem({ fromDay, toDay }: Span): string | undefined {
  if (!isDay(fromDay) || !isDay(toDay)) return 'Choose both days';
  if (toDay < fromDay) return 'The last day is before the first';
  return countDays({ fromDay, toDay }) > MAX_DAYS ? 'Choose a year at most' : undefined;
}

/** The days that the address means, or today when it means none. */
export function readPeriod(period: string, now: string): Span & { readonly preset: string } {
  const monthStart = `${now.slice(0, 8)}01`;
  switch (period) {
    case 'yesterday':
      return { preset: period, fromDay: addDays(now, -1), toDay: addDays(now, -1) };
    case '7-days':
      return { preset: period, fromDay: addDays(now, -6), toDay: now };
    case 'month':
      return { preset: period, fromDay: monthStart, toDay: now };
    case 'last-month': {
      const toDay = addDays(monthStart, -1);
      return { preset: period, fromDay: `${toDay.slice(0, 8)}01`, toDay };
    }
    default: {
      const [fromDay = '', toDay = ''] = period.split('_');
      return spanProblem({ fromDay, toDay }) === undefined
        ? { preset: 'other', fromDay, toDay }
        : { preset: 'today', fromDay: now, toDay: now };
    }
  }
}
export const periodOf = ({ fromDay, toDay }: Span) => `${fromDay}_${toDay}`;
export const pageHref = (page: Page, period: string, kind?: string) =>
  `${HREF}/${page}/${period}${kind === undefined ? '' : `/${kind}`}`;
export const query = ({ fromDay, toDay }: Span) => `fromDay=${fromDay}&toDay=${toDay}`;

const say = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(utc(day)).toLocaleDateString('en-IN', { timeZone: 'UTC', ...options });
export const dayText = (day: string) =>
  say(day, { weekday: 'short', day: 'numeric', month: 'short' });
export function spanText({ fromDay, toDay }: Span): string {
  const last = say(toDay, { day: 'numeric', month: 'long', year: 'numeric' });
  if (fromDay === toDay) return last;
  const sameYear = fromDay.slice(0, 4) === toDay.slice(0, 4);
  const sameMonth = fromDay.slice(0, 7) === toDay.slice(0, 7);
  const first = say(fromDay, {
    day: 'numeric',
    ...(sameMonth ? {} : { month: 'long' }),
    ...(sameYear ? {} : { year: 'numeric' }),
  });
  return `${first} to ${last}`;
}
/** Short, to stand beside a field. */
export const shortSpanText = (span: Span) =>
  spanText(span).replace(/[A-Z][a-z]{3,}/g, (month) => month.slice(0, 3));
export const whenText = (at: string) =>
  new Date(at).toLocaleString('en-IN', {
    ...{ timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' },
    ...{ hour: 'numeric', minute: '2-digit' },
  });
export const timeText = (at: number) =>
  new Date(at).toLocaleTimeString('en-IN', {
    ...{ timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' },
  });

/** For a column, where the points stand under each other. */
export const exact = (paise: number) =>
  paise < 0 ? `−${formatPaise(-paise)}` : formatPaise(paise);
/** For a sentence. */
export const rupees = (paise: number) => exact(paise).replace(/\.00$/, '');
/** Beside a bar, which is no longer for some paise. */
export const wholeRupees = (paise: number) => rupees(Math.round(paise / 100) * 100);
export const plural = (many: number, one: string, more = `${one}s`) =>
  `${many.toLocaleString('en-IN')} ${many === 1 ? one : more}`;

export interface Bar {
  readonly key: string;
  readonly label: string;
  readonly value: number;
}
/** One bar a day, also for days without sales, or one a month for more than 31 days. */
export function toBars(
  span: Span,
  days: readonly { readonly day: string; readonly paise: number }[],
  now: string,
): { readonly by: 'day' | 'month'; readonly bars: readonly Bar[] } {
  const last = span.toDay > now && span.fromDay <= now ? now : span.toDay;
  const all = { fromDay: span.fromDay, toDay: last };
  const isByMonth = countDays(all) > 31;
  const sums = new Map<string, number>();
  for (let at = 0; at < countDays(all); at += 1) {
    const day = addDays(all.fromDay, at);
    sums.set(isByMonth ? day.slice(0, 7) : day, 0);
  }
  for (const { day, paise } of days) {
    const key = isByMonth ? day.slice(0, 7) : day;
    sums.set(key, (sums.get(key) ?? 0) + paise);
  }
  const bars = [...sums]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, value]) => ({
      ...{ key, value },
      label: isByMonth ? say(`${key}-01`, { month: 'short', year: 'numeric' }) : dayText(key),
    }));
  return { by: isByMonth ? 'month' : 'day', bars };
}

export const WEEKDAYS = [
  ...['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
] as const;
/** 13 is "1 pm". */
export const hourText = (hour: number) =>
  `${hour % 12 === 0 ? 12 : hour % 12} ${hour < 12 ? 'am' : 'pm'}`;
/** A day at a restaurant begins at 5 in the morning: what is sold at 1 at night belongs to the evening. */
const inDay = (hour: number) => (hour + 19) % 24;

/** Counts for each hour from the first to the last with any. `weekday` 0 is all of them. */
export function toHours(hours: readonly HourCount[], weekday: number): readonly Bar[] {
  const counts = new Map<number, number>();
  for (const { weekday: on, hour, count } of hours) {
    if (weekday !== 0 && on !== weekday) continue;
    counts.set(inDay(hour), (counts.get(inDay(hour)) ?? 0) + count);
  }
  if (counts.size === 0) return [];
  const [first, last] = [Math.min(...counts.keys()), Math.max(...counts.keys())];
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const hour = (first + i + 5) % 24;
    return { key: String(hour), label: hourText(hour), value: counts.get(first + i) ?? 0 };
  });
}
/** The hour with the most, or nothing when several share it. */
export function busiest(bars: readonly Bar[]): string | undefined {
  const top = Math.max(0, ...bars.map((b) => b.value));
  const [one, ...more] = bars.filter((b) => b.value === top);
  if (top === 0 || one === undefined || more.length > 0) return undefined;
  return `${one.label} to ${hourText((Number(one.key) + 1) % 24)}`;
}

export const soldText = ({ unit, quantity }: SoldItem) =>
  unit === 'piece'
    ? quantity.toLocaleString('en-IN')
    : `${(quantity / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 })} kg`;

export type Order = 'sold' | 'value';
/** What is sold by weight comes after what is counted: 900 grams are not more than 3 plates. */
export function sortItems(items: readonly SoldItem[], order: Order): readonly SoldItem[] {
  const byValue = (a: SoldItem, b: SoldItem) => b.amountPaise - a.amountPaise;
  if (order === 'value') return [...items].sort(byValue);
  return [...items].sort(
    (a, b) =>
      Number(a.unit !== 'piece') - Number(b.unit !== 'piece') ||
      b.quantity - a.quantity ||
      byValue(a, b),
  );
}
