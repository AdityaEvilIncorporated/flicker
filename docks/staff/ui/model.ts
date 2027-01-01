/** What the staff screens read from the server, and small words for it. Nothing here runs there. */
import type { DeviceRecord } from '@flicker/dock-sdk/ui';
import { businessDate, formatPaise } from '@flicker/money';
import { checkBody } from '../offline-bodies';
import { addDays, LONGEST_STAY_MS, momentOf } from '../rules';

export const STAFF_PATH = '/api/docks/staff';
export const MINE_HREF = '#/d/staff/mine';
export const HERE_HREF = '#/d/staff/here';
export const CHECK_KIND = 'staff.check';
export const entryHref = (id: string) => `${HERE_HREF}/entry/${id}`;
export const dayHref = (day: string) => (day === today() ? HERE_HREF : `${HERE_HREF}/day/${day}`);

export type Role = 'owner' | 'manager' | 'cashier' | 'waiter' | 'kitchen';
export interface Person {
  readonly id: string;
  readonly name: string;
  readonly active?: boolean;
}
export interface Entry {
  readonly id: string;
  readonly staffId: string;
  readonly day: string;
  readonly inAt: string;
  readonly outAt: string | null;
  readonly isRemoved: boolean;
}
export interface Span {
  readonly from: number;
  readonly to: number;
}

export type Mine =
  | { readonly person: false }
  | {
      readonly person: true;
      readonly today: string;
      readonly current: Entry | null;
      readonly isPoint: boolean;
      readonly shifts: readonly (Span & { readonly day: string })[];
      readonly month: { readonly minutes: number; readonly tipsPaise: number };
    };

export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
/** What somebody typed, in paise. Nothing typed is nothing. Undefined when it is no amount. */
export function readRupees(text: string): number | undefined {
  const clean = text.replaceAll(',', '').trim();
  if (clean === '') return 0;
  return /^\d{1,7}(\.\d{1,2})?$/.test(clean) ? Math.round(Number(clean) * 100) : undefined;
}

const inIndia = { timeZone: 'Asia/Kolkata' } as const;
export const today = () => businessDate(new Date());
export const clockText = (at: string | Date) =>
  new Date(at).toLocaleTimeString('en-IN', { ...inIndia, hour: 'numeric', minute: '2-digit' });
export const dateText = (day: string) =>
  new Date(`${day}T00:00:00Z`)
    .toLocaleDateString('en-IN', {
      ...{ timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' },
    })
    .replace(',', '');
/** 4 to 10 Jan, or 28 Dec to 3 Jan. */
export function weekText(week: string): string {
  const [, from = '', fromMonth = ''] = dateText(week).split(' ');
  const [, to = '', toMonth = ''] = dateText(addDays(week, 6)).split(' ');
  return fromMonth === toMonth
    ? `${from} to ${to} ${toMonth}`
    : `${from} ${fromMonth} to ${to} ${toMonth}`;
}
export const dayText = (day: string) => (day === today() ? 'Today' : dateText(day));
/** The time, and the day too unless it was today. */
export function whenText(at: string): string {
  const day = businessDate(new Date(at));
  return day === today() ? clockText(at) : `${dateText(day)}, ${clockText(at)}`;
}

/** A minute of the day as people write it here: 9 am, 5:30 pm. */
export function minuteText(minute: number): string {
  const [hour, rest] = [Math.floor(minute / 60) % 24, minute % 60];
  const half = hour < 12 ? 'am' : 'pm';
  return `${hour % 12 === 0 ? 12 : hour % 12}${rest === 0 ? '' : `:${String(rest).padStart(2, '0')}`} ${half}`;
}
export const spanText = ({ from, to }: Span) => `${minuteText(from)} to ${minuteText(to)}`;

export function lengthText(minutes: number): string {
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** For a time field: 09:05. */
export const fieldTime = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
export function readTime(text: string): number | undefined {
  const found = /^(\d{2}):(\d{2})/.exec(text);
  return found ? Number(found[1]) * 60 + Number(found[2]) : undefined;
}
/** The day and minute of a moment, in India. */
export function dayAndMinute(at: string): { day: string; minute: number } {
  const day = businessDate(new Date(at));
  return { day, minute: Math.floor((Date.parse(at) - momentOf(day, 0).getTime()) / 60_000) };
}

/**
 * From and to on a clock. An end that is not later than the start is on the next morning, as when a
 * kitchen closes at 1 am.
 */
export const endAfter = (from: number, to: number) => (to > from ? to : to + 1_440);

export const ROLE: Readonly<Record<Role, string>> = {
  owner: 'Owner',
  manager: 'Manager',
  cashier: 'Cashier',
  waiter: 'Waiter',
  kitchen: 'Kitchen',
};

export interface Stay {
  readonly inAt: string;
  /** Saved on this device, not on the server yet. */
  readonly unsent: boolean;
}
/** Whether somebody is checked in, with what this device saved for them and has not sent. */
export function stayOf(
  current: Entry | null | undefined,
  records: readonly DeviceRecord[],
  staffId: string | undefined,
): { stay: Stay | undefined; unsent: boolean } {
  let stay: Stay | undefined = current ? { inAt: current.inAt, unsent: false } : undefined;
  let unsent = false;
  for (const record of records) {
    if (record.kind !== CHECK_KIND || record.staffId !== staffId) continue;
    if (record.state !== 'waiting') continue;
    const body = checkBody.safeParse(record.body);
    if (!body.success) continue;
    unsent = true;
    stay = body.data.action === 'in' ? { inAt: record.madeAt, unsent: true } : undefined;
  }
  // Kept from yesterday while there is no internet: that stay was forgotten.
  if (stay && Date.now() - Date.parse(stay.inAt) >= LONGEST_STAY_MS) stay = undefined;
  return { stay, unsent };
}
