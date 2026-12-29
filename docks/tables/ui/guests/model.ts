import type { Table } from '../floor/model';

export interface Guest {
  guestId: string;
  customerId: string;
  /** Null when the customer was deleted. */
  name: string | null;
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

export const guestName = (guest: Pick<Guest, 'name'>) => guest.name ?? 'Deleted customer';

/**
 * Which free table each waiting party could have, going down the line: the smallest that holds them,
 * each table for one party only. A party that no single table holds gets none.
 */
export function suggestTables(
  waiting: readonly Pick<Guest, 'guestId' | 'guests'>[],
  tables: readonly Pick<Table, 'id' | 'name' | 'seats' | 'state'>[],
): Map<string, { id: string; name: string }> {
  const free = tables.filter((t) => t.state === 'free').sort((a, b) => a.seats - b.seats);
  const found = new Map<string, { id: string; name: string }>();
  for (const party of waiting) {
    const at = free.findIndex((t) => t.seats >= party.guests);
    const [table] = at < 0 ? [] : free.splice(at, 1);
    if (table !== undefined) found.set(party.guestId, { id: table.id, name: table.name });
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
