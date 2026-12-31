import { randomUUID } from 'node:crypto';
import type { DinerRouteDeps, DockRouteDeps } from '@flicker/dock-sdk';
import { ordersCalls, recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import type { CallDock } from '@flicker/station/events';
import { requirePermission } from '@flicker/station/staff';
import { and, eq, isNull } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { dkQrCalls, dkQrDisputes } from '../../db/schema';
import { openCall } from '../calls/routes';
import { closeCalls } from '../calls/store';
import {
  actorKindOf,
  actorStaffIdOf,
  appendHistory,
  conflictWithReason,
  DockConflictError,
  loadOrderLines,
  logged,
  qrId,
  requireActor,
  runWithLockRetry,
} from '../common';
import { lockOrderForDiner, lockOrderForStaff } from '../locks';
import { orderChanged } from '../phones';

const d = dkQrDisputes;
const disputeBody = z.strictObject({ id: recordId, lineId: qrId });

/**
 * "I didn't order this": staff hear it and go there. The line stays on the order until they take it
 * off themselves, so that nobody can have food made and then make it vanish.
 */
export function registerDisputeDinerRoutes(
  app: Hono<StationEnv>,
  deps: DinerRouteDeps,
  now: () => Date,
): void {
  app.post('/orders/:orderId/disputes', async (c) => {
    const visit = deps.getVisit(c);
    const orderId = recordId.safeParse(c.req.param('orderId'));
    if (!orderId.success) throw new AppError('INVALID_RECORD_ID');
    const input = await readJson(c, disputeBody);
    try {
      const isNew = await runWithLockRetry(() =>
        deps.dataDb.withTenant(visit, async (tx) => {
          const callDock: CallDock = (id, contract) => deps.callDock(c, id, contract, tx);
          const { order, resolved } = await lockOrderForDiner(tx, visit, callDock, orderId.data);

          const [sent] = await tx
            .select({ orderId: d.orderId, lineId: d.lineId })
            .from(d)
            .where(and(eq(d.tenantId, visit.tenantId), eq(d.id, input.id)));
          if (sent !== undefined) {
            if (sent.orderId === order.id && sent.lineId === input.lineId) return false;
            throw new DockConflictError('id_used', 'This id is already used');
          }
          if (order.status === 'rejected' || order.status === 'withdrawn') {
            throw new DockConflictError('order_closed', 'This order is over');
          }

          const held =
            order.storage === 'orders_dock'
              ? await callDock('orders', ordersCalls).readOrder({ orderId: order.id })
              : undefined;
          // Staff may have added the dish in Orders, and then only Orders knows it.
          const line = held?.ok
            ? held.value.lines.find((l) => l.lineId === input.lineId && l.cancelled === null)
            : (await loadOrderLines(tx, visit, order.id)).find(
                (l) => l.id === input.lineId && l.cancelledAt === null,
              );
          if (line === undefined) throw new AppError('NOT_FOUND');

          const [saved] = await tx
            .insert(d)
            .values({
              tenantId: visit.tenantId,
              id: input.id,
              orderId: order.id,
              lineId: input.lineId,
              lineName: line.name,
              openedByVisitId: visit.visitId,
              openedAt: now(),
            })
            .onConflictDoNothing()
            .returning();
          // Someone at the table has said so already, and staff know.
          if (saved === undefined) return false;
          await openCall(
            tx,
            visit,
            callDock,
            resolved,
            { id: input.id, reason: 'order_help', note: `Did not order: ${line.name}` },
            now(),
          );
          await appendHistory(tx, visit, {
            orderId: order.id,
            action: 'disputed',
            actorKind: 'diner',
            actorId: visit.visitId,
            reason: line.name,
            order,
          });
          await orderChanged(tx, visit, order.id);
          return true;
        }),
      );
      return c.json({ told: true }, isNew ? 201 : 200);
    } catch (err) {
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });
}

export function registerDisputeStaffRoutes(app: Hono<StationEnv>, deps: DockRouteDeps): void {
  /** Sorted out with the guests. What happens to the dish is a step of its own. */
  app.post(
    '/orders/:orderId/disputes/:disputeId/close',
    requirePermission('orders.take'),
    async (c) => {
      const session = deps.getSession(c);
      const actor = requireActor(c);
      const orderId = recordId.safeParse(c.req.param('orderId'));
      const disputeId = recordId.safeParse(c.req.param('disputeId'));
      if (!orderId.success || !disputeId.success) throw new AppError('INVALID_RECORD_ID');
      try {
        await runWithLockRetry(() =>
          deps.dataDb.withTenant(session, async (tx) => {
            const callDock: CallDock = (id, contract) => deps.callDock(c, id, contract, tx);
            const { order } = await lockOrderForStaff(tx, session, callDock, orderId.data);
            const thisOne = and(
              eq(d.tenantId, session.tenantId),
              eq(d.id, disputeId.data),
              eq(d.orderId, order.id),
            );
            const [closed] = await tx
              .update(d)
              .set({ closedAt: new Date(), closedByStaffId: actorStaffIdOf(actor) })
              .where(and(thisOne, isNull(d.closedAt)))
              .returning();
            if (closed === undefined) {
              const [known] = await tx.select({ id: d.id }).from(d).where(thisOne);
              if (known === undefined) throw new AppError('NOT_FOUND');
              return;
            }
            // The call it made is answered with it. One they made themselves stays.
            await closeCalls(tx, session, eq(dkQrCalls.id, closed.id), 'done', randomUUID(), {
              staffId: actorStaffIdOf(actor),
            });
            await appendHistory(tx, session, {
              orderId: order.id,
              action: 'dispute_closed',
              actorKind: actorKindOf(actor),
              actorId: actorStaffIdOf(actor),
              reason: closed.lineName,
              order,
            });
            await recordActivity(tx, actor, {
              action: logged(order, 'dispute_closed'),
              recordId: order.id,
            });
            await orderChanged(tx, session, order.id);
          }),
        );
        return c.json({ closed: true });
      } catch (err) {
        if (err instanceof DockConflictError) {
          return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
        }
        throw err;
      }
    },
  );
}
