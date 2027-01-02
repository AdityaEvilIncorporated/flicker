import type { TenantSession, Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { AppError } from '@flicker/station';
import type { RewardsCalls } from '@flicker/schemas';
import type { Activity } from '@flicker/station/activity';
import { getCustomers, holdCustomer, type CustomerRef } from '@flicker/station/customers';
import { newPublicCode } from '@flicker/station/public';
import type { Principal } from '@flicker/station/staff';
import { and, desc, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { FIRST_RULES } from '../rules';

/** Leaves the transaction, so that a refused change keeps nothing. */
export class Refused extends Error {
  constructor(readonly refusal: Readonly<Record<string, unknown>> & { readonly reason: string }) {
    super('The change was refused');
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

/** One change, in one transaction. */
export interface Act {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly at: Date;
  /** Null for an owner who signed in by email, for a guest, and for the server's own work. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
}
/** Rewards, in the same transaction. It makes the code of each gift, and may be off. */
export interface Giving {
  readonly rewards: Pick<RewardsCalls, 'giveGift' | 'endGift' | 'canGive'>;
}
/** One that somebody who is signed in makes. */
export interface PersonAct extends Act, Giving {
  readonly principal: Principal;
  readonly log: (activity: Omit<Activity, 'approvedBy'>) => Promise<void>;
}
export type Ask = Pick<Act, 'tx' | 'session'>;
export type Guest = typeof t.guests.$inferSelect;
export type Message = typeof t.messages.$inferSelect;
export type Template = typeof t.templates.$inferSelect;
export type Rules = Pick<
  typeof t.rules.$inferSelect,
  'way' | 'mostMessages' | 'fromMinute' | 'toMinute' | 'reviewUrl'
>;

// How and what

export async function newestRules({ tx, session }: Ask): Promise<Rules> {
  const r = t.rules;
  const [row] = await tx
    .select()
    .from(r)
    .where(eq(r.tenantId, session.tenantId))
    .orderBy(desc(r.createdAt), desc(r.id))
    .limit(1);
  if (row === undefined) return FIRST_RULES;
  const { way, mostMessages, fromMinute, toMinute, reviewUrl } = row;
  return { way, mostMessages, fromMinute, toMinute, reviewUrl };
}

/** The newest of each kind, also those that are switched off. */
export async function newestTemplates({ tx, session }: Ask): Promise<Template[]> {
  const m = t.templates;
  return tx
    .selectDistinctOn([m.kind])
    .from(m)
    .where(eq(m.tenantId, session.tenantId))
    .orderBy(m.kind, desc(m.createdAt), desc(m.id));
}

// Guests

export type GuestRef =
  { readonly guestId: string } | { readonly code: string } | { readonly customerId: string };

export async function findGuest({ tx, session }: Ask, ref: GuestRef): Promise<Guest | undefined> {
  const g = t.guests;
  const which =
    'guestId' in ref
      ? eq(g.id, ref.guestId)
      : 'code' in ref
        ? eq(g.code, ref.code)
        : eq(g.customerId, ref.customerId);
  const [row] = await tx
    .select()
    .from(g)
    .where(and(eq(g.tenantId, session.tenantId), which));
  return row;
}

/**
 * The guest, kept from every other change until this one is saved. The customer is held first, which
 * also keeps their yes or no to messages as it is. Undefined when they are deleted or not there.
 */
export async function lockGuest(act: Ask, ref: GuestRef): Promise<Guest | undefined> {
  const { tx, session } = act;
  const found = await findGuest(act, ref);
  if (found === undefined) return undefined;
  try {
    await holdCustomer(tx, session.tenantId, found.customerId);
  } catch (err) {
    if (err instanceof AppError && err.code === 'NOT_FOUND') return undefined;
    throw err;
  }
  const g = t.guests;
  const [locked] = await tx
    .select()
    .from(g)
    .where(and(eq(g.tenantId, session.tenantId), eq(g.id, found.id)))
    .for('update');
  return locked;
}

/** The guest of this customer, who joins with the first thing that is noted for them. */
export async function joinAndLock(act: Act, customerId: string): Promise<Guest> {
  const { tx, session, staffId, deviceId } = act;
  const { tenantId } = session;
  // Refuses a customer who is deleted, or of another restaurant.
  await holdCustomer(tx, tenantId, customerId);
  await tx
    .insert(t.guests)
    .values({
      tenantId,
      id: crypto.randomUUID(),
      customerId,
      code: newPublicCode(),
      staffId,
      deviceId,
    })
    .onConflictDoNothing();
  const guest = await lockGuest(act, { customerId });
  if (guest === undefined) throw new AppError('NOT_FOUND');
  return guest;
}

/** The base's record of this guest: the name, and whether they agreed. */
export async function personOf({ tx, session }: Ask, guest: Guest): Promise<CustomerRef> {
  const [person] = await getCustomers(tx, session.tenantId, [guest.customerId]);
  if (person === undefined) throw new AppError('NOT_FOUND');
  return person;
}

export interface GuestView {
  readonly guestId: string;
  readonly customerId: string;
  readonly name: string | null;
  readonly deleted: boolean;
  readonly hasPhone: boolean;
  /** `never`: nobody asked them. */
  readonly messages: 'yes' | 'no' | 'never';
  readonly birthday: string | null;
  readonly lastVisitAt: string | null;
}

export async function viewGuests(act: Ask, rows: readonly Guest[]): Promise<GuestView[]> {
  if (rows.length === 0) return [];
  const { tx, session } = act;
  const people = new Map(
    (
      await getCustomers(
        tx,
        session.tenantId,
        rows.map((r) => r.customerId),
      )
    ).map((p) => [p.id, p]),
  );
  const { rows: last } = await tx.execute<{ id: string; at: string }>(sql`
    SELECT v.guest_id AS id, to_json(max(v.visited_at)) #>> '{}' AS at FROM dk_follow_ups_visits v
     WHERE v.tenant_id = ${session.tenantId} AND v.ended_at IS NULL
       AND v.guest_id = ANY(${`{${rows.map((r) => r.id).join(',')}}`}::uuid[])
     GROUP BY v.guest_id`);
  const lastAt = new Map(last.map((l) => [l.id, new Date(l.at).toISOString()]));
  return rows.map((row) => {
    const person = people.get(row.customerId);
    return {
      guestId: row.id,
      customerId: row.customerId,
      name: person?.name ?? null,
      deleted: person?.deleted ?? true,
      hasPhone: person?.hasPhone ?? false,
      messages:
        person?.messages.agreed === true
          ? 'yes'
          : (person?.messages.since ?? null) === null
            ? 'never'
            : 'no',
      birthday: row.birthday,
      lastVisitAt: lastAt.get(row.id) ?? null,
    };
  });
}

// Visits

/** Notes that the guest was here. The same id again changes nothing. */
export async function noteVisit(
  act: Act,
  guest: Guest,
  visit: { readonly id: string; readonly source: t.VisitSource; readonly visitedAt: Date },
): Promise<{ repeat: boolean }> {
  const { tx, session, staffId, deviceId } = act;
  const { tenantId } = session;
  const added = await tx
    .insert(t.visits)
    .values({
      ...{ tenantId, guestId: guest.id, staffId, deviceId, ...visit },
      day: businessDate(visit.visitedAt),
    })
    .onConflictDoNothing()
    .returning({ id: t.visits.id });
  if (added.length > 0) return { repeat: false };
  const v = t.visits;
  const [earlier] = await tx
    .select()
    .from(v)
    .where(and(eq(v.tenantId, tenantId), eq(v.id, visit.id)));
  if (earlier?.guestId !== guest.id) refuse('id_used');
  return { repeat: true };
}

/** What an answer or a stop is put down to: the last message, if it was not long ago. */
export async function lastMessage(act: Act, guestId: string, days: number): Promise<string | null> {
  const { rows } = await act.tx.execute<{ id: string }>(sql`
    SELECT m.id FROM dk_follow_ups_messages m
     WHERE m.tenant_id = ${act.session.tenantId} AND m.guest_id = ${guestId}
       AND m.state IN ('open', 'sent')
       AND m.begun_at > ${act.at.toISOString()}::timestamptz - make_interval(days => ${days})
     ORDER BY m.begun_at DESC, m.id DESC LIMIT 1`);
  return rows[0]?.id ?? null;
}
