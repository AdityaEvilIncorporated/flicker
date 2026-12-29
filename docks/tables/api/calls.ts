import type { TenantSession, Tx } from '@flicker/db';
import { answerCalls, lockSittings, type CallerIdentity } from '@flicker/dock-sdk';
import { tablesCalls, type CallAnswer, type CallInput } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { sendEvent } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import { tablesManifest } from '../manifest';
import { areInUse, listTables } from './floor';
import { open, partyAt, waiterOf } from './parties';
import { goesOnAs, loadParties, Refused, toSitting } from './store';

type Input<K extends keyof typeof tablesCalls> = CallInput<(typeof tablesCalls)[K]>;
type Answer<K extends keyof typeof tablesCalls> = CallAnswer<(typeof tablesCalls)[K]>;
interface Asked {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly caller: CallerIdentity;
}

const refused = <const R extends string>(reason: R) =>
  ({ ok: false, refusal: { reason } }) as const;

/** Whose phone this is, if it scanned a table that its party has left since. */
async function partyOfMovedVisit(tx: Tx, { tenantId }: TenantSession, visitId: string) {
  const m = t.movedVisits;
  const [moved] = await tx
    .select({ sittingId: m.sittingId })
    .from(m)
    .where(and(eq(m.tenantId, tenantId), eq(m.id, visitId)));
  return moved?.sittingId;
}

const FOLLOW_TRIES = 5;

async function readSitting(
  { tx, session, caller }: Asked,
  { by }: Input<'readSitting'>,
): Promise<Answer<'readSitting'>> {
  let sittingId: string | undefined;
  if (by.kind === 'sitting') {
    sittingId = by.sittingId;
  } else {
    // A diner who scanned T4 and moved to T6 still asks about T4, and means their own party. Others
    // name the visit they mean. A diner cannot: another phone is none of their business.
    const own = caller.kind === 'diner' && caller.visit.placeId === by.tableId;
    const visitId = caller.kind === 'diner' ? (own ? caller.visit.visitId : undefined) : by.visitId;
    if (visitId !== undefined) sittingId = await partyOfMovedVisit(tx, session, visitId);
    if (sittingId === undefined) {
      if (!(await areInUse(tx, session, [by.tableId]))) return refused('not_found');
      sittingId = await partyAt(tx, session, by.tableId);
      if (sittingId === undefined) {
        const table = own
          ? (await listTables(tx, session)).find((found) => found.tableId === by.tableId)
          : undefined;
        return { ok: true, value: { sitting: null, ...(table && { tableName: table.name }) } };
      }
    }
  }
  // A merge can be saved between these two reads. The party that joined then has no tables: look again.
  for (let i = 0; i < FOLLOW_TRIES; i++) {
    const goesOn = await goesOnAs(tx, session, sittingId);
    if (goesOn === undefined) return refused('not_found');
    const [party] = await loadParties(tx, session, { sittingId: goesOn });
    if (party === undefined) return refused('not_found');
    if (party.tables.length > 0) return { ok: true, value: { sitting: toSitting(party) } };
  }
  throw new AppError('SERVICE_UNAVAILABLE');
}

async function openSitting(
  { tx, session, caller }: Asked,
  { changeId, sittingId, tableId }: Input<'openSitting'>,
): Promise<Answer<'openSitting'>> {
  const handler = caller.kind === 'staff' ? waiterOf(caller.principal) : null;
  try {
    const party = await open({ tx, session, changeId }, { sittingId, tableId, handler });
    if (party === undefined) return refused('not_found');
    return { ok: true, value: { sitting: toSitting(party) } };
  } catch (err) {
    if (err instanceof Refused && err.refusal.reason === 'id_used') return refused('id_used');
    throw err;
  }
}

async function reportIssue(
  { tx, session, caller }: Asked,
  input: Input<'reportIssue'>,
): Promise<Answer<'reportIssue'>> {
  const { changeId, issueId, kind, orderId, lineId, note } = input;
  let sittingId = input.sittingId;
  for (let i = 0; ; i++) {
    await lockSittings(tx, session, [sittingId]);
    const next = await goesOnAs(tx, session, sittingId);
    if (next === undefined) return refused('not_found');
    if (next === sittingId) break;
    if (i >= FOLLOW_TRIES) throw new AppError('SERVICE_UNAVAILABLE');
    sittingId = next;
  }
  const [party] = await loadParties(tx, session, { sittingId });
  if (party === undefined || party.endedAt !== null) return refused('table_closed');
  const reportedBy =
    caller.kind === 'staff' && caller.principal.kind === 'staff' ? caller.principal.staffId : null;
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
  if (added.length === 0) return refused('id_used');
  const type = 'tables.issue.reported';
  await sendEvent(tx, session, tablesManifest, { type, recordId: issueId, changeId });
  tellScreens(session, tablesManifest, sittingId);
  return { ok: true, value: { issueId } };
}

export const offers = answerCalls(tablesCalls)({
  listTables: {
    staff: 'any_role',
    answer: async ({ tx, session }) => ({
      ok: true,
      value: { tables: await listTables(tx, session) },
    }),
  },
  readSitting: { staff: 'any_role', answer: readSitting },
  // Whoever may take an order at a table, a cashier too, though only waiters seat parties by hand.
  openSitting: { staff: 'orders.take', answer: openSitting },
  reportIssue: { staff: 'any_role', answer: reportIssue },
});
