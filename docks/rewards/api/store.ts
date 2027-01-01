import type { TenantSession, Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import type { BillingCalls, BillSummary, OrdersCalls, PaymentsCalls } from '@flicker/schemas';
import type { Activity } from '@flicker/station/activity';
import { getCustomers, holdCustomer, type CustomerRef } from '@flicker/station/customers';
import { newPublicCode } from '@flicker/station/public';
import { AppError } from '@flicker/station';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { levelOf } from '../rules';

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
  /** Null for an owner who signed in by email, and for the server's own work. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
}
/** One that a person makes. */
export interface PersonAct extends Act {
  readonly log: (activity: Omit<Activity, 'approvedBy'>, approvedBy?: string) => Promise<void>;
}
export interface Others {
  readonly billing: BillingCalls;
  readonly payments: PaymentsCalls;
}
export type OrdersOnly = Pick<OrdersCalls, 'readOrder'>;

type Ask = Pick<Act, 'tx' | 'session'>;
export type PointRules = typeof t.pointRules.$inferSelect;
export type Member = typeof t.members.$inferSelect;
export type Visit = typeof t.visits.$inferSelect;
export type Lot = typeof t.lots.$inferSelect;

/** One at a time for the same thing, until this transaction ends. */
export const lock = ({ tx, session }: Ask, what: string) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`rewards:${session.tenantId}:${what}`}, 0))`,
  );

/** Undefined until the restaurant has set its points. */
export async function newestRules({ tx, session }: Ask): Promise<PointRules | undefined> {
  const r = t.pointRules;
  const [row] = await tx
    .select()
    .from(r)
    .where(eq(r.tenantId, session.tenantId))
    .orderBy(desc(r.createdAt), desc(r.id))
    .limit(1);
  return row;
}

export const shownRules = (r: PointRules) => ({
  rulesId: r.id,
  active: r.active,
  earnPaise: r.earnPaise,
  pointPaise: r.pointPaise,
  leastPoints: r.leastPoints,
  mostPercent: r.mostPercent,
  ends:
    r.ends === 'months'
      ? { kind: r.ends, months: r.endMonths ?? 0 }
      : r.ends === 'date'
        ? { kind: r.ends, date: r.endDate ?? '' }
        : { kind: r.ends },
  levels: r.levels,
});
export type ShownRules = ReturnType<typeof shownRules>;

// Guests

export type MemberRef =
  { readonly memberId: string } | { readonly code: string } | { readonly customerId: string };

export async function findMember(
  { tx, session }: Ask,
  ref: MemberRef,
): Promise<Member | undefined> {
  const m = t.members;
  const which =
    'memberId' in ref
      ? eq(m.id, ref.memberId)
      : 'code' in ref
        ? eq(m.code, ref.code)
        : eq(m.customerId, ref.customerId);
  const [row] = await tx
    .select()
    .from(m)
    .where(and(eq(m.tenantId, session.tenantId), which));
  return row;
}

/**
 * The guest, kept from every other change until this one is saved. The customer is held first, in the
 * order in which deleting them takes the same locks. Undefined when they are deleted or not there.
 */
export async function lockMember(act: Ask, ref: MemberRef): Promise<Member | undefined> {
  const { tx, session } = act;
  const found = await findMember(act, ref);
  if (found === undefined) return undefined;
  try {
    await holdCustomer(tx, session.tenantId, found.customerId);
  } catch (err) {
    if (err instanceof AppError && err.code === 'NOT_FOUND') return undefined;
    throw err;
  }
  const m = t.members;
  const [locked] = await tx
    .select()
    .from(m)
    .where(and(eq(m.tenantId, session.tenantId), eq(m.id, found.id)))
    .for('update');
  return locked;
}

/** The guest of this customer, who joins with the first thing that is noted for them. */
export async function joinAndLock(act: Act, customerId: string): Promise<Member> {
  const { tx, session, staffId, deviceId } = act;
  const { tenantId } = session;
  // Refuses a customer who is deleted, or of another restaurant.
  await holdCustomer(tx, tenantId, customerId);
  await tx
    .insert(t.members)
    .values({
      tenantId,
      id: crypto.randomUUID(),
      customerId,
      code: newPublicCode(),
      staffId,
      deviceId,
    })
    .onConflictDoNothing();
  const member = await lockMember(act, { customerId });
  if (member === undefined) throw new AppError('NOT_FOUND');
  return member;
}

// Points

export interface OpenLot {
  readonly id: string;
  readonly lastDay: string | null;
  readonly left: number;
}

/**
 * What is left of each lot of these guests, those that end first in front. Ended points are left out.
 * Below zero is what a guest owes, which never ends.
 */
export async function openLots(
  { tx, session }: Ask,
  memberIds: readonly string[],
  at: Date,
): Promise<Map<string, OpenLot[]>> {
  const found = new Map<string, OpenLot[]>(memberIds.map((id) => [id, []]));
  if (memberIds.length === 0) return found;
  const { rows } = await tx.execute<{
    id: string;
    member_id: string;
    last_day: string | null;
    points: number;
  }>(sql`
    SELECT l.id, l.member_id, l.last_day::text, sum(m.points)::int AS points
      FROM dk_rewards_lots l
      JOIN dk_rewards_moves m ON m.tenant_id = l.tenant_id AND m.lot_id = l.id
     WHERE l.tenant_id = ${session.tenantId}
       AND l.member_id = ANY(${`{${memberIds.join(',')}}`}::uuid[])
     GROUP BY l.tenant_id, l.id, l.member_id, l.last_day, l.created_at
    HAVING sum(m.points) < 0
        OR (sum(m.points) > 0 AND (l.last_day IS NULL OR l.last_day >= ${businessDate(at)}))
     ORDER BY l.last_day NULLS LAST, l.created_at, l.id`);
  for (const r of rows) {
    found.get(r.member_id)?.push({ id: r.id, lastDay: r.last_day, left: r.points });
  }
  return found;
}

export const pointsIn = (lots: readonly OpenLot[]): number =>
  lots.reduce((sum, l) => sum + l.left, 0);

/** What each earned with their bills in the last year, less what was taken back. It sets the level. */
export async function earnedInYear(
  { tx, session }: Ask,
  memberIds: readonly string[],
  at: Date,
): Promise<Map<string, number>> {
  if (memberIds.length === 0) return new Map();
  const { rows } = await tx.execute<{ id: string; points: number }>(sql`
    SELECT l.member_id AS id, sum(m.points)::int AS points
      FROM dk_rewards_lots l
      JOIN dk_rewards_moves m ON m.tenant_id = l.tenant_id AND m.visit_id = l.visit_id
     WHERE l.tenant_id = ${session.tenantId}
       AND l.member_id = ANY(${`{${memberIds.join(',')}}`}::uuid[])
       AND l.earned_at > ${at.toISOString()}::timestamptz - interval '1 year'
     GROUP BY l.member_id`);
  return new Map(rows.map((r) => [r.id, r.points]));
}

/** Visits that count, for each of these guests. `without` leaves out one bill, which is being made. */
export async function countVisits(
  { tx, session }: Ask,
  memberIds: readonly string[],
  without: string | null = null,
): Promise<Map<string, number>> {
  if (memberIds.length === 0) return new Map();
  const { rows } = await tx.execute<{ id: string; count: number }>(sql`
    SELECT v.member_id AS id, count(*)::int AS count
      FROM dk_rewards_visits v
     WHERE v.tenant_id = ${session.tenantId}
       AND v.member_id = ANY(${`{${memberIds.join(',')}}`}::uuid[])
       AND (${without}::uuid IS NULL OR v.group_id IS DISTINCT FROM ${without}::uuid)
       AND NOT EXISTS (SELECT 1 FROM dk_rewards_visit_ends e
             WHERE e.tenant_id = v.tenant_id AND e.visit_id = v.id)
     GROUP BY v.member_id`);
  return new Map(rows.map((r) => [r.id, r.count]));
}

// Prepaid credit

/** What each of these guests has paid ahead and not used. */
export async function creditOf(
  { tx, session }: Ask,
  memberIds: readonly string[],
): Promise<Map<string, number>> {
  const found = new Map<string, number>(memberIds.map((id) => [id, 0]));
  if (memberIds.length === 0) return found;
  const k = t.credit;
  const rows = await tx
    .select({
      memberId: k.memberId,
      paise: sql<number>`sum(${k.amountPaise})::float8`.mapWith(Number),
    })
    .from(k)
    .where(and(eq(k.tenantId, session.tenantId), inArray(k.memberId, [...memberIds])))
    .groupBy(k.memberId);
  for (const row of rows) found.set(row.memberId, row.paise);
  return found;
}

// How staff see a guest

export interface MemberView {
  readonly memberId: string;
  readonly customerId: string;
  readonly name: string | null;
  readonly deleted: boolean;
  /** Below zero: they used points that were taken back since. */
  readonly points: number;
  readonly worthPaise: number;
  /** The points that end first. */
  readonly ending: { readonly points: number; readonly lastDay: string } | null;
  /** The name of their level, or null for the one everybody starts at. */
  readonly level: string | null;
  readonly visits: number;
  /** Money that they paid ahead. */
  readonly creditPaise: number;
}

/** The points that are gone first, with the day. */
export function endingFirst(lots: readonly OpenLot[]): MemberView['ending'] {
  const day = lots.find((l) => l.left > 0 && l.lastDay !== null)?.lastDay ?? null;
  if (day === null) return null;
  const points = lots.filter((l) => l.left > 0 && l.lastDay === day);
  return { points: Math.min(pointsIn(points), Math.max(pointsIn(lots), 0)), lastDay: day };
}

/** Check `customers.use` on the address: these have names. */
export async function viewMembers(
  act: Ask,
  members: readonly Member[],
  at: Date,
): Promise<MemberView[]> {
  const { tx, session } = act;
  if (members.length === 0) return [];
  const ids = members.map((m) => m.id);
  const rules = await newestRules(act);
  const lots = await openLots(act, ids, at);
  const earned = await earnedInYear(act, ids, at);
  const visits = await countVisits(act, ids);
  const credit = await creditOf(act, ids);
  const people = new Map<string, CustomerRef>(
    (
      await getCustomers(
        tx,
        session.tenantId,
        members.map((m) => m.customerId),
      )
    ).map((p) => [p.id, p]),
  );
  return members.map((m) => {
    const person = people.get(m.customerId);
    const open = lots.get(m.id) ?? [];
    const points = pointsIn(open);
    return {
      memberId: m.id,
      customerId: m.customerId,
      name: person?.name ?? null,
      deleted: person?.deleted ?? true,
      points,
      worthPaise: Math.max(points, 0) * (rules?.pointPaise ?? 0),
      ending: endingFirst(open),
      level: levelOf(rules?.levels ?? [], earned.get(m.id) ?? 0)?.name ?? null,
      visits: visits.get(m.id) ?? 0,
      creditPaise: credit.get(m.id) ?? 0,
    };
  });
}

// Bills

/** The first bill of a row of corrections. Everything noted for any of them belongs to it. */
export const groupIdOf = (billId: string, replaces: readonly string[]): string =>
  replaces.at(-1) ?? billId;

/** A bill that was corrected, or made twice without internet, leads to the one that counts. */
const MAX_STEPS = 100;
export async function billThatCounts(
  billing: BillingCalls,
  billId: string,
): Promise<BillSummary | undefined> {
  let bill: BillSummary | undefined;
  let next: string | null = billId;
  for (let i = 0; next !== null && i < MAX_STEPS; i += 1) {
    const answer = await billing.readBill({ billId: next });
    if (!answer.ok) {
      if (answer.refusal.reason === 'not_found') return bill;
      refuse('bills_unavailable');
    }
    bill = answer.value;
    next = bill.replacedBy;
  }
  return bill;
}

/** Visits that have not ended, for these bills or ids. */
export async function openVisits(
  { tx, session }: Ask,
  by: { readonly groupId: string } | { readonly visitId: string },
): Promise<Visit[]> {
  const [v, e] = [t.visits, t.visitEnds];
  const rows = await tx
    .select({ visit: v, ended: e.id })
    .from(v)
    .leftJoin(e, and(eq(e.tenantId, v.tenantId), eq(e.visitId, v.id)))
    .where(
      and(
        eq(v.tenantId, session.tenantId),
        'groupId' in by ? eq(v.groupId, by.groupId) : eq(v.id, by.visitId),
      ),
    );
  return rows.flatMap((r) => (r.ended === null ? [r.visit] : []));
}

export type Use = typeof t.uses.$inferSelect;
/** Offers that are on these bills, and were not taken off again. */
export async function openUses(
  { tx, session }: Ask,
  by: { readonly groupIds: readonly string[] } | { readonly visitId: string },
): Promise<Use[]> {
  const [u, e] = [t.uses, t.useEnds];
  const rows = await tx
    .select({ use: u, ended: e.id })
    .from(u)
    .leftJoin(e, and(eq(e.tenantId, u.tenantId), eq(e.useId, u.id)))
    .where(
      and(
        eq(u.tenantId, session.tenantId),
        'visitId' in by ? eq(u.visitId, by.visitId) : inArray(u.groupId, [...by.groupIds]),
      ),
    );
  return rows.flatMap((r) => (r.ended === null ? [r.use] : []));
}
