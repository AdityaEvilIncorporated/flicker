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

/**
 * What the restaurant pays a month on that day, by its own dated price sheet. Of two rows of one
 * feature with the same time, the later in the list counts.
 */
export function monthlyOn(rows: readonly PriceRow[], day: Day): number {
  const newest = new Map<string, PriceRow>();
  for (const row of rows) {
    if (dayInIndia(row.createdAt) > day) continue;
    const seen = newest.get(row.dockId);
    if (seen === undefined || row.createdAt >= seen.createdAt) newest.set(row.dockId, row);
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

export interface Bill {
  readonly from: Day;
  readonly to: Day;
  readonly months: number;
  readonly paise: number;
}

/**
 * The next days to pay for, in one piece: everything that is due up to a period that is already
 * paid, or the coming month when nothing is due. Counted as `account` counts. Null: nothing will
 * have to be paid.
 */
export function nextBill(
  rows: readonly PriceRow[],
  periods: readonly Period[],
  today: Day,
): Bill | null {
  const known = account(rows, periods, today);
  const priced = (day: Day) => monthlyOn(rows, day) > 0;
  let from = known.due?.from ?? null;
  if (from === null) {
    if (known.paidUntil === null) return null;
    // The first day after today that nothing covers and that has a price.
    let day = nextDay(known.paidUntil > today ? known.paidUntil : today);
    for (let p = covering(periods, day); p; p = covering(periods, day)) day = nextDay(p.to);
    if (!priced(day)) return null;
    from = day;
  }
  const paidFrom = periods
    .map((p) => p.from)
    .filter((f) => f > from)
    .sort()[0];
  let months = 0;
  let paise = 0;
  let next = from;
  do {
    paise += monthlyOn(rows, next);
    months += 1;
    next = addMonths(from, months);
  } while (next <= today && (paidFrom === undefined || next < paidFrom) && priced(next));
  const end = paidFrom !== undefined && paidFrom < next ? paidFrom : next;
  return { from, to: dayBefore(end), months, paise };
}

/** The part of `agreedPrices` that a setup cost needs: the same rule for a single price. */
export function agreedSetup(
  rows: readonly { readonly id: string; readonly pricePaise: number; readonly createdAt: Date }[],
  yeses: readonly { readonly at: Date; readonly setupId: string | null }[],
): { readonly paise: number; readonly since: Day | null } {
  const counted = agreedPrices(
    rows.map((r) => ({ ...r, dockId: 'setup', kind: 'paid' })),
    yeses.map(({ at, setupId }) => ({ at, priceId: setupId ?? '' })),
  );
  // Since it was last more than nothing. A lower amount later does not start the time to pay again.
  let since: Day | null = null;
  for (const { pricePaise, createdAt } of counted) {
    since = pricePaise === 0 ? null : (since ?? dayInIndia(createdAt));
  }
  return { paise: counted.at(-1)?.pricePaise ?? 0, since };
}

/** An owner's yes to everything on the price sheet up to and including one of its rows. */
export interface Yes {
  readonly at: Date;
  readonly priceId: string;
}

/**
 * The price rows that count, each from the day it counts. A higher price counts from the owner's
 * yes; what costs no more than what they already agreed to, such as a lower price or a feature taken
 * away, counts at once. One saved after what the owner saw but before their yes counts from the yes,
 * after the price they said yes to. Without a yes nothing is due.
 */
export function agreedPrices(
  rows: readonly (PriceRow & { readonly id: string })[],
  yeses: readonly Yes[],
): PriceRow[] {
  const paise = (row: PriceRow | undefined) => (row?.kind === 'paid' ? row.pricePaise : 0);
  const byTime = [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const createdAt = new Map(rows.map((r) => [r.id, r.createdAt.getTime()]));
  const counted: PriceRow[] = [];
  const counts = new Map<string, PriceRow>();
  const waiting = new Map<string, PriceRow>();
  const count = (row: PriceRow, from: Date) => {
    waiting.delete(row.dockId);
    counts.set(row.dockId, row);
    counted.push({
      dockId: row.dockId,
      kind: row.kind,
      pricePaise: row.pricePaise,
      createdAt: from,
    });
  };
  const add = (row: PriceRow, from = row.createdAt) => {
    if (paise(row) <= paise(counts.get(row.dockId))) count(row, from);
    else waiting.set(row.dockId, row);
  };
  let next = 0;
  for (const yes of [...yeses].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const upTo = createdAt.get(yes.priceId) ?? -Infinity;
    // Rows the yes covers, then the yes, then whatever was added after what the owner saw.
    for (let row = byTime[next]; row && row.createdAt.getTime() <= upTo; row = byTime[++next]) {
      add(row);
    }
    for (const row of [...waiting.values()]) {
      if (row.createdAt.getTime() <= upTo) count(row, yes.at);
    }
    for (let row = byTime[next]; row && row.createdAt <= yes.at; row = byTime[++next]) {
      add(row, yes.at);
    }
  }
  for (const row of byTime.slice(next)) add(row);
  return counted;
}
