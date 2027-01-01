import type { TenantSession, Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import type { PaymentsCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import type { Activity } from '@flicker/station/activity';
import { getCustomers, type CustomerRef } from '@flicker/station/customers';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import * as t from '../db/schema';
import { stateOf, type Counted, type EndReason, type Paid, type State, type Time } from '../rules';

/** Leaves the transaction, so that a refused change keeps nothing. */
export class Refused extends Error {
  constructor(readonly refusal: Readonly<Record<string, unknown>> & { readonly reason: string }) {
    super('The change was refused');
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

export interface Place {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly at: Date;
}
/** One change, by whoever makes it, in one transaction. */
export interface Act extends Place {
  /** Null for an owner who signed in by email. The activity log then says who. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
  readonly payments: PaymentsCalls;
  readonly log: (activity: Omit<Activity, 'approvedBy'>, approvedBy?: string) => Promise<void>;
  /** Lets through who may do this alone, else spends a manager's PIN given for this one record. */
  readonly approve: (
    approvalId: string | null,
    recordId: string,
    amountPaise?: number,
  ) => Promise<string | undefined>;
}

export type Guest = typeof t.guests.$inferSelect;

/** A sold plan with what is left of it. */
export interface Pass extends Counted {
  readonly id: string;
  readonly guestId: string;
  readonly planId: string;
  readonly name: string;
  readonly meals: number;
  readonly times: readonly Time[];
  readonly days: number;
  readonly pricePaise: number;
  readonly paidHow: Paid;
  readonly soldAt: string;
  readonly state: State;
  /** Since this day it is paused. */
  readonly pausedFrom: string | null;
  readonly remindedAt: string | null;
  readonly end: {
    readonly at: string;
    readonly reason: EndReason;
    readonly refundPaise: number;
    readonly refundHow: Paid | null;
  } | null;
}

type Row = Omit<Pass, 'state' | 'ended' | 'end' | 'pricePaise'> & {
  pricePaise: string;
  endedAt: string | null;
  endReason: EndReason | null;
  refundPaise: string | null;
  refundHow: Paid | null;
};

/**
 * The one place where meals left and last days are counted: meals paid, less those used and not taken
 * back, and the days of the plan with the days it was paused. `where` may use `p` for the sold plan,
 * and `having` the counted columns.
 */
export async function findPasses(
  { tx, session, at }: Place,
  where: SQL,
  { having = sql`true`, limit }: { having?: SQL; limit?: number } = {},
): Promise<Pass[]> {
  const today = businessDate(at);
  const iso = (column: SQL) =>
    sql`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const { rows } = await tx.execute<Row & Record<string, unknown>>(sql`
    SELECT * FROM (
      SELECT p.id, p.guest_id AS "guestId", p.plan_id AS "planId", p.name, p.meals, p.times, p.days,
             p.price_paise AS "pricePaise", p.paid_how AS "paidHow",
             ${iso(sql`p.sold_at`)} AS "soldAt", p.first_day::text AS "firstDay",
             (p.first_day + p.days - 1 + w.paused_days)::text AS "lastDay",
             w.paused, w.paused_from::text AS "pausedFrom",
             (p.meals - (SELECT count(*) FROM dk_meal_plans_meals m
                WHERE m.tenant_id = p.tenant_id AND m.pass_id = p.id
                  AND NOT EXISTS (SELECT 1 FROM dk_meal_plans_taken_back b
                    WHERE b.tenant_id = m.tenant_id AND b.id = m.id)))::int AS "left",
             (SELECT ${iso(sql`max(r.at)`)} FROM dk_meal_plans_reminders r
               WHERE r.tenant_id = p.tenant_id AND r.pass_id = p.id) AS "remindedAt",
             ${iso(sql`e.at`)} AS "endedAt", e.reason AS "endReason",
             e.refund_paise AS "refundPaise", e.refund_how AS "refundHow"
        FROM dk_meal_plans_passes p
        LEFT JOIN dk_meal_plans_ends e ON e.tenant_id = p.tenant_id AND e.id = p.id
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(greatest(coalesce(g.day, ${today}::date) - z.from_day, 0)), 0)::int
                   AS paused_days,
                 coalesce(bool_or(g.id IS NULL), false) AS paused,
                 max(z.from_day) FILTER (WHERE g.id IS NULL) AS paused_from
            FROM dk_meal_plans_pauses z
            LEFT JOIN dk_meal_plans_resumes g ON g.tenant_id = z.tenant_id AND g.id = z.id
           WHERE z.tenant_id = p.tenant_id AND z.pass_id = p.id) w
       WHERE p.tenant_id = ${session.tenantId} AND ${where}) c
     WHERE ${having}
     ORDER BY c."endedAt" IS NOT NULL, c."lastDay", c."soldAt", c.id
     LIMIT ${limit ?? null}`);
  return rows.map(({ endedAt, endReason, refundPaise, refundHow, pricePaise, ...rest }) => {
    const counted = { ...rest, ended: endedAt !== null };
    return {
      ...counted,
      pricePaise: Number(pricePaise),
      state: stateOf(counted, today),
      end:
        endedAt === null || endReason === null
          ? null
          : { at: endedAt, reason: endReason, refundPaise: Number(refundPaise), refundHow },
    };
  });
}

export const idIn = (column: SQL, ids: readonly string[]): SQL =>
  sql`${column} = ANY(${`{${ids.join(',')}}`}::uuid[])`;

export async function findGuest(
  { tx, session }: Pick<Place, 'tx' | 'session'>,
  ref: { readonly id: string } | { readonly code: string } | { readonly customerId: string },
): Promise<Guest | undefined> {
  const g = t.guests;
  const is =
    'id' in ref
      ? eq(g.id, ref.id)
      : 'code' in ref
        ? eq(g.code, ref.code)
        : eq(g.customerId, ref.customerId);
  const [row] = await tx
    .select()
    .from(g)
    .where(and(eq(g.tenantId, session.tenantId), is));
  return row;
}

/**
 * The guest, kept from every other change to their plans until this one is saved. That is what makes a
 * meal count once. Nothing new for a deleted customer, but what they paid can still be given back.
 */
export async function lockGuest(
  { tx, session }: Act,
  id: string,
  { deleted = false }: { readonly deleted?: boolean } = {},
): Promise<Guest> {
  // A lock by name: no row of a guest may be changed, so the app has no right to lock one either.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`meal-plans:${session.tenantId}:${id}`}, 0))`,
  );
  const row = await findGuest({ tx, session }, { id });
  if (row === undefined) throw new AppError('NOT_FOUND');
  const [person] = await getCustomers(tx, session.tenantId, [row.customerId]);
  if (!deleted && (person === undefined || person.deleted)) throw new AppError('NOT_FOUND');
  return row;
}

/** A sold plan, with its guest locked. */
export async function lockPass(
  act: Act,
  id: string,
  options?: { readonly deleted?: boolean },
): Promise<Pass> {
  const p = t.passes;
  const [found] = await act.tx
    .select({ guestId: p.guestId })
    .from(p)
    .where(and(eq(p.tenantId, act.session.tenantId), eq(p.id, id)));
  if (found === undefined) throw new AppError('NOT_FOUND');
  await lockGuest(act, found.guestId, options);
  // Counted only now: whoever had the lock before may have changed it.
  const [pass] = await findPasses(act, sql`p.id = ${id}`);
  if (pass === undefined) throw new AppError('NOT_FOUND');
  return pass;
}

export interface GuestView {
  readonly guestId: string;
  readonly customerId: string;
  readonly name: string | null;
  readonly hasPhone: boolean;
  readonly deleted: boolean;
  /** They said yes to messages. */
  readonly agreed: boolean;
  /** Those that can still be used, the one that ends first at the top. Then the others. */
  readonly passes: readonly Pass[];
}

/** Guests as staff see them. Check `customers.use` on the address: these have names. */
export async function viewGuests(place: Place, guests: readonly Guest[]): Promise<GuestView[]> {
  if (guests.length === 0) return [];
  const people = new Map<string, CustomerRef>(
    (
      await getCustomers(
        place.tx,
        place.session.tenantId,
        guests.map((one) => one.customerId),
      )
    ).map((one) => [one.id, one]),
  );
  const ids = guests.map((one) => one.id);
  const passes = Map.groupBy(
    await findPasses(place, idIn(sql`p.guest_id`, ids)),
    (one) => one.guestId,
  );
  const open = (one: Pass) => ['running', 'paused', 'waiting'].includes(one.state);
  return guests.map(({ id, customerId }) => {
    const person = people.get(customerId);
    const all = passes.get(id) ?? [];
    return {
      guestId: id,
      customerId,
      name: person?.name ?? null,
      hasPhone: person?.hasPhone ?? false,
      deleted: person?.deleted ?? true,
      agreed: person?.messages.agreed ?? false,
      passes: [...all.filter(open), ...all.filter((one) => !open(one)).reverse()],
    };
  });
}

/** What is on offer, and what was. */
export async function listPlans({ tx, session }: Place) {
  const p = t.plans;
  const rows = await tx
    .select()
    .from(p)
    .where(eq(p.tenantId, session.tenantId))
    .orderBy(desc(p.active), p.createdAt, p.id);
  return rows.map(({ id, name, meals, times, days, pricePaise, active }) => ({
    ...{ id, name, meals, times, days, pricePaise, active },
  }));
}
