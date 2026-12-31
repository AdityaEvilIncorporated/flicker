import { createHash } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import type { Sitting } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { and, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';

/** Leaves the transaction, so that a refused change keeps nothing. */
export class Refused extends Error {
  constructor(readonly refusal: Readonly<Record<string, unknown>> & { readonly reason: string }) {
    super('The change was refused');
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

export const uuids = (ids: readonly string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`;

const CHANGES_KEPT_DAYS = 400;

/**
 * Runs a change once. The same request sent again does nothing and gets the first answer. The row is
 * written first, so a copy sent at the same moment waits for the first one to be saved or undone.
 */
export async function changeOnce<T extends object>(
  tx: Tx,
  { tenantId }: TenantSession,
  { changeId, request }: { readonly changeId: string; readonly request: unknown },
  work: () => Promise<T>,
): Promise<{ answer: T; repeat: boolean }> {
  const c = t.changes;
  const mine = and(eq(c.tenantId, tenantId), eq(c.id, changeId));
  const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
  const added = await tx
    .insert(c)
    .values({ tenantId, id: changeId, requestHash })
    .onConflictDoNothing()
    .returning({ id: c.id });
  if (added.length === 0) {
    const [first] = await tx.select().from(c).where(mine);
    if (first?.answer == null) throw new Error('The first answer is missing');
    if (first.requestHash !== requestHash) refuse('id_used');
    return { answer: first.answer as T, repeat: true };
  }
  const answer = await work();
  await tx.update(c).set({ answer }).where(mine);
  // As an array, the rows are chosen once. With IN, Postgres may choose five more for each row.
  await tx.execute(sql`
    DELETE FROM dk_tables_changes WHERE tenant_id = ${tenantId} AND id = ANY (ARRAY(
      SELECT id FROM dk_tables_changes
       WHERE tenant_id = ${tenantId}
         AND created_at < now() - make_interval(days => ${CHANGES_KEPT_DAYS})
       ORDER BY created_at LIMIT 5 FOR UPDATE SKIP LOCKED))`);
  return { answer, repeat: false };
}

export interface Issue {
  readonly issueId: string;
  readonly kind: string;
  readonly orderId: string | null;
  readonly note: string | null;
  readonly reportedAt: string;
}

/** A sitting as other docks see it, with what only the floor needs. */
export interface Party extends Sitting {
  readonly guests: number | null;
  readonly handlerName: string | null;
  readonly bill: t.Bill;
  readonly billKept: boolean;
  readonly paidBefore: boolean;
  readonly practice: boolean;
  /** Not closed yet, the oldest first. */
  readonly issues: readonly Issue[];
}

/** What `tables.readSitting` and the other calls answer: exactly the contract's fields. */
export function toSitting(party: Party): Sitting {
  const { sittingId, tables, mergedSittingIds, startedAt, endedAt, handlerStaffId } = party;
  return {
    ...{ sittingId, tables, mergedSittingIds, startedAt, endedAt, handlerStaffId },
    ...(party.practice ? { practice: true } : {}),
  };
}

/**
 * Every party that is here now, or one by its id, also after it left. It is one statement on
 * purpose: read in several, a party moving at that moment could be seen at two tables or none.
 */
export async function loadParties(
  tx: Tx,
  { tenantId }: TenantSession,
  which: 'here_now' | { readonly sittingId: string },
): Promise<Party[]> {
  const wanted = which === 'here_now' ? sql`s.ended_at IS NULL` : sql`s.id = ${which.sittingId}`;
  const theirs = (table: string) =>
    sql`FROM ${sql.identifier(table)} x WHERE x.tenant_id = ${tenantId}
          AND (x.sitting_id = s.id OR x.sitting_id IN (
            SELECT m.id FROM dk_tables_sittings m
             WHERE m.tenant_id = ${tenantId} AND m.merged_into = s.id))`;
  const { rows } = await tx.execute<{ party: Party }>(sql`
    SELECT jsonb_build_object(
      'sittingId', s.id, 'guests', s.guests, 'bill', s.bill, 'billKept', s.bill_kept,
      'startedAt', s.started_at, 'endedAt', s.ended_at,
      'handlerStaffId', s.handler_staff_id, 'practice', s.practice,
      'handlerName', (SELECT f.name FROM staff f
                       WHERE f.tenant_id = ${tenantId} AND f.id = s.handler_staff_id),
      'tables', (SELECT coalesce(jsonb_agg(jsonb_build_object('tableId', t.id, 'name', t.name)
                                           ORDER BY p.position, t.id), '[]')
                   FROM dk_tables_places p
                   JOIN dk_tables_tables t ON t.tenant_id = p.tenant_id AND t.id = p.table_id
                  WHERE p.tenant_id = ${tenantId} AND p.sitting_id = s.id AND p.left_at IS NULL),
      'mergedSittingIds', (SELECT coalesce(jsonb_agg(m.id ORDER BY m.ended_at, m.id), '[]')
                             FROM dk_tables_sittings m
                            WHERE m.tenant_id = ${tenantId} AND m.merged_into = s.id),
      'paidBefore', EXISTS (SELECT 1 ${theirs('dk_tables_orders')} AND x.paid_at IS NOT NULL),
      'issues', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                          'issueId', x.id, 'kind', x.kind, 'orderId', x.order_id,
                          'note', x.note, 'reportedAt', x.reported_at)
                        ORDER BY x.reported_at, x.id), '[]')
                   ${theirs('dk_tables_issues')} AND x.closed_at IS NULL)) AS party
      FROM dk_tables_sittings s
     WHERE s.tenant_id = ${tenantId} AND ${wanted}
     ORDER BY s.started_at, s.id`);
  const utc = (time: string) => new Date(time).toISOString();
  return rows.map(({ party }) => ({
    ...party,
    startedAt: utc(party.startedAt),
    endedAt: party.endedAt === null ? null : utc(party.endedAt),
    issues: party.issues.map((i) => ({ ...i, reportedAt: utc(i.reportedAt) })),
  }));
}

/** The sitting that goes on from this one: itself, or the one it was merged into. */
export async function goesOnAs(
  tx: Tx,
  { tenantId }: TenantSession,
  sittingId: string,
): Promise<string | undefined> {
  const s = t.sittings;
  const [found] = await tx
    .select({ id: s.id, mergedInto: s.mergedInto })
    .from(s)
    .where(and(eq(s.tenantId, tenantId), eq(s.id, sittingId)));
  return found?.mergedInto ?? found?.id;
}

/**
 * The party with this id, which must still be here. Take the lock on the sitting first, so that this
 * holds until the change is saved.
 */
export async function partyHere(tx: Tx, session: TenantSession, sittingId: string): Promise<Party> {
  const id = await goesOnAs(tx, session, sittingId);
  if (id === undefined) throw new AppError('NOT_FOUND');
  if (id !== sittingId) refuse('joined_another', { sittingId: id });
  const [party] = await loadParties(tx, session, { sittingId });
  if (party === undefined) throw new AppError('NOT_FOUND');
  if (party.endedAt !== null) refuse('table_closed');
  return party;
}

/** What the party's own record says, as every change to it answers. */
export const partyRecord = (party: Party) => ({
  ...toSitting(party),
  handlerName: party.handlerName,
  guests: party.guests,
  bill: party.bill,
  practice: party.practice,
});

export async function answerWith(
  { tx, session }: { readonly tx: Tx; readonly session: TenantSession },
  sittingId: string,
) {
  const [party] = await loadParties(tx, session, { sittingId });
  if (party === undefined) throw new Error('The sitting is missing');
  return { sitting: partyRecord(party) };
}
