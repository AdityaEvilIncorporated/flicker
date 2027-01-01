import { data, type TenantSession, type Tx } from '@flicker/db';
import type { recordActivity } from '@flicker/station/activity';
import type { StaffRole } from '@flicker/station/staff';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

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

/** Who does something, when and with which id. Everything goes through its `tx`. */
export interface Act {
  readonly tx: Tx;
  readonly session: TenantSession;
  /** The request's record id, or the id of the record made without internet. */
  readonly changeId: string;
  readonly at: Date;
  /** Null for an owner signed in by email. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
  readonly offline: boolean;
  /** False while the feature is read-only: what is open may end, and nothing begins. */
  readonly mayBegin: boolean;
  readonly log: (
    activity: Omit<Parameters<typeof recordActivity>[2], 'approvedBy'>,
  ) => Promise<void>;
}

/** Changes of a restaurant's staff records take turns. */
export const lockStaff = ({ tx, session }: Pick<Act, 'tx' | 'session'>) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`staff-records:${session.tenantId}`}, 0))`,
  );

export interface Person {
  readonly id: string;
  readonly name: string;
  readonly role: StaffRole;
  readonly active: boolean;
}

/** Everybody, by name, or those with these ids. Who has left is there too: old records name them. */
export async function people(
  tx: Tx,
  { tenantId }: TenantSession,
  ids?: readonly (string | null)[],
): Promise<Person[]> {
  const wanted = ids && [...new Set(ids.filter((id) => id !== null))];
  if (wanted?.length === 0) return [];
  const s = data.staff;
  return tx
    .select({ id: s.id, name: s.name, role: s.role, active: s.active })
    .from(s)
    .where(and(eq(s.tenantId, tenantId), wanted && inArray(s.id, wanted)))
    .orderBy(asc(s.name), asc(s.id));
}

/** Refuses ids of nobody here. */
export async function mustKnow(
  { tx, session }: Pick<Act, 'tx' | 'session'>,
  ids: readonly string[],
): Promise<void> {
  const wanted = new Set(ids);
  if ((await people(tx, session, [...wanted])).length !== wanted.size) refuse('person_unknown');
}

export async function findDevice(tx: Tx, { tenantId }: TenantSession, deviceId: string) {
  const d = data.devices;
  const [found] = await tx
    .select({ outletId: d.outletId })
    .from(d)
    .where(and(eq(d.tenantId, tenantId), eq(d.id, deviceId)));
  return found;
}
