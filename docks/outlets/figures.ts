/** What the server answers about outlets and the screens show. Amounts are whole paise. */

export interface OutletView {
  readonly id: string;
  readonly name: string;
  readonly openedAt: string;
  readonly closedAt: string | null;
  /** Devices set up there. */
  readonly devices: number;
  /** People who work there and nowhere else. */
  readonly people: number;
}

/** One outlet in a comparison. */
export interface OutletSales {
  readonly outletId: string;
  readonly name: string;
  readonly closed: boolean;
  /** Billed, with tax. Where nothing is billed: as ordered. */
  readonly salesPaise: number;
  /** Null while Orders is off: then `bills` tells how busy it was. */
  readonly orders: number | null;
  /** Null while Billing is off. */
  readonly bills: number | null;
}

export interface Comparison {
  readonly fromDay: string;
  readonly toDay: string;
  /** Null while both Billing and Orders are off. */
  readonly source: 'bills' | 'orders' | null;
  readonly outlets: readonly OutletSales[];
}

/** What a bill, or an order where nothing is billed, came to on average. Null when there was none. */
export function averagePaise({ salesPaise, orders, bills }: OutletSales): number | null {
  const count = bills ?? orders ?? 0;
  return count === 0 ? null : Math.round(salesPaise / count);
}

/** All outlets together, in the shape of one. */
export function together(outlets: readonly OutletSales[]): OutletSales {
  const add = (of: 'orders' | 'bills') =>
    outlets.some((o) => o[of] !== null) ? outlets.reduce((sum, o) => sum + (o[of] ?? 0), 0) : null;
  return {
    ...{ outletId: '', name: 'All outlets', closed: false },
    salesPaise: outlets.reduce((sum, o) => sum + o.salesPaise, 0),
    orders: add('orders'),
    bills: add('bills'),
  };
}

export type PeriodKind = 'day' | 'week' | 'month';

const DAY_MS = 86_400_000;
const text = (at: Date) => at.toISOString().slice(0, 10);
const plus = (day: string, days: number) => text(new Date(Date.parse(day) + days * DAY_MS));

/** The day, the week from Monday, or the month that this day is in. Dates have no time zone here. */
export function spanOf(kind: PeriodKind, day: string): { fromDay: string; toDay: string } {
  if (kind === 'day') return { fromDay: day, toDay: day };
  if (kind === 'week') {
    const fromDay = plus(day, -((new Date(day).getUTCDay() + 6) % 7));
    return { fromDay, toDay: plus(fromDay, 6) };
  }
  const first = new Date(`${day.slice(0, 7)}-01`);
  const next = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1));
  return { fromDay: text(first), toDay: text(new Date(next.getTime() - DAY_MS)) };
}

/** A day in the period before or after the one that this day is in. */
export const beside = (kind: PeriodKind, day: string, step: -1 | 1): string => {
  const { fromDay, toDay } = spanOf(kind, day);
  return step === -1 ? plus(fromDay, -1) : plus(toDay, 1);
};
