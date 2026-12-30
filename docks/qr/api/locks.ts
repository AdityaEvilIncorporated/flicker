import type { TenantSession, Tx } from '@flicker/db';
import { lockSittings } from '@flicker/dock-sdk';
import { tablesCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import type { CallDock } from '@flicker/station/events';
import type { DinerVisit } from '@flicker/station/public';
import { and, eq } from 'drizzle-orm';
import { dkQrOrders } from '../db/schema';
import { lockAndConfirmDinerPlace } from './cart';
import { RetryLockError, uniqueIds, type OrderRow } from './common';
import { findLocalPlace, senderHasLeft, type ResolvedPlace } from './places';

/** Locks the party first, then the order (D-019), and answers with the order as it is now. */
export async function lockOrderForStaff(
  tx: Tx,
  session: TenantSession,
  callDock: CallDock,
  orderId: string,
): Promise<{
  readonly order: OrderRow;
  readonly localPlace: Awaited<ReturnType<typeof findLocalPlace>>;
  readonly lockedSittingIds: ReadonlySet<string>;
}> {
  const [unlocked] = await tx
    .select({
      id: dkQrOrders.id,
      placeId: dkQrOrders.placeId,
      placeOwner: dkQrOrders.placeOwner,
      sittingId: dkQrOrders.sittingId,
      sentByVisitId: dkQrOrders.sentByVisitId,
    })
    .from(dkQrOrders)
    .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, orderId)));
  if (unlocked === undefined) throw new AppError('NOT_FOUND');

  const localUnlocked =
    unlocked.placeOwner === 'spot'
      ? await findLocalPlace(tx, session, unlocked.placeId, { includeArchived: true })
      : undefined;

  const discovered: (string | null | undefined)[] = [unlocked.sittingId, localUnlocked?.sittingId];
  if (unlocked.placeOwner === 'table') {
    const tables = callDock('tables', tablesCalls);
    if (unlocked.sittingId !== null) {
      const bySitting = await tables.readSitting({
        by: { kind: 'sitting', sittingId: unlocked.sittingId },
      });
      if (bySitting.ok && bySitting.value.sitting !== null) {
        discovered.push(
          bySitting.value.sitting.sittingId,
          ...bySitting.value.sitting.mergedSittingIds,
        );
      }
    } else {
      const byTable = await tables.readSitting({
        by: { kind: 'table', tableId: unlocked.placeId, visitId: unlocked.sentByVisitId },
      });
      if (byTable.ok && byTable.value.sitting !== null) {
        discovered.push(byTable.value.sitting.sittingId, ...byTable.value.sitting.mergedSittingIds);
      }
    }
  }

  const lockedIds = uniqueIds(discovered);
  const lockedSet = new Set(lockedIds);
  if (lockedIds.length > 0) {
    await lockSittings(tx, session, lockedIds);
  }

  const [lockedOrder] = await tx
    .select()
    .from(dkQrOrders)
    .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, orderId)))
    .for('update');
  if (lockedOrder === undefined) throw new AppError('NOT_FOUND');
  if (lockedOrder.sittingId !== null && !lockedSet.has(lockedOrder.sittingId)) {
    throw new RetryLockError();
  }

  const localPlace =
    lockedOrder.placeOwner === 'spot'
      ? await findLocalPlace(tx, session, lockedOrder.placeId, {
          lock: true,
          includeArchived: true,
        })
      : undefined;
  if (
    lockedOrder.placeOwner === 'spot' &&
    localPlace?.sittingId != null &&
    !lockedSet.has(localPlace.sittingId)
  ) {
    throw new RetryLockError();
  }

  return { order: lockedOrder, localPlace, lockedSittingIds: lockedSet };
}

/** The same for a phone, which only reaches the orders of its own party. */
export async function lockOrderForDiner(
  tx: Tx,
  visit: DinerVisit,
  callDock: CallDock,
  orderId: string,
): Promise<{ readonly order: OrderRow; readonly resolved: ResolvedPlace }> {
  const thisOrder = and(eq(dkQrOrders.tenantId, visit.tenantId), eq(dkQrOrders.id, orderId));
  const [unlocked] = await tx
    .select({ sittingId: dkQrOrders.sittingId })
    .from(dkQrOrders)
    .where(thisOrder);
  const resolved = await lockAndConfirmDinerPlace(tx, visit, callDock, {
    extraSittingIds: [unlocked?.sittingId],
  });
  const [order] = await tx.select().from(dkQrOrders).where(thisOrder).for('update');
  if (order === undefined) throw new AppError('NOT_FOUND');

  const theirSittings =
    resolved.sittingId !== null ? [resolved.sittingId, ...resolved.mergedSittingIds] : [];
  const belongsHere =
    order.sittingId !== null
      ? theirSittings.includes(order.sittingId)
      : order.sentByVisitId === visit.visitId ||
        (!resolved.moved &&
          order.placeId === visit.placeId &&
          !(await senderHasLeft(tx, visit, order)));
  if (!belongsHere) throw new AppError('NOT_FOUND');
  return { order, resolved };
}
