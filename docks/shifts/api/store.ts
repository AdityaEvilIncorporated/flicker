import { data, type TenantSession, type Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import type { BarCalls, PaymentsCalls } from '@flicker/schemas';
import type { recordActivity } from '@flicker/station/activity';
import type { ApprovalAction } from '@flicker/station/staff';
import { and, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import * as t from '../db/schema';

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

type Activity = Parameters<typeof recordActivity>[2];

/** What reading the cash of guests takes. */
export interface Work {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly payments: PaymentsCalls;
  readonly bar: BarCalls;
}

/** Who does something, when and with which id. Everything goes through its `tx`. */
export interface Act extends Work {
  /** The request's record id, or the id of the record made without internet. */
  readonly changeId: string;
  readonly at: Date;
  /** Null for an owner signed in by email. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
  /** May look after any drawer, and not only the one at this device. */
  readonly isManager: boolean;
  readonly offline: boolean;
  /** Gives who allowed it, or refuses. */
  readonly approve: (about: {
    readonly action: ApprovalAction;
    readonly recordId: string;
    readonly amountPaise: number;
    readonly approvalId: string | null;
  }) => Promise<string | null>;
  readonly log: (
    activity: Omit<Activity, 'approvedBy'>,
    approvedBy: string | null,
  ) => Promise<void>;
}

export const indiaDay = (at: Date): string => businessDate(at);

/** To the microsecond, as Postgres keeps it. */
const exactly = (time: SQL) =>
  sql<string>`to_char(${time} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Whoever changes the cash of a restaurant takes turns. Undefined before the first shift. */
export async function lockAccount({ tx, session }: Pick<Work, 'tx' | 'session'>) {
  const a = t.accounts;
  const [found] = await tx
    .select({
      countingSince: a.countingSince,
      readUntil: exactly(sql`${a.readUntil}`),
      barReadUntil: exactly(sql`coalesce(${a.barReadUntil}, ${a.countingSince})`),
    })
    .from(a)
    .where(eq(a.tenantId, session.tenantId))
    .for('update');
  return found;
}

export type Shift = typeof t.shifts.$inferSelect;
export type Move = typeof t.moves.$inferSelect;
export type Handover = typeof t.handovers.$inferSelect;

export async function findShift(
  tx: Tx,
  { tenantId }: TenantSession,
  id: string,
): Promise<Shift | undefined> {
  const s = t.shifts;
  const [found] = await tx
    .select()
    .from(s)
    .where(and(eq(s.tenantId, tenantId), eq(s.id, id)));
  return found;
}

export async function openShiftAt(
  tx: Tx,
  { tenantId }: TenantSession,
  deviceId: string,
): Promise<Shift | undefined> {
  const s = t.shifts;
  const [found] = await tx
    .select()
    .from(s)
    .where(and(eq(s.tenantId, tenantId), eq(s.deviceId, deviceId), isNull(s.closedAt)));
  return found;
}

/** The newest closed shift, of one counter or of all. */
export async function lastClosed(tx: Tx, { tenantId }: TenantSession, deviceId?: string) {
  const s = t.shifts;
  const [found] = await tx
    .select()
    .from(s)
    .where(
      and(
        eq(s.tenantId, tenantId),
        sql`${s.closedAt} IS NOT NULL`,
        deviceId === undefined ? undefined : eq(s.deviceId, deviceId),
      ),
    )
    .orderBy(desc(s.closedAt))
    .limit(1);
  return found;
}

export async function findDevice(tx: Tx, { tenantId }: TenantSession, deviceId: string) {
  const d = data.devices;
  const [found] = await tx
    .select({ name: d.name, outletId: d.outletId })
    .from(d)
    .where(and(eq(d.tenantId, tenantId), eq(d.id, deviceId)));
  return found;
}

export async function namesOf(
  tx: Tx,
  { tenantId }: TenantSession,
  ids: readonly (string | null)[],
): Promise<Record<string, string>> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  if (wanted.length === 0) return {};
  const s = data.staff;
  const people = await tx
    .select({ id: s.id, name: s.name })
    .from(s)
    .where(and(eq(s.tenantId, tenantId), inArray(s.id, wanted)));
  return Object.fromEntries(people.map((p) => [p.id, p.name]));
}
