import type { TenantSession, Tx } from '@flicker/db';
import type {
  DeviceRouteDeps,
  DinerRouteDeps,
  DockRouteDeps,
  PublicRoutes,
} from '@flicker/dock-sdk';
import { callReason, recordId, tablesCalls, type CallReason } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import type { CallDock } from '@flicker/station/events';
import { tellScreens, tellVisits } from '@flicker/station/live';
import {
  confirmVisit,
  openVisits,
  openVisitsAt,
  VISIT_HOURS,
  type DinerVisit,
} from '@flicker/station/public';
import { can, requirePermission, type Principal } from '@flicker/station/staff';
import { and, asc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { dkQrCalls, dkQrOrders, dkQrService } from '../../db/schema';
import { qrManifest } from '../../manifest';
import { assertVisitSittingOpen, lockAndConfirmDinerPlace } from '../cart';
import {
  actorStaffIdOf,
  conflictWithReason,
  DockConflictError,
  mayApproveOrder,
  qrId,
  qrNote,
  readQrSettings,
  requireActor,
  runWithLockRetry,
} from '../common';
import { openDisputes } from '../changes/store';
import { resolvePlaceForDiner, type ResolvedPlace } from '../places';
import { ALERTS, alertLevelAt, REMIND_EVERY_MS, TAKEN_HOLDS_MS, UNSEATED_HOLDS_MS } from './levels';
import {
  callsOf,
  closeCalls,
  isOpenCall,
  loadOpenCalls,
  readService,
  tellCall,
  type CallRow,
} from './store';

const c = dkQrCalls;
const LISTED = 200;

const callBody = z.strictObject({
  id: recordId,
  reason: callReason,
  note: qrNote.optional(),
});

const serviceBody = z.strictObject({
  paused: z.boolean().optional(),
  waitMinutes: z.int().min(1).max(240).nullable().optional(),
});

export function forDiner(call: CallRow, at: Date) {
  return {
    callId: call.id,
    reason: call.reason,
    note: call.note,
    openedAt: call.openedAt.toISOString(),
    /** "I've got it": who is not said. */
    taken: call.takenAt !== null,
    /** For a taken call: how long until the same may be asked again, if nobody finished it. */
    againInSeconds:
      call.takenAt === null
        ? null
        : Math.max(0, Math.ceil((call.takenAt.getTime() + TAKEN_HOLDS_MS - at.getTime()) / 1000)),
  };
}

/** Whether this person's device should ring now. */
function ringsFor(call: CallRow, actor: Principal, now: Date): boolean {
  if (call.takenAt !== null) return false;
  const staffId = actorStaffIdOf(actor);
  if (staffId !== null && staffId === call.handlerStaffId) return true;
  const level = alertLevelAt(call, now);
  if (level >= 1 && actor.role === 'waiter') return true;
  return level >= 2 && can(actor.role, 'tables.manage');
}

/** The calls a phone's party can see. One that left its table sees only its own unseated calls. */
export function theirs(visit: DinerVisit, resolved: ResolvedPlace) {
  const sittingIds =
    resolved.sittingId === null ? [] : [resolved.sittingId, ...resolved.mergedSittingIds];
  return or(
    callsOf(sittingIds, resolved.moved ? [] : [visit.placeId]),
    and(eq(c.openedByVisitId, visit.visitId), eq(c.placeId, visit.placeId)),
  );
}

/** A call that no longer stands in the way of a new one for the same reason. */
async function isStale(tx: Tx, session: TenantSession, call: CallRow, now: Date): Promise<boolean> {
  if (call.takenAt !== null) return now.getTime() - call.takenAt.getTime() >= TAKEN_HOLDS_MS;
  if (call.sittingId !== null) return false;
  if (now.getTime() - call.openedAt.getTime() >= UNSEATED_HOLDS_MS) return true;
  return !(await openVisitsAt(tx, session, [call.placeId])).includes(call.openedByVisitId);
}

/** Calls someone. A party has one open call for each reason: a second one answers with the first. */
export async function openCall(
  tx: Tx,
  visit: DinerVisit,
  callDock: CallDock,
  resolved: ResolvedPlace,
  input: {
    readonly id: string;
    readonly reason: CallReason;
    readonly note?: string | null | undefined;
  },
  at: Date,
): Promise<{ readonly call: CallRow; readonly isNew: boolean }> {
  const [sent] = await tx
    .select()
    .from(c)
    .where(and(eq(c.tenantId, visit.tenantId), eq(c.id, input.id)));
  if (sent !== undefined) {
    if (sent.openedByVisitId !== visit.visitId || sent.reason !== input.reason) {
      throw new DockConflictError('id_used', 'This call id is already used');
    }
    if (sent.closedAt !== null) {
      throw new DockConflictError('call_closed', 'This call is over');
    }
    return { call: sent, isNew: false };
  }

  const sameReason = and(
    eq(c.reason, input.reason),
    resolved.sittingId === null
      ? callsOf([], [resolved.placeId])
      : callsOf([resolved.sittingId, ...resolved.mergedSittingIds], []),
  );
  const [open] = await tx
    .select()
    .from(c)
    .where(and(isOpenCall(visit), sameReason))
    .for('update');
  if (open !== undefined) {
    if (!(await isStale(tx, visit, open, at))) return { call: open, isNew: false };
    await closeCalls(
      tx,
      visit,
      eq(c.id, open.id),
      open.takenAt !== null ? 'done' : 'left',
      input.id,
      { now: at },
    );
  }

  let handlerStaffId: string | null = null;
  if (resolved.owner === 'table' && resolved.sittingId !== null) {
    const answer = await callDock('tables', tablesCalls).readSitting({
      by: { kind: 'sitting', sittingId: resolved.sittingId },
    });
    if (answer.ok) handlerStaffId = answer.value.sitting?.handlerStaffId ?? null;
  }

  const [call] = await tx
    .insert(c)
    .values({
      tenantId: visit.tenantId,
      id: input.id,
      placeId: resolved.placeId,
      placeKind: resolved.kind,
      placeName: resolved.name,
      placeOwner: resolved.owner,
      sittingId: resolved.sittingId,
      reason: input.reason,
      note: input.note ?? null,
      openedAt: at,
      openedByVisitId: visit.visitId,
      handlerStaffId,
      alertLevel: handlerStaffId === null ? 1 : 0,
    })
    .onConflictDoNothing()
    .returning();
  if (call === undefined) {
    // Another phone of this party was a moment earlier.
    const [first] = await loadOpenCalls(tx, visit, sameReason);
    if (first === undefined) throw new AppError('CONFLICT');
    return { call: first, isNew: false };
  }
  await tellCall(tx, visit, 'qr.call.opened', call, input.id);
  return { call, isNew: true };
}

async function refused(
  ctx: Parameters<typeof conflictWithReason>[0],
  work: () => Promise<Response>,
): Promise<Response> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof DockConflictError) {
      return conflictWithReason(ctx, err.reason, err.publicMessage, err.extra);
    }
    throw err;
  }
}

