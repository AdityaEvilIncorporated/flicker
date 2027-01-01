import type { TenantSession, Tx } from '@flicker/db';
import { sendEvent } from '@flicker/station/events';
import { tellScreens, tellVisits } from '@flicker/station/live';
import { openVisitsAt } from '@flicker/station/public';
import { and, asc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { dkQrCalls, dkQrService, dkQrVisitLinks, type QrCallClosedAs } from '../../db/schema';
import { qrManifest } from '../../manifest';
import { TAKEN_HOLDS_MS } from './levels';

// Kept apart from the routes, so that orders and parties can use it without going round in a circle.

const c = dkQrCalls;
export type CallRow = typeof dkQrCalls.$inferSelect;

export const isOpenCall = (session: TenantSession) =>
  and(eq(c.tenantId, session.tenantId), isNull(c.closedAt));

/** Calls of these parties, and of diners at these places who have no party yet. */
export function callsOf(sittingIds: readonly string[], placeIds: readonly string[]) {
  return or(
    inArray(c.sittingId, [...sittingIds]),
    and(isNull(c.sittingId), inArray(c.placeId, [...placeIds])),
  );
}

export async function loadOpenCalls(
  tx: Tx,
  session: TenantSession,
  which?: SQL,
): Promise<CallRow[]> {
  return tx
    .select()
    .from(c)
    .where(and(isOpenCall(session), which))
    .orderBy(asc(c.openedAt), asc(c.id));
}

/** Tells the other docks, the staff's screens and the phones at that place. */
export async function tellCall(
  tx: Tx,
  session: TenantSession,
  type: 'qr.call.opened' | 'qr.call.taken' | 'qr.call.closed',
  call: CallRow,
  changeId: string,
): Promise<void> {
  await sendEvent(tx, session, qrManifest, { type, recordId: call.id, changeId });
  tellScreens(session, qrManifest, call.id);
  const linked =
    call.sittingId === null
      ? []
      : await tx
          .select({ visitId: dkQrVisitLinks.visitId })
          .from(dkQrVisitLinks)
          .where(
            and(
              eq(dkQrVisitLinks.tenantId, session.tenantId),
              eq(dkQrVisitLinks.sittingId, call.sittingId),
            ),
          );
  tellVisits(session, qrManifest, call.id, [
    call.openedByVisitId,
    ...linked.map((row) => row.visitId),
    ...(await openVisitsAt(tx, session, [call.placeId])),
  ]);
}

export async function closeCalls(
  tx: Tx,
  session: TenantSession,
  which: SQL | undefined,
  closedAs: QrCallClosedAs,
  changeId: string,
  options: { readonly now?: Date; readonly staffId?: string | null } = {},
): Promise<number> {
  const now = options.now ?? new Date();
  const closed = await tx
    .update(c)
    .set({
      closedAt: now,
      closedAs,
      closedByStaffId: options.staffId ?? null,
      updatedAt: now,
    })
    .where(and(isOpenCall(session), which))
    .returning();
  for (const call of closed) await tellCall(tx, session, 'qr.call.closed', call, changeId);
  return closed.length;
}

type Standing = 'over' | 'coming' | 'waiting';

/** Whether somebody still has to go, is on the way, or said so long ago and never marked it done. */
function standing(call: CallRow, now: Date): Standing {
  if (call.takenAt === null) return 'waiting';
  return now.getTime() - call.takenAt.getTime() >= TAKEN_HOLDS_MS ? 'over' : 'coming';
}

/**
 * Gives these calls to a party. Where it already has an open call for the same reason, one stays:
 * the one somebody is coming for, else the older of the unanswered. One taken long ago ends as done.
 */
export async function moveCalls(
  tx: Tx,
  session: TenantSession,
  calls: readonly CallRow[],
  target: {
    readonly sittingId: string;
    readonly placeOf: (call: CallRow) => { placeId: string; placeName: string } | undefined;
  },
  changeId: string,
  now: Date,
): Promise<void> {
  for (const call of calls) {
    const [there] = await tx
      .select()
      .from(c)
      .where(and(isOpenCall(session), eq(c.sittingId, target.sittingId), eq(c.reason, call.reason)))
      .for('update');
    if (there !== undefined && there.id !== call.id) {
      const mine = standing(call, now);
      const other = standing(there, now);
      if (mine === 'over') {
        await closeCalls(tx, session, eq(c.id, call.id), 'done', changeId, { now });
        continue;
      }
      if (other === 'over') {
        await closeCalls(tx, session, eq(c.id, there.id), 'done', changeId, { now });
      } else {
        const stays =
          mine !== other
            ? mine === 'coming'
              ? call
              : there
            : there.openedAt.getTime() > call.openedAt.getTime()
              ? call
              : there;
        const goes = stays === call ? there : call;
        await closeCalls(tx, session, eq(c.id, goes.id), 'merged', changeId, { now });
        if (goes === call) continue;
      }
    }
    await tx
      .update(c)
      .set({ sittingId: target.sittingId, ...target.placeOf(call), updatedAt: new Date() })
      .where(and(eq(c.tenantId, session.tenantId), eq(c.id, call.id)));
    tellScreens(session, qrManifest, call.id);
  }
}

/** Calls from a table without a party whose phone has no open visit there any more. */
export async function closeLeftCalls(
  tx: Tx,
  session: TenantSession,
  changeId: string,
  now: Date,
): Promise<void> {
  const unseated = await loadOpenCalls(tx, session, isNull(c.sittingId));
  if (unseated.length === 0) return;
  const here = new Set(
    await openVisitsAt(
      tx,
      session,
      unseated.map((call) => call.placeId),
    ),
  );
  const left = unseated.filter((call) => !here.has(call.openedByVisitId)).map((call) => call.id);
  if (left.length === 0) return;
  await closeCalls(tx, session, inArray(c.id, left), 'left', changeId, { now });
}

export async function readService(
  tx: Tx,
  session: TenantSession,
): Promise<{ paused: boolean; waitMinutes: number | null }> {
  const [row] = await tx
    .select({ paused: dkQrService.paused, waitMinutes: dkQrService.waitMinutes })
    .from(dkQrService)
    .where(
      and(eq(dkQrService.tenantId, session.tenantId), sql`${dkQrService.id} = app.outlet_key()`),
    );
  return row ?? { paused: false, waitMinutes: null };
}
