import type { DinerRouteDeps, DockRouteDeps } from '@flicker/dock-sdk';
import { chosenItem, MAX_LINES, recordId, type ChosenItem } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import type { CallDock } from '@flicker/station/events';
import { requirePermission } from '@flicker/station/staff';
import { and, count, eq, gte } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { dkQrOrderChanges, dkQrOrders } from '../../db/schema';
import {
  actorKindOf,
  actorStaffIdOf,
  assertMayApprove,
  conflictWithProblems,
  conflictWithReason,
  DockConflictError,
  ItemsRefusedError,
  loadOrderLines,
  logged,
  MenuUnavailableError,
  noRepeats,
  qrName,
  qrNote,
  readQrSettings,
  requireActor,
  runWithLockRetry,
} from '../common';
import { lockOrderForDiner, lockOrderForStaff } from '../locks';
import { orderChanged } from '../phones';
import { decideChange, proposeChange } from './changes';
import { showOneForDiner, showOneForStaff } from './store';

const ch = dkQrOrderChanges;

const proposeBody = z.strictObject({
  id: recordId,
  /** `edit`: the whole list as it should be, while the order waits. `add`: only what is new, after. */
  kind: z.enum(['edit', 'add']),
  items: z
    .array(chosenItem)
    .min(1)
    .max(MAX_LINES)
    .refine(
      noRepeats((item: ChosenItem) => item.lineId),
      'The same line is there twice',
    ),
  note: qrNote.optional(),
  reason: qrName.nullable().optional(),
  expectedRevision: z.int().min(1).optional(),
  /** The guests said yes to the waiter, who stands at the table. Without it their phones are asked. */
  confirmedAtTable: z.boolean().optional(),
});

const countQuery = z.strictObject({ days: z.coerce.number().int().min(1).max(366).default(30) });

function idIn(c: Context<StationEnv>, name: string): string {
  const id = recordId.safeParse(c.req.param(name));
  if (!id.success) throw new AppError('INVALID_RECORD_ID');
  return id.data;
}

async function answered(c: Context<StationEnv>, work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ItemsRefusedError) return conflictWithProblems(c, err.problems);
    if (err instanceof MenuUnavailableError) throw new AppError('SERVICE_UNAVAILABLE');
    if (err instanceof DockConflictError) {
      if (err.reason === 'not_found') throw new AppError('NOT_FOUND');
      return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
    }
    throw err;
  }
}

export function registerChangeDinerRoutes(app: Hono<StationEnv>, deps: DinerRouteDeps): void {
  for (const [path, decision] of [
    ['agree', 'agreed'],
    ['decline', 'declined'],
  ] as const) {
    app.post(`/orders/:orderId/changes/:changeId/${path}`, async (c) => {
      const visit = deps.getVisit(c);
      const orderId = idIn(c, 'orderId');
      const changeId = idIn(c, 'changeId');
      return answered(c, async () => {
        const { order, replay } = await runWithLockRetry(() =>
          deps.dataDb.withTenant(visit, async (tx) => {
            const callDock: CallDock = (id, contract) => deps.callDock(c, id, contract, tx);
            const found = await lockOrderForDiner(tx, visit, callDock, orderId);
            const done = await decideChange(tx, visit, callDock, found.order, changeId, decision, {
              kind: 'diner',
              id: visit.visitId,
            });
            if (!done.replay) await orderChanged(tx, visit, orderId);
            const lines = await loadOrderLines(tx, visit, orderId);
            return {
              replay: done.replay,
              order: await showOneForDiner(tx, visit, done.order, lines),
            };
          }),
        );
        if (replay) c.header('X-Idempotent-Replay', 'true');
        return c.json({ order });
      });
    });
  }
}

