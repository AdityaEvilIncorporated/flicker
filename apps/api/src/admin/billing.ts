/** What a restaurant has paid for and what is due. It only reports. `../dues` acts on it. */

/** A date as `2027-01-31`, in India. */
export type Day = string;

export interface PriceRow {
  readonly dockId: string;
  readonly kind: string;
  readonly pricePaise: number;
  readonly createdAt: Date;
}

/** A payment that counts: not corrected by a later one, and not cancelled. */
export interface Period {
  readonly from: Day;
  readonly to: Day;
}

export interface Account {
  /** The last day of the unbroken run of paid periods. Null when nothing is paid. */
  readonly paidUntil: Day | null;
  readonly due: { readonly from: Day; readonly months: number; readonly paise: number } | null;
}

const INDIA_MS = 5.5 * 60 * 60_000;
export const dayInIndia = (at: Date | number): Day =>
  new Date(new Date(at).getTime() + INDIA_MS).toISOString().slice(0, 10);

const iso = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);
const parts = (day: Day) => day.split('-').map(Number) as [number, number, number];

export function addDays(day: Day, days: number): Day {
  const [y, m, d] = parts(day);
  return iso(Date.UTC(y, m - 1, d + days));
}
export const nextDay = (day: Day): Day => addDays(day, 1);
const dayBefore = (day: Day): Day => addDays(day, -1);

/** The same date `months` later, or the last day of that month: 31 January, then 28 February. */
export function addMonths(day: Day, months: number): Day {
  const [y, m, d] = parts(day);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return iso(Date.UTC(y, m - 1 + months, Math.min(d, last)));
}

/** What the restaurant paid each month on that day, by its own dated price sheet. */
function monthlyOn(rows: readonly PriceRow[], day: Day): number {
  const newest = new Map<string, PriceRow>();
  for (const row of rows) {
    if (dayInIndia(row.createdAt) > day) continue;
    const seen = newest.get(row.dockId);
    if (seen === undefined || row.createdAt > seen.createdAt) newest.set(row.dockId, row);
  }
  return [...newest.values()].reduce((sum, r) => sum + (r.kind === 'paid' ? r.pricePaise : 0), 0);
}

const covering = (periods: readonly Period[], day: Day) =>
  periods.find((p) => p.from <= day && day <= p.to);

/**
 * Months are counted from the first paid period, or, before any payment, from the day a paid price
 * first applied. Each month not paid for counts in full, at the price of the day it starts. When
 * nothing was to be paid, counting starts again on the day a price next applies.
 */
export function account(
  rows: readonly PriceRow[],
  periods: readonly Period[],
  today: Day,
): Account {
  const billable = rows
    .filter((r) => r.kind === 'paid' && r.pricePaise > 0)
    .map((r) => dayInIndia(r.createdAt));
  const start = (periods.length > 0 ? periods.map((p) => p.from) : billable).sort()[0];
  if (start === undefined) return { paidUntil: null, due: null };

  let end = start;
  for (let p = covering(periods, end); p; p = covering(periods, end)) end = nextDay(p.to);
  const paidUntil = end > start ? dayBefore(end) : null;

  let due = null as Account['due'];
  // Months are counted from `anchor`, so that the 31st does not become the 28th for good.
  let anchor = end;
  let passed = 0;
  let cursor = anchor;
  while (cursor <= today) {
    const paid = covering(periods, cursor);
    if (paid !== undefined) {
      anchor = nextDay(paid.to);
      passed = 0;
      cursor = anchor;
      continue;
    }
    const paise = monthlyOn(rows, cursor);
    if (paise === 0) {
      const change = rows
        .map((r) => dayInIndia(r.createdAt))
        .filter((d) => d > cursor)
        .sort()[0];
      if (change === undefined) break;
      anchor = change;
      passed = 0;
      cursor = change;
      continue;
    }
    due = {
      from: due?.from ?? cursor,
      months: (due?.months ?? 0) + 1,
      paise: (due?.paise ?? 0) + paise,
    };
    passed += 1;
    const next = addMonths(anchor, passed);
    // A paid period that starts inside the month ends the gap there.
    const paidFrom = periods.map((p) => p.from).filter((f) => f > cursor && f < next);
    cursor = paidFrom.sort()[0] ?? next;
  }
  return { paidUntil, due };
}
