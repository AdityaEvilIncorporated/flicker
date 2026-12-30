import { data, type TenantSession, type Tx } from '@flicker/db';
import { and, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm';
import { tellVisitsEnded } from '../live/notices';
import { AppError } from '../src/errors';

/** One phone at one place in one restaurant. It says nothing about who holds the phone. */
export interface DinerVisit extends TenantSession {
  readonly visitId: string;
  readonly placeId: string;
}

const v = data.dinerVisits;

/**
 * Ends visits: all of them at a place, when a table is freed for the next guests, or the ones
 * named, when a party has moved. Their phones must scan again. Returns how many ended.
 */
export async function endVisits(
  tx: Tx,
  session: TenantSession,
  which: { readonly placeId: string } | { readonly visitIds: readonly string[] },
): Promise<number> {
  const chosen =
    'placeId' in which ? eq(v.placeId, which.placeId) : inArray(v.id, [...which.visitIds]);
  const ended = await tx
    .update(v)
    .set({ endedAt: new Date() })
    .where(and(eq(v.tenantId, session.tenantId), isNull(v.endedAt), chosen))
    .returning({ id: v.id });
  if (ended.length > 0) {
    tellVisitsEnded(
      session,
      ended.map((row) => row.id),
    );
  }
  return ended.length;
}

/**
 * The open visits at these places, for a dock that must know whose they are before it ends some.
 * A table that was freed earlier than the server hears of it may have new guests: `startedBefore`
 * and `startedAfter` tell them apart by when they scanned.
 */
export async function openVisitsAt(
  tx: Tx,
  session: TenantSession,
  placeIds: readonly string[],
  when: { readonly startedBefore?: Date; readonly startedAfter?: Date } = {},
): Promise<string[]> {
  if (placeIds.length === 0) return [];
  const { startedBefore, startedAfter } = when;
  const found = await tx
    .select({ id: v.id })
    .from(v)
    .where(
      and(
        eq(v.tenantId, session.tenantId),
        isNull(v.endedAt),
        inArray(v.placeId, [...placeIds]),
        startedBefore && lte(v.startedAt, startedBefore),
        startedAfter && gt(v.startedAt, startedAfter),
      ),
    );
  return found.map((row) => row.id);
}

/** All open, unexpired diner visits for this restaurant. */
export async function openVisits(tx: Tx, session: TenantSession): Promise<string[]> {
  const found = await tx
    .select({ id: v.id })
    .from(v)
    .where(and(eq(v.tenantId, session.tenantId), isNull(v.endedAt), gt(v.expiresAt, sql`now()`)));
  return found.map((row) => row.id);
}

/** When these guests opened the page, by the server's clock. */
export async function visitStartedAt(tx: Tx, visit: DinerVisit): Promise<Date> {
  const [found] = await tx
    .select({ startedAt: v.startedAt })
    .from(v)
    .where(and(eq(v.tenantId, visit.tenantId), eq(v.id, visit.visitId)));
  if (found === undefined) throw new AppError('VISIT_ENDED');
  return found.startedAt;
}

/**
 * Checks the visit again inside the transaction that saves something for a diner, and holds it
 * open until that is saved. Without this, an order sent while the table is being freed could land
 * on the next guests (L-073).
 */
export async function confirmVisit(tx: Tx, visit: DinerVisit): Promise<void> {
  const found = await tx
    .select({ id: v.id })
    .from(v)
    .where(
      and(
        eq(v.tenantId, visit.tenantId),
        eq(v.id, visit.visitId),
        isNull(v.endedAt),
        gt(v.expiresAt, sql`now()`),
      ),
    )
    .for('share');
  if (found.length === 0) throw new AppError('VISIT_ENDED');
}
