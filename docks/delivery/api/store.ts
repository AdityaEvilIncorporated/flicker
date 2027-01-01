import { data, type TenantSession, type Tx } from '@flicker/db';
import type { recordActivity } from '@flicker/station/activity';
import type { Principal } from '@flicker/station/staff';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { mayFollow, type Step } from '../rules';

/** Why nothing was saved. Throwing undoes the transaction. */
export type Refusal = { readonly reason: string } & Readonly<Record<string, unknown>>;
export class Refused extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super('The change was refused');
    this.name = 'Refused';
    this.refusal = refusal;
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

export interface Place {
  readonly tx: Tx;
  readonly session: TenantSession;
}
/** Who does something, when and with which id. Everything goes through its `tx`. */
export interface Act extends Place {
  /** The request's record id, or the id of the record made without internet. */
  readonly changeId: string;
  readonly at: Date;
  /** Null for an owner signed in by email, and for what an order did. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
  readonly offline: boolean;
  readonly log: (
    activity: Omit<Parameters<typeof recordActivity>[2], 'approvedBy'>,
  ) => Promise<void>;
}
/** With the person, for what the base checks itself. */
export type PersonAct = Act & { readonly principal: Principal };

/** Changes of a restaurant's deliveries take turns, so that cash is never counted twice. */
export const lockDeliveries = ({ tx, session }: Place) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`delivery:${session.tenantId}`}, 0))`,
  );

export type Delivery = typeof t.deliveries.$inferSelect;
export type Line = typeof t.lines.$inferSelect;
export type StepRow = typeof t.steps.$inferSelect;
const d = t.deliveries;

export async function findDelivery(
  { tx, session }: Place,
  id: string,
): Promise<Delivery | undefined> {
  const [row] = await tx
    .select()
    .from(d)
    .where(and(eq(d.tenantId, session.tenantId), eq(d.id, id)));
  return row;
}
export const deliveryOf = async (place: Place, id: string): Promise<Delivery> =>
  (await findDelivery(place, id)) ?? refuse('not_found');

export async function linesOf(
  { tx, session }: Place,
  ids: readonly string[],
): Promise<Map<string, Line[]>> {
  if (ids.length === 0) return new Map();
  const l = t.lines;
  const rows = await tx
    .select()
    .from(l)
    .where(and(eq(l.tenantId, session.tenantId), inArray(l.deliveryId, [...ids])))
    .orderBy(asc(l.position), asc(l.id));
  return Map.groupBy(rows, (one) => one.deliveryId);
}

export async function stepsOf({ tx, session }: Place, id: string): Promise<StepRow[]> {
  const s = t.steps;
  return tx
    .select()
    .from(s)
    .where(and(eq(s.tenantId, session.tenantId), eq(s.deliveryId, id)))
    .orderBy(asc(s.createdAt), asc(s.id));
}

/** The step that this very request or record saved before. */
export async function stepOfChange({ tx, session, changeId }: Act): Promise<StepRow | undefined> {
  const s = t.steps;
  const [row] = await tx
    .select()
    .from(s)
    .where(and(eq(s.tenantId, session.tenantId), eq(s.id, changeId)));
  return row;
}

/** Adds a step. The database moves the delivery along with it. Take `lockDeliveries` first. */
export async function addStep(
  act: Act,
  delivery: Delivery,
  step: Step,
  more: Partial<Pick<StepRow, 'riderStaffId' | 'cashPaise' | 'reason' | 'undoes'>> = {},
): Promise<void> {
  if (!mayFollow(delivery.stage, step)) refuse('moved_on', { stage: delivery.stage });
  await act.tx.insert(t.steps).values({
    ...{ tenantId: act.session.tenantId, id: act.changeId, deliveryId: delivery.id, step },
    ...{ byStaffId: act.staffId, deviceId: act.deviceId, madeOffline: act.offline, at: act.at },
    ...more,
  });
}

/** Names of staff, also of those who have left. */
export async function namesOf(
  { tx, session }: Place,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((one) => one !== null))];
  if (wanted.length === 0) return new Map();
  const s = data.staff;
  const rows = await tx
    .select({ id: s.id, name: s.name })
    .from(s)
    .where(and(eq(s.tenantId, session.tenantId), inArray(s.id, wanted)));
  return new Map(rows.map((one) => [one.id, one.name]));
}
