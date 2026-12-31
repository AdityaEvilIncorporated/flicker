import type { TenantSession, Tx } from '@flicker/db';
import { answerCalls, type CallerIdentity } from '@flicker/dock-sdk';
import { tablesCalls, type CallAnswer, type CallInput } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import { areInUse, listTables, loadTables, openPractice } from './floor';
import { saveIssue } from './issues';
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
      if (!(await areInUse(tx, session, [by.tableId], 'with_practice')))
        return refused('not_found');
      sittingId = await partyAt(tx, session, by.tableId);
      if (sittingId === undefined) {
        const table = (await loadTables(tx, session, 'with_practice')).find(
          (found) => found.id === by.tableId,
        );
        return {
          ok: true,
          value: {
            sitting: null,
            ...(own && table && { tableName: table.name }),
            ...(table?.practice ? { practice: true } : {}),
          },
        };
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
  const reportedBy =
    caller.kind === 'staff' && caller.principal.kind === 'staff' ? caller.principal.staffId : null;
  const problem = await saveIssue(tx, session, { ...input, reportedBy });
  if (problem !== undefined) return refused(problem);
  return { ok: true, value: { issueId: input.issueId } };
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
  openPractice: {
    staff: 'tables.manage',
    answer: async ({ tx, session }, { changeId }) => ({
      ok: true,
      value: { tables: await openPractice({ tx, session, changeId }) },
    }),
  },
  reportIssue: { staff: 'any_role', answer: reportIssue },
});
