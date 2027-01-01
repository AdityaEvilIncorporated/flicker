/** Days and times, also on the customer's page. Days are text, such as `2027-01-20`. */
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const format = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', ...options });

const DAY = format({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const SHORT = format({ day: 'numeric', month: 'short' });
const MONTH = format({ month: 'long', year: 'numeric' });
/** `Wed 20 Jan 2027`. The browser's own commas would run into the time that follows. */
export const dayText = (day: string) => DAY.format(utc(day)).replaceAll(',', '');
/** `20 Jan`. */
export const shortDay = (day: string) => SHORT.format(utc(day));
/** `January 2027`. */
export const monthText = (month: string) => MONTH.format(utc(`${month}-01`));

/** `1 pm`, `7:30 pm`. */
export function minuteText(minute: number): string {
  const [hour, rest] = [Math.floor(minute / 60), minute % 60];
  const minutes = rest === 0 ? '' : `:${String(rest).padStart(2, '0')}`;
  return `${hour % 12 === 0 ? 12 : hour % 12}${minutes} ${hour < 12 ? 'am' : 'pm'}`;
}

const MOMENT = new Intl.DateTimeFormat('en-IN', {
  ...{ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' },
  timeZone: 'Asia/Kolkata',
});
/** `4 Jan, 12:00 pm`, in India. */
export const whenText = (at: string) => MOMENT.format(new Date(at));

export const guestsText = (guests: number) =>
  guests === 1 ? '1 guest' : `${guests.toLocaleString('en-IN')} guests`;

/** The month before or after. */
export function otherMonth(month: string, by: 1 | -1): string {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return new Date(Date.UTC(year, number - 1 + by, 1)).toISOString().slice(0, 7);
}
/** The days of a month in weeks from Monday. Null before its first and after its last. */
export function weeksOf(month: string): (string | null)[][] {
  const first = utc(`${month}-01`);
  const before = (first.getUTCDay() + 6) % 7;
  const [year = 0, number = 1] = month.split('-').map(Number);
  const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const cells = Array.from({ length: Math.ceil((before + count) / 7) * 7 }, (_, i) => {
    const day = i - before + 1;
    return day < 1 || day > count ? null : `${month}-${String(day).padStart(2, '0')}`;
  });
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}
