import type { Table } from '../floor/model';

export interface Guest {
  guestId: string;
  customerId: string;
  /** Null when the record has no name, or the customer was deleted. */
  name: string | null;
  deleted: boolean;
  hasPhone: boolean;
  guests: number;
  note: string | null;
  bookedFor: string | null;
  arrivedAt: string | null;
  tableIds: string[];
  outcome: 'seated' | 'left' | 'no_show' | 'cancelled' | null;
}
export interface Guests {
  day: string;
  /** Here and waiting, in turn. */
  waiting: Guest[];
  /** The day's reservations, by time. */
  bookings: Guest[];
  /** Open bookings around now, also of the next day. */
  upcoming: Guest[];
}
export interface Problem {
  issueId: string;
  sittingId: string;
  kind: string;
  note: string | null;
  reportedAt: string;
  reportedByName: string | null;
  tables: string;
  here: boolean;
}

export const WAITLIST_HREF = '#/d/tables/waitlist';
export const BOOKINGS_HREF = '#/d/tables/bookings';

export const KINDS = [
  { value: 'wrong_item', label: 'Wrong or missing dish' },
  { value: 'late', label: 'Long wait' },
  { value: 'quality', label: 'Something wrong with the food' },
  { value: 'not_ordered', label: '“I did not order this”' },
  { value: 'other', label: 'Spill, cleaning or something else' },
] as const;
export const kindText = (kind: string) => KINDS.find((k) => k.value === kind)?.label ?? 'Problem';

export const guestName = (guest: Pick<Guest, 'name' | 'deleted'>) =>
  guest.deleted ? 'Deleted customer' : (guest.name ?? 'No name');

const HOUR = 3_600_000;
/** A table kept for a booking this close is not recommended to anyone else. */
const DUE_SOON = 1.5 * HOUR;

/** The tables somebody is about to need: booked soon, or due and not yet marked. */
export function heldTables(
  upcoming: readonly Pick<Guest, 'bookedFor' | 'tableIds' | 'outcome'>[],
  now: number,
): Set<string> {
  const due = upcoming.filter(
    (b) => b.outcome === null && b.bookedFor !== null && Date.parse(b.bookedFor) - now <= DUE_SOON,
  );
  return new Set(due.flatMap((b) => b.tableIds));
}

/**
 * Whether a booking can be checked in or marked as not coming now. It goes by the booking's own
 * time, so that 23:45 can still be seated after midnight.
 */
export function canCheckIn(bookedFor: string, now: number): boolean {
  const at = Date.parse(bookedFor);
  const near = at - now <= 6 * HOUR && now - at <= 12 * HOUR;
  return near || dayOf(at) === dayOf(now);
}

/** The tables to offer one party, taken together. `name` is what the button says. */
export interface Offer {
  ids: string[];
  name: string;
}

/**
 * Which free table each waiting party could have. Whoever booked gets all the tables kept for them
 * once all are free. The others, going down the line, get the smallest that holds them, each table
 * for one party only. A party that no single table holds gets none. `held` tables are left for
 * those who booked them.
 */
export function suggestTables(
  waiting: readonly (Pick<Guest, 'guestId' | 'guests'> & Partial<Pick<Guest, 'tableIds'>>)[],
  tables: readonly Pick<Table, 'id' | 'name' | 'seats' | 'state'>[],
  held: ReadonlySet<string> = new Set(),
): Map<string, Offer> {
  const free = tables.filter((t) => t.state === 'free').sort((a, b) => a.seats - b.seats);
  const found = new Map<string, Offer>();
  const give = (guestId: string, given: typeof free) => {
    for (const table of given) free.splice(free.indexOf(table), 1);
    found.set(guestId, {
      ids: given.map((t) => t.id),
      name: given.map((t) => t.name).join(' + '),
    });
  };
  // Their own first, so that nobody before them in the line is offered one of these.
  for (const party of waiting) {
    const kept = party.tableIds ?? [];
    const own = kept.flatMap((id) => free.filter((t) => t.id === id));
    if (kept.length > 0 && own.length === kept.length) give(party.guestId, own);
  }
  for (const party of waiting) {
    if (found.has(party.guestId)) continue;
    const table = free.find((t) => t.seats >= party.guests && !held.has(t.id));
    if (table !== undefined) give(party.guestId, [table]);
  }
  return found;
}

const IST = 'Asia/Kolkata';
/** `21:00`, in India. */
export const clock = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: IST, hour: '2-digit', minute: '2-digit' }).format(
    new Date(iso),
  );
/** `2027-01-02`, the day in India. */
export const dayOf = (at: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(new Date(at));
export const dayText = (day: string) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: IST,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${day}T12:00:00+05:30`));
