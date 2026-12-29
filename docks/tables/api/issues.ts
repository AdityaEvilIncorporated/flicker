import type { TenantSession, Tx } from '@flicker/db';
import { lockSittings } from '@flicker/dock-sdk';
import type { issueKind } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { sendEvent } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import * as t from '../db/schema';
import { tablesManifest } from '../manifest';
import { goesOnAs, loadParties } from './store';

/** Problems at a table: saved for whoever reports one, listed and closed by staff. */

export interface NewIssue {
  readonly changeId: string;
  readonly issueId: string;
  readonly sittingId: string;
  readonly kind: z.infer<typeof issueKind>;
  readonly orderId: string | null;
  readonly lineId: string | null;
  readonly note: string | null;
  readonly reportedBy: string | null;
}

const FOLLOW_TRIES = 5;

/** Saves a problem with the party, or with the one they joined. Returns why it could not. */
export async function saveIssue(
  tx: Tx,
  session: TenantSession,
  issue: NewIssue,
): Promise<'not_found' | 'table_closed' | 'id_used' | undefined> {
  const { changeId, issueId, kind, orderId, lineId, note, reportedBy } = issue;
  let { sittingId } = issue;
  for (let i = 0; ; i++) {
    await lockSittings(tx, session, [sittingId]);
    const next = await goesOnAs(tx, session, sittingId);
    if (next === undefined) return 'not_found';
    if (next === sittingId) break;
    if (i >= FOLLOW_TRIES) throw new AppError('SERVICE_UNAVAILABLE');
    sittingId = next;
  }
  const [party] = await loadParties(tx, session, { sittingId });
  if (party === undefined || party.endedAt !== null) return 'table_closed';
  const added = await tx
    .insert(t.issues)
    .values({
      tenantId: session.tenantId,
      id: issueId,
      sittingId,
      kind,
      orderId,
      lineId,
      note,
      reportedBy,
    })
    .onConflictDoNothing()
    .returning({ id: t.issues.id });
  if (added.length === 0) return 'id_used';
  const type = 'tables.issue.reported';
  await sendEvent(tx, session, tablesManifest, { type, recordId: issueId, changeId });
  tellScreens(session, tablesManifest, sittingId);
  return undefined;
}

export interface OpenIssue {
  readonly issueId: string;
  readonly sittingId: string;
  readonly kind: z.infer<typeof issueKind>;
  readonly note: string | null;
  readonly reportedAt: string;
  /** Null when a diner reported it, or an owner signed in by email. */
  readonly reportedByName: string | null;
  /** Where the party sits, or sat last. */
  readonly tables: string;
  /** False once their table was freed. The problem stays until somebody closes it. */
  readonly here: boolean;
}

const MOST_LISTED = 200;

/** Every problem nobody has closed, the oldest first. */
export async function openIssues(tx: Tx, { tenantId }: TenantSession): Promise<OpenIssue[]> {
  const { rows } = await tx.execute<{ issue: OpenIssue }>(sql`
    SELECT jsonb_build_object(
      'issueId', i.id, 'sittingId', s.id, 'kind', i.kind, 'note', i.note,
      'reportedAt', i.reported_at, 'here', s.ended_at IS NULL,
      'reportedByName', (SELECT f.name FROM staff f
                          WHERE f.tenant_id = ${tenantId} AND f.id = i.reported_by),
      'tables', coalesce((SELECT string_agg(t.name, ' + ' ORDER BY p.position, t.id)
                            FROM dk_tables_places p
                            JOIN dk_tables_tables t
                              ON t.tenant_id = p.tenant_id AND t.id = p.table_id
                           WHERE p.tenant_id = ${tenantId} AND p.sitting_id = s.id
                             AND p.left_at IS NULL), '')) AS issue
      FROM dk_tables_issues i
      JOIN dk_tables_sittings own ON own.tenant_id = i.tenant_id AND own.id = i.sitting_id
      JOIN dk_tables_sittings s
        ON s.tenant_id = i.tenant_id AND s.id = coalesce(own.merged_into, own.id)
     WHERE i.tenant_id = ${tenantId} AND i.closed_at IS NULL
     ORDER BY i.reported_at, i.id
     LIMIT ${MOST_LISTED}`);
  return rows.map(({ issue }) => ({
    ...issue,
    reportedAt: new Date(issue.reportedAt).toISOString(),
  }));
}

/** Marks a problem as dealt with. One that somebody else closed a moment ago stays theirs. */
export async function closeIssue(
  tx: Tx,
  session: TenantSession,
  { changeId, issueId, staffId }: { changeId: string; issueId: string; staffId: string | null },
): Promise<void> {
  const i = t.issues;
  const mine = and(eq(i.tenantId, session.tenantId), eq(i.id, issueId));
  const [closed] = await tx
    .update(i)
    .set({ closedAt: sql`now()`, closedBy: staffId })
    .where(and(mine, isNull(i.closedAt)))
    .returning({ sittingId: i.sittingId });
  if (closed === undefined) {
    const [there] = await tx.select({ id: i.id }).from(i).where(mine);
    if (there === undefined) throw new AppError('NOT_FOUND');
    return;
  }
  const type = 'tables.issue.closed';
  await sendEvent(tx, session, tablesManifest, { type, recordId: issueId, changeId });
  tellScreens(session, tablesManifest, closed.sittingId);
}
