/** Days in India, as `YYYY-MM-DD`. Texts of this form sort by time. */

export function addDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** Someone born on 29 February has their day on the 28th in other years. */
export const birthdayIn = (year: number, birthday: string): string =>
  `${year}-${birthday === '02-29' && !isLeap(year) ? '02-28' : birthday}`;

/**
 * The birthday whose treat can be given today: on the day itself and in the days after it, together
 * `days`. It may have been last year's, when the days run past New Year.
 */
export function birthdayNow(
  today: string,
  birthday: string,
  days: number,
): { readonly year: number; readonly lastDay: string } | undefined {
  const thisYear = Number(today.slice(0, 4));
  for (const year of [thisYear, thisYear - 1]) {
    const from = birthdayIn(year, birthday);
    const lastDay = addDays(from, days - 1);
    if (from <= today && today <= lastDay) return { year, lastDay };
  }
  return undefined;
}
