import type { TenantSession, Tx } from '@flicker/db';
import { addCustomer, getCustomers, holdCustomer, nameCustomer } from '@flicker/station/customers';
import { tellScreens } from '@flicker/station/live';
import type { Principal } from '@flicker/station/staff';
import { and, asc, eq, gte, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import * as t from '../../db/schema';
import { tablesManifest } from '../../manifest';
import { areInUse } from '../floor';
import { seat, type StaffDoing } from '../parties';
import { refuse } from '../store';
import type { AddGuestInput } from './input';

/** The waitlist and reservations. Names and numbers stay in the base's customer records. */

const g = t.guests;
/** A party still "waiting" after this long left without anybody saying so. */
const WAITS_HOURS = 24;

export interface GuestView {
  readonly guestId: string;
  readonly customerId: string;
  /** Null when the record has no name, or the customer was deleted. */
  readonly name: string | null;
  readonly deleted: boolean;
  readonly hasPhone: boolean;
  readonly guests: number;
  readonly note: string | null;
  readonly bookedFor: string | null;
  readonly arrivedAt: string | null;
  readonly tableIds: readonly string[];
  readonly outcome: t.Outcome | null;
}

/** The day in India: from its midnight to the next. */
function dayBounds(day: string): { from: Date; to: Date } {
  const from = new Date(`${day}T00:00:00+05:30`);
  return { from, to: new Date(from.getTime() + 86_400_000) };
}

async function views(
  tx: Tx,
  tenantId: string,
  rows: readonly (typeof g.$inferSelect)[],
): Promise<GuestView[]> {
  const customers = await getCustomers(tx, tenantId, [...new Set(rows.map((r) => r.customerId))]);
  const byId = new Map(customers.map((c) => [c.id, c]));
  return rows.map((row) => {
    const customer = byId.get(row.customerId);
    const deleted = customer === undefined || customer.deleted;
    return {
      guestId: row.id,
      customerId: row.customerId,
      name: deleted ? null : customer.name,
      deleted,
      hasPhone: !deleted && customer.hasPhone,
      guests: row.guests,
      note: deleted ? null : row.note,
      bookedFor: row.bookedFor?.toISOString() ?? null,
      arrivedAt: row.arrivedAt?.toISOString() ?? null,
      tableIds: row.tableIds,
      outcome: row.outcome,
    };
  });
}

/** A booking still open this long after its time is from last night, and may yet turn up. */
const LATE_HOURS = 6;
/** How far ahead the waitlist hears of bookings, to keep their tables back. */
const AHEAD_HOURS = 24;

/**
 * Who is waiting now, in turn, and the reservations of one day in order of their time. Today's list
 * also has last night's that are still open. `upcoming` is every open booking around now.
 */
export async function loadGuests(
  tx: Tx,
  { tenantId }: TenantSession,
  day: string,
  now: Date,
): Promise<{ waiting: GuestView[]; bookings: GuestView[]; upcoming: GuestView[] }> {
  const hours = (n: number) => new Date(now.getTime() + n * 3_600_000);
  const mine = eq(g.tenantId, tenantId);
  const waiting = await tx
    .select()
    .from(g)
    .where(
      and(mine, isNull(g.outcome), isNotNull(g.arrivedAt), gte(g.arrivedAt, hours(-WAITS_HOURS))),
    )
    .orderBy(asc(g.arrivedAt), asc(g.id))
    .limit(200);
  const { from, to } = dayBounds(day);
  const isToday = now >= from && now < to;
  const lastNight = isToday
    ? and(isNull(g.outcome), gte(g.bookedFor, hours(-LATE_HOURS)), lt(g.bookedFor, from))
    : undefined;
  const bookings = await tx
    .select()
    .from(g)
    .where(and(mine, or(and(gte(g.bookedFor, from), lt(g.bookedFor, to)), lastNight)))
    .orderBy(asc(g.bookedFor), asc(g.id))
    .limit(500);
  const upcoming = await tx
    .select()
    .from(g)
    .where(
      and(
        mine,
        isNull(g.outcome),
        gte(g.bookedFor, hours(-LATE_HOURS)),
        lt(g.bookedFor, hours(AHEAD_HOURS)),
      ),
    )
    .orderBy(asc(g.bookedFor), asc(g.id))
    .limit(500);
  return {
    waiting: await views(tx, tenantId, waiting),
    bookings: await views(tx, tenantId, bookings),
    upcoming: await views(tx, tenantId, upcoming),
  };
}

export async function addGuest(
  { tx, session, principal }: StaffDoing,
  input: AddGuestInput,
): Promise<{ guestId: string; customerId: string; existing: boolean }> {
  const { tenantId } = session;
  const { id, name, phone, tableIds } = input;
  if (tableIds.length > 0 && !(await areInUse(tx, session, tableIds))) refuse('table_gone');
  const { customer, existing } = await addCustomer(tx, principal, {
    id,
    name,
    ...(phone !== null ? { phone } : {}),
  });
  // They were saved by number only: now there is a name to call out.
  if (existing && customer.name === null) await nameCustomer(tx, principal, customer.id, name);
  // Deleting them empties the note here. Not while it is being written.
  await holdCustomer(tx, tenantId, customer.id);
  const added = await tx
    .insert(g)
    .values({
      tenantId,
      id,
      customerId: customer.id,
      guests: input.guests,
      note: input.note,
      bookedFor: input.bookedFor === null ? null : new Date(input.bookedFor),
      arrivedAt: input.bookedFor === null ? sql`now()` : null,
      tableIds,
    })
    .onConflictDoNothing()
    .returning({ id: g.id });
  if (added.length === 0) refuse('id_used');
  tellScreens(session, tablesManifest, id);
  return { guestId: id, customerId: customer.id, existing };
}

/** The entry, kept from anybody else until this is saved. */
async function lockGuest({ tx, session }: StaffDoing, guestId: string) {
  const [row] = await tx
    .select()
    .from(g)
    .where(and(eq(g.tenantId, session.tenantId), eq(g.id, guestId)))
    .for('update');
  if (row === undefined) refuse('not_found');
  return row;
}

async function change(
  { tx, session }: StaffDoing,
  guestId: string,
  set: Partial<Omit<typeof g.$inferInsert, 'tenantId' | 'id' | 'arrivedAt' | 'endedAt'>> & {
    arrivedAt?: ReturnType<typeof sql> | null;
    endedAt?: ReturnType<typeof sql> | null;
  },
): Promise<void> {
  await tx
    .update(g)
    .set(set)
    .where(and(eq(g.tenantId, session.tenantId), eq(g.id, guestId)));
  tellScreens(session, tablesManifest, guestId);
}

const staffIdOf = (principal: Principal) => (principal.kind === 'staff' ? principal.staffId : null);

/** A reservation's party is here and waits. Also for one that was marked as not coming. */
export async function arrive(doing: StaffDoing, guestId: string): Promise<void> {
  const row = await lockGuest(doing, guestId);
  if (row.outcome === null && row.arrivedAt !== null) return;
  if (row.outcome !== null && row.outcome !== 'no_show') refuse('already_dealt');
  await change(doing, guestId, {
    arrivedAt: sql`now()`,
    outcome: null,
    endedAt: null,
    endedBy: null,
  });
}

/** They left, never came or called it off. */
export async function closeGuest(
  doing: StaffDoing,
  guestId: string,
  as: 'left' | 'no_show' | 'cancelled',
): Promise<void> {
  const row = await lockGuest(doing, guestId);
  if (row.outcome === as) return;
  if (row.outcome !== null) refuse('already_dealt');
  // Whoever is here cannot be a no-show, and only whoever is here can leave.
  if ((as === 'left') !== (row.arrivedAt !== null) && as !== 'cancelled') refuse('already_dealt');
  await change(doing, guestId, {
    outcome: as,
    endedAt: sql`now()`,
    endedBy: staffIdOf(doing.principal),
  });
}

/**
 * Seats a party that waits or had reserved. Two people seating two parties at one table: the database
 * lets one have it. Two seating one party at two tables: the second waits for the entry and is told.
 */
export async function seatGuest(
  doing: StaffDoing,
  guestId: string,
  { id: sittingId, tableIds }: { id: string; tableIds: readonly string[] },
): Promise<void> {
  const row = await lockGuest(doing, guestId);
  if (row.outcome !== null) refuse('already_dealt');
  const { tx, session } = doing;
  if (!(await areInUse(tx, session, tableIds))) {
    if (await areInUse(tx, session, tableIds, 'with_practice')) refuse('practice_apart');
  }
  await seat(doing, { sittingId, tableIds, guests: row.guests });
  await change(doing, guestId, {
    outcome: 'seated',
    sittingId,
    ...(row.arrivedAt === null ? { arrivedAt: sql`now()` } : {}),
    endedAt: sql`now()`,
    endedBy: staffIdOf(doing.principal),
  });
}