export function registerCallDinerRoutes(
  app: Hono<StationEnv>,
  deps: DinerRouteDeps,
  now: () => Date,
): void {
  app.get('/service', async (ctx) => {
    const visit = deps.getVisit(ctx);
    const service = await deps.dataDb.withTenant(visit, async (tx) => {
      await confirmVisit(tx, visit);
      return readService(tx, visit);
    });
    return ctx.json(service);
  });

  app.get('/calls', async (ctx) => {
    const visit = deps.getVisit(ctx);
    const calls = await deps.dataDb.withTenant(visit, async (tx) => {
      await confirmVisit(tx, visit);
      const callDock: CallDock = (dockId, contract) => deps.callDock(ctx, dockId, contract, tx);
      const resolved = await resolvePlaceForDiner(tx, visit, callDock);
      await assertVisitSittingOpen(tx, visit, callDock, resolved);
      return loadOpenCalls(tx, visit, theirs(visit, resolved));
    });
    const at = now();
    return ctx.json({ calls: calls.map((call) => forDiner(call, at)) });
  });

  app.post('/calls', async (ctx) => {
    const visit = deps.getVisit(ctx);
    const input = await readJson(ctx, callBody);

    return refused(ctx, async () => {
      const outcome = await runWithLockRetry(() =>
        deps.dataDb.withTenant(visit, async (tx) => {
          const callDock: CallDock = (dockId, contract) => deps.callDock(ctx, dockId, contract, tx);
          const resolved = await lockAndConfirmDinerPlace(tx, visit, callDock);
          return openCall(tx, visit, callDock, resolved, input, now());
        }),
      );
      return ctx.json({ call: forDiner(outcome.call, now()) }, outcome.isNew ? 201 : 200);
    });
  });

  app.post('/calls/:callId/cancel', async (ctx) => {
    const visit = deps.getVisit(ctx);
    const callId = qrId.safeParse(ctx.req.param('callId'));
    if (!callId.success) throw new AppError('INVALID_RECORD_ID');
    const changeId = ctx.get('recordId');
    if (changeId === undefined) throw new AppError('RECORD_ID_REQUIRED');

    return refused(ctx, async () => {
      await runWithLockRetry(() =>
        deps.dataDb.withTenant(visit, async (tx) => {
          const callDock: CallDock = (dockId, contract) => deps.callDock(ctx, dockId, contract, tx);
          const resolved = await lockAndConfirmDinerPlace(tx, visit, callDock);
          const [call] = await tx
            .select()
            .from(c)
            .where(
              and(eq(c.tenantId, visit.tenantId), eq(c.id, callId.data), theirs(visit, resolved)),
            )
            .for('update');
          if (call === undefined) throw new AppError('NOT_FOUND');
          if (call.closedAt !== null) return;
          if (call.takenAt !== null) {
            throw new DockConflictError('already_taken', 'Someone is already coming');
          }
          await closeCalls(tx, visit, eq(c.id, call.id), 'cancelled', changeId, { now: now() });
        }),
      );
      return ctx.json({ cancelled: true });
    });
  });
}