export function registerChangeStaffRoutes(app: Hono<StationEnv>, deps: DockRouteDeps): void {
  const mayRead = requirePermission('orders.take');

  app.post('/orders/:orderId/changes', mayRead, async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const orderId = idIn(c, 'orderId');
    const input = await readJson(c, proposeBody);
    return answered(c, async () => {
      const { order, replay } = await runWithLockRetry(() =>
        deps.dataDb.withTenant(session, async (tx) => {
          const { approverMode } = await readQrSettings(tx, session);
          await assertMayApprove(tx, actor, approverMode);
          const callDock: CallDock = (id, contract) => deps.callDock(c, id, contract, tx);
          const found = await lockOrderForStaff(tx, session, callDock, orderId);
          let current = found.order;
          const show = async (replay: boolean) => ({
            replay,
            order: await showOneForStaff(
              tx,
              session,
              current,
              await loadOrderLines(tx, session, orderId),
            ),
          });

          const [sent] = await tx
            .select({ orderId: ch.orderId })
            .from(ch)
            .where(and(eq(ch.tenantId, session.tenantId), eq(ch.id, input.id)));
          if (sent !== undefined) {
            if (sent.orderId === orderId) return show(true);
            throw new DockConflictError('id_used', 'This change id is already used');
          }
          if (current.status === 'rejected') {
            throw new DockConflictError('already_rejected', 'This order was rejected');
          }
          if (current.status === 'withdrawn') {
            throw new DockConflictError('already_withdrawn', 'The diner withdrew this order');
          }
          if (current.status === 'accepted' && input.kind === 'edit') {
            throw new DockConflictError('already_accepted', 'This order was accepted');
          }
          if (
            (current.status === 'waiting' && input.kind === 'add') ||
            (input.expectedRevision !== undefined && input.expectedRevision !== current.revision)
          ) {
            throw new DockConflictError(
              'order_changed',
              'This order changed; refresh and try again',
              { currentRevision: current.revision },
            );
          }

          const by = { kind: actorKindOf(actor), staffId: actorStaffIdOf(actor) };
          const change = await proposeChange(tx, session, callDock, current, {
            changeId: input.id,
            kind: input.kind,
            items: input.items,
            note: input.note,
            reason: input.reason ?? null,
            by,
          });
          current = { ...current, revision: current.revision + 1 };
          if (input.confirmedAtTable === true) {
            ({ order: current } = await decideChange(
              tx,
              session,
              callDock,
              current,
              change.id,
              'confirmed_at_table',
              { kind: by.kind, id: by.staffId },
            ));
          }
          await recordActivity(tx, actor, {
            action:
              input.confirmedAtTable === true
                ? logged(current, 'change_confirmed_at_table')
                : logged(current, 'change_proposed'),
            recordId: orderId,
            amountPaise: change.totalPaise,
          });
          await orderChanged(tx, session, orderId);
          return show(false);
        }),
      );
      if (replay) c.header('X-Idempotent-Replay', 'true');
      return c.json({ order }, replay ? 200 : 201);
    });
  });

  for (const [path, decision] of [
    ['confirm', 'confirmed_at_table'],
    ['withdraw', 'withdrawn'],
  ] as const) {
    app.post(`/orders/:orderId/changes/:changeId/${path}`, mayRead, async (c) => {
      const actor = requireActor(c);
      const session = deps.getSession(c);
      const orderId = idIn(c, 'orderId');
      const changeId = idIn(c, 'changeId');
      return answered(c, async () => {
        const { order, replay } = await runWithLockRetry(() =>
          deps.dataDb.withTenant(session, async (tx) => {
            const { approverMode } = await readQrSettings(tx, session);
            await assertMayApprove(tx, actor, approverMode);
            const callDock: CallDock = (id, contract) => deps.callDock(c, id, contract, tx);
            const found = await lockOrderForStaff(tx, session, callDock, orderId);
            const done = await decideChange(
              tx,
              session,
              callDock,
              found.order,
              changeId,
              decision,
              { kind: actorKindOf(actor), id: actorStaffIdOf(actor) },
            );
            if (!done.replay) {
              if (decision === 'confirmed_at_table') {
                await recordActivity(tx, actor, {
                  action: logged(done.order, 'change_confirmed_at_table'),
                  recordId: orderId,
                  amountPaise: done.order.totalPaise,
                });
              }
              await orderChanged(tx, session, orderId);
            }
            const lines = await loadOrderLines(tx, session, orderId);
            return {
              replay: done.replay,
              order: await showOneForStaff(tx, session, done.order, lines),
            };
          }),
        );
        if (replay) c.header('X-Idempotent-Replay', 'true');
        return c.json({ order });
      });
    });
  }

  /** How often guests answered on their phone, and how often staff answered for them. */
  app.get('/changes/summary', requirePermission('reports.view'), async (c) => {
    const session = deps.getSession(c);
    const { days } = countQuery.parse(c.req.query());
    const rows = await deps.dataDb.withTenant(session, (tx) =>
      tx
        .select({ status: ch.status, total: count() })
        .from(ch)
        .innerJoin(
          dkQrOrders,
          and(eq(dkQrOrders.tenantId, ch.tenantId), eq(dkQrOrders.id, ch.orderId)),
        )
        .where(
          and(
            eq(ch.tenantId, session.tenantId),
            // Answers to practice orders say nothing about guests.
            eq(dkQrOrders.practice, false),
            gte(ch.decidedAt, new Date(Date.now() - days * 86_400_000)),
          ),
        )
        .groupBy(ch.status),
    );
    const of = (status: string) => rows.find((r) => r.status === status)?.total ?? 0;
    return c.json({
      days,
      agreedOnPhone: of('agreed'),
      confirmedAtTable: of('confirmed_at_table'),
      declined: of('declined'),
    });
  });
}