/** For a locked till: how many orders and calls nobody has answered. Passers-by may read it. */
export function registerWaitingDeviceRoute(
  app: PublicRoutes,
  deps: DeviceRouteDeps,
  now: () => Date,
): void {
  app.get('/waiting', async (ctx) => {
    const session = deps.getSession(ctx);
    // Left from another day, it must not ring all night.
    const since = new Date(now().getTime() - VISIT_HOURS * 3_600_000);
    const o = dkQrOrders;
    const c = dkQrCalls;
    const waiting = await deps.dataDb.withTenant(session, async (tx) => ({
      orders: await tx.$count(
        o,
        and(eq(o.tenantId, session.tenantId), eq(o.status, 'waiting'), gt(o.sentAt, since)),
      ),
      calls: await tx.$count(
        c,
        and(isOpenCall(session), isNull(c.takenByStaffId), gt(c.openedAt, since)),
      ),
    }));
    return ctx.json(waiting);
  });
}

export function registerCallStaffRoutes(
  app: Hono<StationEnv>,
  deps: DockRouteDeps,
  now: () => Date,
): void {
  const mayRead = requirePermission('orders.take');
  const mayAnswer = requirePermission('calls.answer');

  app.get('/calls', mayRead, async (ctx) => {
    const session = deps.getSession(ctx);
    const actor = requireActor(ctx);
    const tables = await deps.callDock(ctx, 'tables', tablesCalls).listTables({});
    const names = new Map(tables.ok ? tables.value.tables.map((t) => [t.tableId, t.name]) : []);

    const found = await deps.dataDb.withTenant(session, async (tx) => {
      const at = now();
      const calls = await loadOpenCalls(tx, session);
      const { approverMode } = await readQrSettings(tx, session);
      const mayDecide =
        can(actor.role, 'tables.manage') || (await mayApproveOrder(tx, actor, approverMode));
      const o = dkQrOrders;
      const overdue = await tx
        .select()
        .from(o)
        .where(
          and(
            eq(o.tenantId, session.tenantId),
            eq(o.status, 'waiting'),
            lte(o.sentAt, new Date(at.getTime() - REMIND_EVERY_MS)),
            gt(o.sentAt, new Date(at.getTime() - VISIT_HOURS * 3_600_000)),
          ),
        )
        .orderBy(asc(o.sentAt), asc(o.id))
        .limit(LISTED);
      const disputes = await openDisputes(tx, session);
      return { at, calls: calls.slice(0, LISTED), overdue, mayDecide, disputes };
    });

    const nameOf = (row: { placeId: string; placeName: string }) =>
      names.get(row.placeId) ?? row.placeName;
    return ctx.json({
      calls: found.calls.map((call) => ({
        callId: call.id,
        placeId: call.placeId,
        placeName: nameOf(call),
        sittingId: call.sittingId,
        reason: call.reason,
        note: call.note,
        openedAt: call.openedAt.toISOString(),
        takenByStaffId: call.takenByStaffId,
        alert: ALERTS[alertLevelAt(call, found.at)],
        ringsForMe: ringsFor(call, actor, found.at),
      })),
      overdueOrders: found.overdue.map((order) => ({
        orderId: order.id,
        placeId: order.placeId,
        placeName: nameOf(order),
        sentAt: order.sentAt.toISOString(),
        ringsForMe: found.mayDecide,
      })),
      /** The call that came with it rings. This stays until someone has sorted it out. */
      disputes: found.disputes.map((row) => ({
        disputeId: row.id,
        orderId: row.orderId,
        placeName: nameOf(row),
        lineName: row.lineName,
        openedAt: row.openedAt.toISOString(),
      })),
    });
  });

  app.post('/calls/:callId/take', mayAnswer, async (ctx) => {
    const session = deps.getSession(ctx);
    const staffId = actorStaffIdOf(requireActor(ctx));
    const callId = qrId.safeParse(ctx.req.param('callId'));
    if (!callId.success) throw new AppError('INVALID_RECORD_ID');
    const changeId = ctx.get('recordId');
    if (changeId === undefined) throw new AppError('RECORD_ID_REQUIRED');

    return refused(ctx, async () => {
      // A call has the name of one person on it, which a sign-in by email does not give.
      if (staffId === null) {
        throw new DockConflictError('pin_needed', 'Sign in with your PIN to take a call');
      }
      await deps.dataDb.withTenant(session, async (tx) => {
        const at = now();
        // One statement decides it: of two who tap together, the second finds it taken.
        const [taken] = await tx
          .update(c)
          .set({ takenAt: at, takenByStaffId: staffId, updatedAt: at })
          .where(and(isOpenCall(session), eq(c.id, callId.data), isNull(c.takenAt)))
          .returning();
        if (taken !== undefined) {
          await tellCall(tx, session, 'qr.call.taken', taken, changeId);
          return;
        }
        const [call] = await tx
          .select()
          .from(c)
          .where(and(eq(c.tenantId, session.tenantId), eq(c.id, callId.data)));
        if (call === undefined) throw new AppError('NOT_FOUND');
        if (call.takenByStaffId === staffId) return;
        if (call.takenByStaffId !== null) {
          throw new DockConflictError('already_taken', 'Someone else has got it', {
            takenByStaffId: call.takenByStaffId,
          });
        }
        throw new DockConflictError('call_closed', 'This call is over');
      });
      return ctx.json({ taken: true });
    });
  });

  app.post('/calls/:callId/done', mayAnswer, async (ctx) => {
    const session = deps.getSession(ctx);
    const staffId = actorStaffIdOf(requireActor(ctx));
    const callId = qrId.safeParse(ctx.req.param('callId'));
    if (!callId.success) throw new AppError('INVALID_RECORD_ID');
    const changeId = ctx.get('recordId');
    if (changeId === undefined) throw new AppError('RECORD_ID_REQUIRED');

    await deps.dataDb.withTenant(session, async (tx) => {
      const [call] = await tx
        .select({ id: c.id })
        .from(c)
        .where(and(eq(c.tenantId, session.tenantId), eq(c.id, callId.data)));
      if (call === undefined) throw new AppError('NOT_FOUND');
      await closeCalls(tx, session, eq(c.id, call.id), 'done', changeId, {
        now: now(),
        staffId,
      });
    });
    return ctx.json({ done: true });
  });

  app.get('/service', mayRead, async (ctx) => {
    const session = deps.getSession(ctx);
    return ctx.json(await deps.dataDb.withTenant(session, (tx) => readService(tx, session)));
  });

  app.put('/service', async (ctx) => {
    const session = deps.getSession(ctx);
    const actor = requireActor(ctx);
    // The counter and the manager, not each waiter.
    if (!can(actor.role, 'bills.issue') && !can(actor.role, 'tables.manage')) {
      throw new AppError('FORBIDDEN');
    }
    const input = await readJson(ctx, serviceBody);

    const service = await deps.dataDb.withTenant(session, async (tx) => {
      const mine = and(
        eq(dkQrService.tenantId, session.tenantId),
        sql`${dkQrService.id} = app.outlet_key()`,
      );
      // The row is made and locked first, so two who change it together take turns.
      await tx
        .insert(dkQrService)
        .values({ tenantId: session.tenantId, id: sql`app.outlet_key()` })
        .onConflictDoNothing();
      const [before] = await tx.select().from(dkQrService).where(mine).for('update');
      if (before === undefined) throw new AppError('DATABASE_ERROR');
      const next = {
        paused: input.paused ?? before.paused,
        waitMinutes: input.waitMinutes === undefined ? before.waitMinutes : input.waitMinutes,
      };
      await tx
        .update(dkQrService)
        .set({ ...next, updatedByStaffId: actorStaffIdOf(actor), updatedAt: now() })
        .where(mine);
      if (next.paused !== before.paused || next.waitMinutes !== before.waitMinutes) {
        tellVisits(session, qrManifest, session.tenantId, await openVisits(tx, session));
      }
      if (next.paused !== before.paused) {
        await recordActivity(tx, actor, {
          action: next.paused ? 'qr.orders_paused' : 'qr.orders_resumed',
          recordId: session.tenantId,
        });
      }
      tellScreens(session, qrManifest, session.tenantId);
      return next;
    });
    return ctx.json(service);
  });
}
