import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import {
  lockSittings,
  pageInput,
  toPage,
  type DinerRouteDeps,
  type DockRouteDeps,
} from '@flicker/dock-sdk';
import {
  chosenItem,
  kitchenCalls,
  MAX_LINES,
  menuCalls,
  ordersCalls,
  orderStage,
  recordId,
  tablesCalls,
  type ChosenItem,
  type ItemState,
  type OrderStage,
  type OrderView,
  type PricedLine,
  type TablesCalls,
} from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import type { CallDock } from '@flicker/station/events';
import { confirmVisit, type DinerVisit } from '@flicker/station/public';
import { can, requirePermission, useApproval } from '@flicker/station/staff';
import { and, asc, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  dkQrCartItems,
  dkQrCarts,
  dkQrOrderLines,
  dkQrOrders,
  dkQrSuperWaiters,
} from '../db/schema';
import {
  assertVisitSittingOpen,
  findOpenCart,
  keepRoom,
  lockAndConfirmDinerPlace,
  recordVisitLink,
} from './cart';
import {
  actorKindOf,
  actorStaffIdOf,
  appendHistory,
  assertMayApprove,
  mayApproveOrder,
  chosenFromLine,
  conflictWithProblems,
  conflictWithReason,
  DockConflictError,
  ItemsRefusedError,
  KEPT_STAGE_ORDER,
  loadOrderHistory,
  loadOrderLines,
  MenuUnavailableError,
  noRepeats,
  pricedToOrderLine,
  qrId as idSchema,
  qrName as nameSchema,
  qrNote as noteSchema,
  readQrSettings,
  requireActor,
  RetryLockError,
  runWithLockRetry,
  sendToKitchen,
  serializeForDiner,
  serializeOrder,
  tellOrder,
  uniqueIds,
  type OrderLineRow,
  type OrderRow,
} from './common';
import { orderChanged } from './phones';
import {
  attachOpenCalls,
  attachOpenCart,
  ensureSpotSitting,
  findLocalPlace,
  isSittingEnded,
  resolvePlaceForDiner,
  type ResolvedPlace,
  senderHasLeft,
  tableOf,
  unseatedAt,
  upsertSittingMirror,
} from './places';

const withdrawBody = z.strictObject({
  restoreToCart: z.boolean().optional(),
});

const editOrderBody = z.strictObject({
  items: z
    .array(chosenItem)
    .min(1)
    .max(200)
    .refine(
      noRepeats((item: ChosenItem) => item.lineId),
      'The same line is there twice',
    ),
  note: noteSchema.optional(),
  reason: nameSchema.optional(),
  /** The revision the change was made from, so that it cannot undo someone else's. */
  expectedRevision: z.int().min(1).optional(),
});

const acceptOrderBody = z.strictObject({
  /** New prices that staff have seen, from `check-prices` or a refusal. Without it: as it was sent. */
  agreed: z
    .array(z.strictObject({ lineId: idSchema, linePaise: z.int().min(0), taxClass: nameSchema }))
    .max(MAX_LINES)
    .optional(),
  expectedRevision: z.int().min(1).optional(),
});

const rejectOrderBody = z.strictObject({
  reason: nameSchema,
});

/** Cancelling food the kitchen may be making needs a reason, and a manager's yes from most roles. */
const stageBody = z
  .strictObject({
    stage: orderStage,
    reason: nameSchema.optional(),
    approvalId: idSchema.nullable().optional(),
  })
  .refine((b) => b.stage !== 'cancelled' || b.reason !== undefined, 'Cancelling needs a reason');

const superWaiterBody = z.strictObject({
  active: z.boolean(),
});

const listOrdersQuery = pageInput.extend({
  status: z.enum(['waiting', 'accepted', 'rejected', 'withdrawn']).optional(),
  storage: z.enum(['waiting', 'orders_dock', 'kept', 'closed']).optional(),
  /** Only those kept here that are still open, so that a long day cannot push one off the list. */
  open: z.literal('kept').optional(),
  /** Longest waiting first, so that a full page never hides them. Newest first without it. */
  sort: z.literal('oldest').optional(),
  placeId: idSchema.optional(),
  sittingId: idSchema.optional(),
});

async function lockOrderForStaff(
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

/** A diner may not ask for the name of a table where nobody is seated yet, so staff's request does. */
async function nameUnseated(tables: TablesCalls, orders: readonly OrderRow[]): Promise<void> {
  if (!orders.some((o) => o.placeOwner === 'table' && o.sittingId === null)) return;
  const answer = await tables.listTables({});
  if (!answer.ok) return;
  const names = new Map(answer.value.tables.map((t) => [t.tableId, t.name]));
  for (const o of orders) {
    if (o.placeOwner === 'table' && o.sittingId === null) {
      o.placeName = names.get(o.placeId) ?? o.placeName;
    }
  }
}

function serializeHistory(row: {
  readonly id: string;
  readonly action: string;
  readonly actorKind: string;
  readonly actorId: string | null;
  readonly reason: string | null;
  readonly snapshot: Record<string, unknown>;
  readonly at: Date;
}) {
  return {
    historyId: row.id,
    action: row.action,
    actorKind: row.actorKind,
    actorId: row.actorId,
    reason: row.reason,
    snapshot: row.snapshot,
    at: row.at.toISOString(),
  };
}

function serializeLinesByOrder(lines: readonly OrderLineRow[]): Map<string, OrderLineRow[]> {
  const map = new Map<string, OrderLineRow[]>();
  for (const line of lines) {
    const existing = map.get(line.orderId);
    if (existing !== undefined) existing.push(line);
    else map.set(line.orderId, [line]);
  }
  return map;
}

/**
 * How far the food is: the order's stage from Orders where it holds the order, and each dish's state
 * from the kitchen. Without either, what this dock saved stands.
 */
async function withProgress(
  callDock: CallDock,
  orders: readonly ReturnType<typeof serializeForDiner>[],
) {
  const accepted = orders.filter((o) => o.status === 'accepted');
  const held = new Map<string, OrderView>();
  for (const order of accepted) {
    if (order.storage !== 'orders_dock') continue;
    const answer = await callDock('orders', ordersCalls).readOrder({ orderId: order.orderId });
    if (answer.ok) held.set(order.orderId, answer.value);
  }
  const states = new Map<string, ItemState>();
  const kitchenIds = accepted
    .filter((o) => {
      const stage = held.get(o.orderId)?.stage ?? o.stage;
      return stage !== 'cancelled' && stage !== 'collected';
    })
    .map((o) => o.orderId);
  for (let i = 0; i < kitchenIds.length; i += 500) {
    const answer = await callDock('kitchen', kitchenCalls).readItemStates({
      orderIds: kitchenIds.slice(i, i + 500),
    });
    if (answer.ok) for (const item of answer.value.items) states.set(item.lineId, item.state);
  }
  return orders.map((order) => {
    const saved = held.get(order.orderId);
    // Staff may have added or cancelled dishes there since this dock saved the order.
    const lines =
      saved?.lines.map((line) => ({
        lineId: line.lineId,
        name: line.name,
        variantName: line.variantName,
        amount: line.amount,
        linePaise: line.linePaise,
        taxClass: line.taxClass ?? '',
        // Why staff cancelled it is theirs, so only when.
        cancelled: line.cancelled && { at: line.cancelled.at },
      })) ?? order.lines;
    return {
      ...order,
      stage: saved?.stage ?? order.stage,
      totalPaise: saved?.totalPaise ?? order.totalPaise,
      lines: lines.map((line) => ({ ...line, state: states.get(line.lineId) ?? null })),
    };
  });
}

/** The orders that this phone may see. */
export async function readOrders(
  tx: Tx,
  visit: DinerVisit,
  callDock: CallDock,
  resolved: ResolvedPlace,
) {
  const sittingScope =
    resolved.sittingId !== null ? [resolved.sittingId, ...resolved.mergedSittingIds] : [];
  const orderRows = await tx
    .select()
    .from(dkQrOrders)
    .where(
      and(
        eq(dkQrOrders.tenantId, visit.tenantId),
        or(
          inArray(dkQrOrders.sittingId, sittingScope),
          // Sent before a waiter seated them: by this phone, or by others at the same table.
          and(isNull(dkQrOrders.sittingId), eq(dkQrOrders.sentByVisitId, visit.visitId)),
          ...(resolved.moved
            ? []
            : [and(eq(dkQrOrders.status, 'waiting'), await unseatedAt(tx, visit, visit.placeId))]),
        ),
      ),
    )
    .orderBy(desc(dkQrOrders.sentAt), desc(dkQrOrders.id))
    .limit(200);

  if (orderRows.length === 0) return [];
  const lineRows = await tx
    .select()
    .from(dkQrOrderLines)
    .where(
      and(
        eq(dkQrOrderLines.tenantId, visit.tenantId),
        inArray(
          dkQrOrderLines.orderId,
          orderRows.map((o) => o.id),
        ),
      ),
    )
    .orderBy(asc(dkQrOrderLines.createdAt), asc(dkQrOrderLines.id));
  const byOrder = serializeLinesByOrder(lineRows);
  return withProgress(
    callDock,
    orderRows.map((o) => serializeForDiner(o, byOrder.get(o.id) ?? [])),
  );
}

export function registerOrderDinerRoutes(app: Hono<StationEnv>, deps: DinerRouteDeps): void {
  app.get('/orders', async (c) => {
    const visit = deps.getVisit(c);
    const orders = await deps.dataDb.withTenant(visit, async (tx) => {
      await confirmVisit(tx, visit);
      const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
      const resolved = await resolvePlaceForDiner(tx, visit, callDock);
      await assertVisitSittingOpen(tx, visit, callDock, resolved);

      return readOrders(tx, visit, callDock, resolved);
    });
    return c.json({ orders });
  });

  app.post('/orders/:orderId/withdraw', async (c) => {
    const visit = deps.getVisit(c);
    const orderId = recordId.safeParse(c.req.param('orderId'));
    if (!orderId.success) throw new AppError('INVALID_RECORD_ID');
    const changeId = c.get('recordId') ?? randomUUID();
    const input = await readJson(c, withdrawBody);

    try {
      const outcome = await runWithLockRetry(() =>
        deps.dataDb.withTenant(visit, async (tx) => {
          const [unlockedOrder] = await tx
            .select({ sittingId: dkQrOrders.sittingId })
            .from(dkQrOrders)
            .where(and(eq(dkQrOrders.tenantId, visit.tenantId), eq(dkQrOrders.id, orderId.data)));

          const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
          const resolved = await lockAndConfirmDinerPlace(tx, visit, callDock, {
            extraSittingIds: [unlockedOrder?.sittingId],
          });

          const [order] = await tx
            .select()
            .from(dkQrOrders)
            .where(and(eq(dkQrOrders.tenantId, visit.tenantId), eq(dkQrOrders.id, orderId.data)))
            .for('update');
          if (order === undefined) throw new AppError('NOT_FOUND');

          // Ensure this order belongs to the diner's current place or sitting.
          const sittingScope =
            resolved.sittingId !== null ? [resolved.sittingId, ...resolved.mergedSittingIds] : [];
          const belongsHere =
            order.sittingId !== null
              ? sittingScope.includes(order.sittingId)
              : order.sentByVisitId === visit.visitId ||
                (!resolved.moved &&
                  order.placeId === visit.placeId &&
                  !(await senderHasLeft(tx, visit, order)));
          if (!belongsHere) throw new AppError('NOT_FOUND');

          if (order.status === 'withdrawn') {
            const lines = await loadOrderLines(tx, visit, order.id);
            return {
              replay: true,
              order: serializeForDiner(order, lines),
              restoredItems: 0,
            };
          }
          if (order.status === 'accepted') {
            throw new DockConflictError(
              'already_accepted',
              'This order has already been accepted by staff and cannot be withdrawn',
            );
          }
          if (order.status === 'rejected') {
            throw new DockConflictError('already_rejected', 'This order has already been rejected');
          }

          const now = new Date();
          const [updated] = await tx
            .update(dkQrOrders)
            .set({
              status: 'withdrawn',
              storage: 'closed',
              stage: 'cancelled',
              withdrawnAt: now,
              withdrawnByVisitId: visit.visitId,
              revision: order.revision + 1,
              updatedAt: now,
            })
            .where(and(eq(dkQrOrders.tenantId, visit.tenantId), eq(dkQrOrders.id, order.id)))
            .returning();
          if (updated === undefined) throw new AppError('DATABASE_ERROR');

          const lines = await loadOrderLines(tx, visit, order.id);
          let restoredItems = 0;
          if (input.restoreToCart === true) {
            const activeLines = lines.filter((l) => l.cancelledAt === null);
            if (activeLines.length > 0) {
              const cart = await findOpenCart(tx, visit, resolved, 'create');
              if (cart !== undefined) {
                await keepRoom(tx, visit, cart.id, activeLines.length);
                await tx.insert(dkQrCartItems).values(
                  activeLines.map((line) => ({
                    tenantId: visit.tenantId,
                    id: randomUUID(),
                    cartId: cart.id,
                    itemId: line.itemId,
                    variantId: line.variantId,
                    choices: line.chosenChoices,
                    amount: line.amount,
                    note: line.note,
                    addedByVisitId: visit.visitId,
                    state: 'active' as const,
                  })),
                );
                await tx
                  .update(dkQrCarts)
                  .set({ version: cart.version + 1, updatedAt: now })
                  .where(and(eq(dkQrCarts.tenantId, visit.tenantId), eq(dkQrCarts.id, cart.id)));
                await recordVisitLink(tx, visit, resolved.sittingId, cart.id);
                restoredItems = activeLines.length;
              }
            }
          }

          await appendHistory(tx, visit, {
            orderId: updated.id,
            action: 'withdrawn',
            actorKind: 'diner',
            actorId: visit.visitId,
            order: updated,
            lines,
          });
          await tellOrder(tx, visit, 'qr.order.withdrawn', updated.id, changeId);

          return {
            replay: false,
            order: serializeForDiner(updated, lines),
            restoredItems,
          };
        }),
      );

      if (outcome.replay) c.header('X-Idempotent-Replay', 'true');
      return c.json({ order: outcome.order, restoredItems: outcome.restoredItems });
    } catch (err) {
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });
}

export function registerOrderStaffRoutes(app: Hono<StationEnv>, deps: DockRouteDeps): void {
  const mayRead = requirePermission('orders.take');

  app.get('/orders', mayRead, async (c) => {
    const session = deps.getSession(c);
    const { after, limit, ...filter } = listOrdersQuery.parse(c.req.query());
    const paging = { after, limit };

    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const filters = [eq(dkQrOrders.tenantId, session.tenantId)];
      if (filter.status !== undefined) {
        filters.push(eq(dkQrOrders.status, filter.status));
      }
      if (filter.storage !== undefined) {
        filters.push(eq(dkQrOrders.storage, filter.storage));
      }
      if (filter.placeId !== undefined) {
        filters.push(eq(dkQrOrders.placeId, filter.placeId));
      }
      if (filter.sittingId !== undefined) {
        filters.push(eq(dkQrOrders.sittingId, filter.sittingId));
      }
      if (filter.open === 'kept') {
        filters.push(
          eq(dkQrOrders.status, 'accepted'),
          eq(dkQrOrders.storage, 'kept'),
          // `isOpenOrder` of the schemas, in SQL.
          sql`${dkQrOrders.stage} <> 'cancelled' AND NOT (${dkQrOrders.markedPaid} AND ${dkQrOrders.stage} IN ('served', 'collected'))`,
        );
      }
      const whereBase = and(...filters);

      let older;
      if (paging.after !== undefined) {
        const [last] = await tx
          .select({ at: sql<string>`${dkQrOrders.sentAt}::text` })
          .from(dkQrOrders)
          .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, paging.after)));
        if (last === undefined) throw new AppError('NOT_FOUND');
        const past = filter.sort === 'oldest' ? sql`>` : sql`<`;
        older = sql`(${dkQrOrders.sentAt}, ${dkQrOrders.id}) ${past} (${last.at}::timestamptz, ${paging.after}::uuid)`;
      }

      const found = await tx
        .select()
        .from(dkQrOrders)
        .where(and(whereBase, older))
        .orderBy(
          ...(filter.sort === 'oldest'
            ? [asc(dkQrOrders.sentAt), asc(dkQrOrders.id)]
            : [desc(dkQrOrders.sentAt), desc(dkQrOrders.id)]),
        )
        .limit(paging.limit + 1);
      const [counted] = await tx.select({ total: count() }).from(dkQrOrders).where(whereBase);
      const { rows, next } = toPage(found, paging.limit);
      const lineRows =
        rows.length > 0
          ? await tx
              .select()
              .from(dkQrOrderLines)
              .where(
                and(
                  eq(dkQrOrderLines.tenantId, session.tenantId),
                  inArray(
                    dkQrOrderLines.orderId,
                    rows.map((o) => o.id),
                  ),
                ),
              )
              .orderBy(asc(dkQrOrderLines.createdAt), asc(dkQrOrderLines.id))
          : [];
      const byOrder = serializeLinesByOrder(lineRows);
      await nameUnseated(deps.callDock(c, 'tables', tablesCalls, tx), rows);
      const { approverMode } = await readQrSettings(tx, session);
      return {
        /** So that a screen offers Accept only to those the server will let through. */
        mayDecide: await mayApproveOrder(tx, requireActor(c), approverMode),
        orders: rows.map((o) => serializeOrder(o, byOrder.get(o.id) ?? [])),
        total: counted?.total ?? 0,
        next,
      };
    });
    return c.json(page);
  });

  app.get('/orders/:orderId', mayRead, async (c) => {
    const session = deps.getSession(c);
    const orderId = recordId.safeParse(c.req.param('orderId'));
    if (!orderId.success) throw new AppError('INVALID_RECORD_ID');

    const result = await deps.dataDb.withTenant(session, async (tx) => {
      const [order] = await tx
        .select()
        .from(dkQrOrders)
        .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, orderId.data)));
      if (order === undefined) throw new AppError('NOT_FOUND');
      const lines = await loadOrderLines(tx, session, order.id);
      const history = await loadOrderHistory(tx, session, order.id);
      await nameUnseated(deps.callDock(c, 'tables', tablesCalls, tx), [order]);
      const { approverMode } = await readQrSettings(tx, session);
      return {
        mayDecide: await mayApproveOrder(tx, requireActor(c), approverMode),
        order: serializeOrder(order, lines),
        history: history.map(serializeHistory),
      };
    });
    return c.json(result);
  });

  app.get('/orders/:orderId/check-prices', mayRead, async (c) => {
    const session = deps.getSession(c);
    const orderId = recordId.safeParse(c.req.param('orderId'));
    if (!orderId.success) throw new AppError('INVALID_RECORD_ID');

    try {
      const result = await deps.dataDb.withTenant(session, async (tx) => {
        const [order] = await tx
          .select()
          .from(dkQrOrders)
          .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, orderId.data)));
        if (order === undefined) throw new AppError('NOT_FOUND');
        const lines = await loadOrderLines(tx, session, order.id);
        const activeLines = lines.filter((l) => l.cancelledAt === null);
        if (activeLines.length === 0) {
          return {
            ok: true as const,
            changed: false,
            problems: [],
            storedTotalPaise: order.totalPaise,
            totalPaise: 0,
            lines: [],
          };
        }
        const menuAnswer = await deps.callDock(c, 'menu', menuCalls, tx).priceItems({
          channel: order.channel,
          items: activeLines.map(chosenFromLine),
          agreed: activeLines.map((l) => ({
            lineId: l.id,
            linePaise: l.linePaise,
            taxClass: l.taxClass,
          })),
        });
        if (!menuAnswer.ok) {
          if (menuAnswer.refusal.reason === 'items_refused') {
            return {
              ok: false as const,
              changed: true,
              problems: menuAnswer.refusal.problems,
              storedTotalPaise: order.totalPaise,
            };
          }
          throw new MenuUnavailableError();
        }
        return {
          ok: true as const,
          changed: false,
          problems: [],
          storedTotalPaise: order.totalPaise,
          totalPaise: menuAnswer.value.totalPaise,
          lines: menuAnswer.value.lines,
        };
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof MenuUnavailableError) throw new AppError('SERVICE_UNAVAILABLE');
      throw err;
    }
  });

  app.patch('/orders/:orderId', mayRead, async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const orderId = recordId.safeParse(c.req.param('orderId'));
    if (!orderId.success) throw new AppError('INVALID_RECORD_ID');
    const input = await readJson(c, editOrderBody);

    try {
      const result = await runWithLockRetry(() =>
        deps.dataDb.withTenant(session, async (tx) => {
          const settings = await readQrSettings(tx, session);
          await assertMayApprove(tx, actor, settings.approverMode);
          const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
          const { order } = await lockOrderForStaff(tx, session, callDock, orderId.data);

          if (order.status === 'accepted') {
            throw new DockConflictError(
              'already_accepted',
              'Accepted orders cannot be edited here',
            );
          }
          if (order.status === 'rejected') {
            throw new DockConflictError('already_rejected', 'Rejected orders cannot be edited');
          }
          if (order.status === 'withdrawn') {
            throw new DockConflictError('already_withdrawn', 'Withdrawn orders cannot be edited');
          }
          if (input.expectedRevision !== undefined && input.expectedRevision !== order.revision) {
            throw new DockConflictError(
              'order_changed',
              'This order changed; refresh and try again',
              { currentRevision: order.revision },
            );
          }

          const existingLines = await loadOrderLines(tx, session, order.id);
          const existingById = new Map(existingLines.map((l) => [l.id, l]));
          const requestedIds = input.items.map((item) => item.lineId);

          // Refuse reusing a line id from another order or an already-cancelled line.
          const otherRows = await tx
            .select({ id: dkQrOrderLines.id, orderId: dkQrOrderLines.orderId })
            .from(dkQrOrderLines)
            .where(
              and(
                eq(dkQrOrderLines.tenantId, session.tenantId),
                inArray(dkQrOrderLines.id, requestedIds),
              ),
            );
          for (const row of otherRows) {
            if (row.orderId !== order.id) {
              throw new DockConflictError('id_used', 'This line id is already used');
            }
            const existing = existingById.get(row.id);
            if (existing?.cancelledAt != null) {
              throw new DockConflictError('id_used', 'A cancelled line id cannot be reused');
            }
          }

          const menuAnswer = await callDock('menu', menuCalls).priceItems({
            channel: order.channel,
            items: input.items,
            agreed: [],
          });
          if (!menuAnswer.ok) {
            if (menuAnswer.refusal.reason === 'items_refused') {
              throw new ItemsRefusedError(menuAnswer.refusal.problems);
            }
            throw new MenuUnavailableError();
          }

          const now = new Date();
          const chosenById = new Map(input.items.map((item) => [item.lineId, item]));
          const requestedSet = new Set(requestedIds);

          // Soft-cancel removed lines instead of deleting them so history is preserved.
          for (const existing of existingLines) {
            if (existing.cancelledAt === null && !requestedSet.has(existing.id)) {
              await tx
                .update(dkQrOrderLines)
                .set({
                  cancelledAt: now,
                  cancelledReason: input.reason ?? 'edited_by_staff',
                  updatedAt: now,
                })
                .where(
                  and(
                    eq(dkQrOrderLines.tenantId, session.tenantId),
                    eq(dkQrOrderLines.id, existing.id),
                  ),
                );
            }
          }

          for (const priced of menuAnswer.value.lines) {
            const source = chosenById.get(priced.lineId);
            if (existingById.has(priced.lineId)) {
              await tx
                .update(dkQrOrderLines)
                .set({
                  itemId: priced.itemId,
                  categoryId: priced.categoryId,
                  variantId: source?.variantId ?? null,
                  name: priced.name,
                  variantName: priced.variantName,
                  chosenChoices: source?.choices ?? [],
                  pricedChoices: priced.choices,
                  parts: priced.parts,
                  amount: priced.amount,
                  unitPaise: priced.unitPaise,
                  linePaise: priced.linePaise,
                  taxClass: priced.taxClass,
                  note: priced.note,
                  updatedAt: now,
                })
                .where(
                  and(
                    eq(dkQrOrderLines.tenantId, session.tenantId),
                    eq(dkQrOrderLines.id, priced.lineId),
                  ),
                );
            } else {
              await tx.insert(dkQrOrderLines).values({
                tenantId: session.tenantId,
                id: priced.lineId,
                orderId: order.id,
                itemId: priced.itemId,
                categoryId: priced.categoryId,
                variantId: source?.variantId ?? null,
                name: priced.name,
                variantName: priced.variantName,
                chosenChoices: source?.choices ?? [],
                pricedChoices: priced.choices,
                parts: priced.parts,
                amount: priced.amount,
                unitPaise: priced.unitPaise,
                linePaise: priced.linePaise,
                taxClass: priced.taxClass,
                note: priced.note,
              });
            }
          }

          const [updated] = await tx
            .update(dkQrOrders)
            .set({
              totalPaise: menuAnswer.value.totalPaise,
              note: input.note !== undefined ? input.note : order.note,
              editedAt: now,
              revision: order.revision + 1,
              updatedAt: now,
            })
            .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, order.id)))
            .returning();
          if (updated === undefined) throw new AppError('DATABASE_ERROR');

          const updatedLines = await loadOrderLines(tx, session, updated.id);
          await appendHistory(tx, session, {
            orderId: updated.id,
            action: 'edited',
            actorKind: actorKindOf(actor),
            actorId: actorStaffIdOf(actor),
            reason: input.reason ?? null,
            order: updated,
            lines: updatedLines,
          });
          await recordActivity(tx, actor, {
            action: 'qr.order_edited',
            recordId: updated.id,
            amountPaise: updated.totalPaise,
          });
          await orderChanged(tx, session, updated.id);
          return serializeOrder(updated, updatedLines);
        }),
      );
      return c.json({ order: result });
    } catch (err) {
      if (err instanceof ItemsRefusedError) return conflictWithProblems(c, err.problems);
      if (err instanceof MenuUnavailableError) throw new AppError('SERVICE_UNAVAILABLE');
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });

  app.post('/orders/:orderId/accept', mayRead, async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const orderId = recordId.safeParse(c.req.param('orderId'));
    if (!orderId.success) throw new AppError('INVALID_RECORD_ID');
    const changeId = c.get('recordId') ?? randomUUID();
    const input = await readJson(c, acceptOrderBody);

    try {
      const outcome = await runWithLockRetry(() =>
        deps.dataDb.withTenant(session, async (tx) => {
          const settings = await readQrSettings(tx, session);
          await assertMayApprove(tx, actor, settings.approverMode);
          const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
          const { order, localPlace, lockedSittingIds } = await lockOrderForStaff(
            tx,
            session,
            callDock,
            orderId.data,
          );

          if (order.status === 'accepted') {
            const lines = await loadOrderLines(tx, session, order.id);
            return { replay: true, order: serializeOrder(order, lines) };
          }
          if (order.status === 'withdrawn') {
            throw new DockConflictError(
              'already_withdrawn',
              'The diner already withdrew this order',
            );
          }
          if (order.status === 'rejected') {
            throw new DockConflictError('already_rejected', 'This order has already been rejected');
          }
          if (input.expectedRevision !== undefined && input.expectedRevision !== order.revision) {
            throw new DockConflictError(
              'order_changed',
              'This order changed; refresh and try again',
              { currentRevision: order.revision },
            );
          }

          // Refuse accepting onto an ended sitting or archived place (D-019).
          if (order.sittingId === null && (await senderHasLeft(tx, session, order))) {
            throw new DockConflictError('table_closed', 'The guests who sent this have left');
          }
          if (order.placeOwner === 'spot') {
            if (localPlace === undefined || !localPlace.active) {
              throw new DockConflictError('table_closed', 'This place is no longer open');
            }
            if (
              order.sittingId !== null &&
              (await isSittingEnded(tx, session, callDock, order.sittingId, 'spot'))
            ) {
              throw new DockConflictError('table_closed', 'This table session has ended');
            }
            if (
              order.sittingId !== null &&
              localPlace.sittingId !== null &&
              localPlace.sittingId !== order.sittingId
            ) {
              throw new DockConflictError('table_closed', 'This table session has ended');
            }
          } else if (order.sittingId !== null) {
            if (await isSittingEnded(tx, session, callDock, order.sittingId, 'table')) {
              throw new DockConflictError('table_closed', 'This table session has ended');
            }
          }

          const allLines = await loadOrderLines(tx, session, order.id);
          const activeLines = allLines.filter((l) => l.cancelledAt === null);
          if (activeLines.length === 0) {
            throw new DockConflictError('order_empty', 'This order has no active items');
          }

          // Server re-computes prices on accept; changed price or sold-out item blocks until resolved.
          const seen = new Map(input.agreed?.map((a) => [a.lineId, a]));
          const agreed = activeLines.map(
            (l) => seen.get(l.id) ?? { lineId: l.id, linePaise: l.linePaise, taxClass: l.taxClass },
          );
          const menuAnswer = await callDock('menu', menuCalls).priceItems({
            channel: order.channel,
            items: activeLines.map(chosenFromLine),
            agreed,
          });
          if (!menuAnswer.ok) {
            if (menuAnswer.refusal.reason === 'items_refused') {
              throw new ItemsRefusedError(menuAnswer.refusal.problems);
            }
            throw new MenuUnavailableError();
          }

          const now = new Date();
          const pricedByLine = new Map<string, PricedLine>(
            menuAnswer.value.lines.map((l) => [l.lineId, l]),
          );
          for (const line of activeLines) {
            const fresh = pricedByLine.get(line.id);
            if (fresh === undefined) continue;
            if (
              fresh.linePaise !== line.linePaise ||
              fresh.unitPaise !== line.unitPaise ||
              fresh.taxClass !== line.taxClass ||
              fresh.name !== line.name ||
              fresh.variantName !== line.variantName
            ) {
              await tx
                .update(dkQrOrderLines)
                .set({
                  name: fresh.name,
                  variantName: fresh.variantName,
                  pricedChoices: fresh.choices,
                  parts: fresh.parts,
                  unitPaise: fresh.unitPaise,
                  linePaise: fresh.linePaise,
                  taxClass: fresh.taxClass,
                  updatedAt: now,
                })
                .where(
                  and(
                    eq(dkQrOrderLines.tenantId, session.tenantId),
                    eq(dkQrOrderLines.id, line.id),
                  ),
                );
            }
          }

          let sittingId: string;
          let placeId = order.placeId;
          let placeName = order.placeName;
          if (order.placeOwner === 'spot') {
            if (localPlace === undefined) {
              throw new DockConflictError('table_closed', 'This place is no longer open');
            }
            placeName = localPlace.name;
            sittingId = await ensureSpotSitting(
              tx,
              session,
              localPlace,
              localPlace.sittingId ?? order.sittingId ?? randomUUID(),
            );
            await attachOpenCart(tx, session, localPlace.id, sittingId);
            await attachOpenCalls(tx, session, localPlace.id, sittingId, changeId);
          } else {
            const tables = callDock('tables', tablesCalls);
            // Sent before they were seated: Tables knows whose phone it is, also after they moved.
            const found = await tables.readSitting({
              by:
                order.sittingId !== null
                  ? { kind: 'sitting', sittingId: order.sittingId }
                  : { kind: 'table', tableId: order.placeId, visitId: order.sentByVisitId },
            });
            if (!found.ok && found.refusal.reason === 'not_found') {
              throw new DockConflictError('table_closed', 'This table is no longer open');
            }
            let party = found.ok ? found.value.sitting : null;
            if (party === null && order.sittingId === null) {
              const opened = await tables.openSitting({
                changeId: order.id,
                sittingId: randomUUID(),
                tableId: order.placeId,
              });
              if (!opened.ok) {
                const { reason } = opened.refusal;
                if (reason === 'not_available') {
                  throw new DockConflictError(
                    'tables_unavailable',
                    'Tables dock is off, so this table cannot open a sitting',
                  );
                }
                if (reason === 'not_found') {
                  throw new DockConflictError('table_closed', 'This table is no longer open');
                }
                throw new DockConflictError(reason, 'Could not open a sitting for this table');
              }
              party = opened.value.sitting;
            } else if (party !== null && !lockedSittingIds.has(party.sittingId)) {
              throw new RetryLockError();
            }
            if (party !== null) {
              if (party.endedAt !== null) {
                throw new DockConflictError('table_closed', 'This table session has ended');
              }
              const table = tableOf(party, order.placeId);
              sittingId = party.sittingId;
              placeId = table?.tableId ?? order.placeId;
              placeName = table?.name ?? order.placeName;
            } else if (order.sittingId !== null) {
              // Tables is not there any more. What it said before is all there is.
              sittingId = order.sittingId;
            } else {
              throw new RetryLockError();
            }
            await upsertSittingMirror(tx, session, {
              sittingId,
              ownerKind: 'table',
              placeId,
              placeName,
            });
          }

          let storage: 'orders_dock' | 'kept';
          let stage: OrderStage;
          const ordersAnswer = await callDock('orders', ordersCalls).takeOrder({
            changeId: order.id,
            orderId: order.id,
            channel: order.channel,
            place: {
              kind: order.placeOwner,
              placeId,
              name: placeName,
              sittingId,
            },
            note: order.note,
            lines: menuAnswer.value.lines.map(pricedToOrderLine),
          });
          if (ordersAnswer.ok) {
            storage = 'orders_dock';
            stage = ordersAnswer.value.stage;
          } else if (ordersAnswer.refusal.reason === 'not_available') {
            storage = 'kept';
            stage = 'accepted';
            await sendToKitchen(callDock, {
              orderId: order.id,
              label: placeName,
              note: order.note,
              lines: menuAnswer.value.lines,
            });
          } else if (ordersAnswer.refusal.reason === 'table_closed') {
            throw new DockConflictError('table_closed', 'This table session has ended');
          } else {
            throw new DockConflictError(
              ordersAnswer.refusal.reason,
              'Orders dock could not take this order',
            );
          }

          const [updated] = await tx
            .update(dkQrOrders)
            .set({
              sittingId,
              placeId,
              placeName,
              status: 'accepted',
              storage,
              stage,
              totalPaise: menuAnswer.value.totalPaise,
              acceptedByKind: actorKindOf(actor),
              acceptedByStaffId: actorStaffIdOf(actor),
              acceptedAt: now,
              revision: order.revision + 1,
              updatedAt: now,
            })
            .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, order.id)))
            .returning();
          if (updated === undefined) throw new AppError('DATABASE_ERROR');

          const finalLines = await loadOrderLines(tx, session, updated.id);
          await appendHistory(tx, session, {
            orderId: updated.id,
            action: 'accepted',
            actorKind: actorKindOf(actor),
            actorId: actorStaffIdOf(actor),
            order: updated,
            lines: finalLines,
          });
          await tellOrder(tx, session, 'qr.order.accepted', updated.id, changeId);
          await recordActivity(tx, actor, {
            action: 'qr.order_accepted',
            recordId: updated.id,
            amountPaise: updated.totalPaise,
            details: { storage, sittingId },
          });

          return { replay: false, order: serializeOrder(updated, finalLines) };
        }),
      );

      if (outcome.replay) c.header('X-Idempotent-Replay', 'true');
      return c.json({ order: outcome.order });
    } catch (err) {
      if (err instanceof ItemsRefusedError) return conflictWithProblems(c, err.problems);
      if (err instanceof MenuUnavailableError) throw new AppError('SERVICE_UNAVAILABLE');
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });

  app.post('/orders/:orderId/reject', mayRead, async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const orderId = recordId.safeParse(c.req.param('orderId'));
    if (!orderId.success) throw new AppError('INVALID_RECORD_ID');
    const changeId = c.get('recordId') ?? randomUUID();
    const input = await readJson(c, rejectOrderBody);

    try {
      const outcome = await runWithLockRetry(() =>
        deps.dataDb.withTenant(session, async (tx) => {
          const settings = await readQrSettings(tx, session);
          await assertMayApprove(tx, actor, settings.approverMode);
          const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
          const { order } = await lockOrderForStaff(tx, session, callDock, orderId.data);

          if (order.status === 'rejected') {
            if (order.rejectReason === input.reason) {
              const lines = await loadOrderLines(tx, session, order.id);
              return { replay: true, order: serializeOrder(order, lines) };
            }
            throw new DockConflictError('already_rejected', 'This order has already been rejected');
          }
          if (order.status === 'accepted') {
            throw new DockConflictError('already_accepted', 'This order has already been accepted');
          }
          if (order.status === 'withdrawn') {
            throw new DockConflictError(
              'already_withdrawn',
              'The diner already withdrew this order',
            );
          }

          const now = new Date();
          const [updated] = await tx
            .update(dkQrOrders)
            .set({
              status: 'rejected',
              storage: 'closed',
              stage: 'cancelled',
              rejectReason: input.reason,
              decidedByKind: actorKindOf(actor),
              decidedByStaffId: actorStaffIdOf(actor),
              rejectedAt: now,
              revision: order.revision + 1,
              updatedAt: now,
            })
            .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, order.id)))
            .returning();
          if (updated === undefined) throw new AppError('DATABASE_ERROR');

          const lines = await loadOrderLines(tx, session, updated.id);
          await appendHistory(tx, session, {
            orderId: updated.id,
            action: 'rejected',
            actorKind: actorKindOf(actor),
            actorId: actorStaffIdOf(actor),
            reason: input.reason,
            order: updated,
            lines,
          });
          await tellOrder(tx, session, 'qr.order.rejected', updated.id, changeId);
          await recordActivity(tx, actor, {
            action: 'qr.order_rejected',
            recordId: updated.id,
          });
          return { replay: false, order: serializeOrder(updated, lines) };
        }),
      );

      if (outcome.replay) c.header('X-Idempotent-Replay', 'true');
      return c.json({ order: outcome.order });
    } catch (err) {
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });

  app.patch('/orders/:orderId/stage', async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const orderId = recordId.safeParse(c.req.param('orderId'));
    if (!orderId.success) throw new AppError('INVALID_RECORD_ID');
    const changeId = c.get('recordId') ?? randomUUID();
    const input = await readJson(c, stageBody);
    const cooking = input.stage === 'preparing' || input.stage === 'ready';
    if (!can(actor.role, 'orders.take') && !(cooking && can(actor.role, 'kitchen.status'))) {
      throw new AppError('FORBIDDEN');
    }

    try {
      const outcome = await runWithLockRetry(() =>
        deps.dataDb.withTenant(session, async (tx) => {
          const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
          const { order } = await lockOrderForStaff(tx, session, callDock, orderId.data);
          if (order.storage !== 'kept') {
            throw new DockConflictError(
              'managed_by_orders',
              'This order stage is managed in the Orders dock',
            );
          }
          if (order.stage === input.stage) {
            const lines = await loadOrderLines(tx, session, order.id);
            return { replay: true, order: serializeOrder(order, lines) };
          }
          if (!KEPT_STAGE_ORDER[order.stage].includes(input.stage)) {
            throw new DockConflictError(
              'invalid_stage',
              `Cannot move order from ${order.stage} to ${input.stage}`,
            );
          }

          if (input.stage === 'cancelled') {
            const reason = input.reason ?? 'cancelled';
            let approvedBy: string | undefined;
            if (!can(actor.role, 'orders.cancel_accepted')) {
              if (actor.kind !== 'staff') throw new AppError('FORBIDDEN');
              if (input.approvalId == null) throw new AppError('APPROVAL_REQUIRED');
              ({ approvedBy } = await useApproval(tx, actor, {
                approvalId: input.approvalId,
                action: 'orders.cancel_accepted',
                recordId: order.id,
                amountPaise: order.totalPaise,
              }));
            }
            const lines = await loadOrderLines(tx, session, order.id);
            const stopped = await callDock('kitchen', kitchenCalls).cancelLines({
              changeId,
              orderId: order.id,
              lineIds: lines.filter((l) => l.cancelledAt === null).map((l) => l.id),
              reason,
            });
            if (!stopped.ok && stopped.refusal.reason !== 'not_available') {
              throw new DockConflictError(
                stopped.refusal.reason,
                'The kitchen could not stop this',
              );
            }
            await recordActivity(tx, actor, {
              action: 'qr.order_cancelled',
              recordId: order.id,
              amountPaise: order.totalPaise,
              ...(approvedBy !== undefined ? { approvedBy } : {}),
              details: { was: order.stage },
            });
          }

          const now = new Date();
          const [updated] = await tx
            .update(dkQrOrders)
            .set({ stage: input.stage, revision: order.revision + 1, updatedAt: now })
            .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, order.id)))
            .returning();
          if (updated === undefined) throw new AppError('DATABASE_ERROR');

          const lines = await loadOrderLines(tx, session, updated.id);
          await appendHistory(tx, session, {
            orderId: updated.id,
            action: 'stage_changed',
            actorKind: actorKindOf(actor),
            actorId: actorStaffIdOf(actor),
            reason: input.reason ?? null,
            order: updated,
            lines,
          });
          await tellOrder(tx, session, 'qr.order.stage_changed', updated.id, changeId);
          return { replay: false, order: serializeOrder(updated, lines) };
        }),
      );
      if (outcome.replay) c.header('X-Idempotent-Replay', 'true');
      return c.json({ order: outcome.order });
    } catch (err) {
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });

  app.post('/orders/:orderId/mark-paid', requirePermission('payments.collect'), async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const orderId = recordId.safeParse(c.req.param('orderId'));
    if (!orderId.success) throw new AppError('INVALID_RECORD_ID');
    const changeId = c.get('recordId') ?? randomUUID();

    try {
      const outcome = await runWithLockRetry(() =>
        deps.dataDb.withTenant(session, async (tx) => {
          const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
          const { order } = await lockOrderForStaff(tx, session, callDock, orderId.data);
          if (order.storage !== 'kept') {
            throw new DockConflictError(
              'managed_by_orders',
              'This order is managed in the Orders dock',
            );
          }
          if (order.stage === 'cancelled') {
            throw new DockConflictError('order_closed', 'This order was cancelled');
          }
          if (order.markedPaid) {
            const lines = await loadOrderLines(tx, session, order.id);
            return { replay: true, order: serializeOrder(order, lines) };
          }

          const now = new Date();
          const [updated] = await tx
            .update(dkQrOrders)
            .set({ markedPaid: true, revision: order.revision + 1, updatedAt: now })
            .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, order.id)))
            .returning();
          if (updated === undefined) throw new AppError('DATABASE_ERROR');

          const lines = await loadOrderLines(tx, session, updated.id);
          await appendHistory(tx, session, {
            orderId: updated.id,
            action: 'marked_paid',
            actorKind: actorKindOf(actor),
            actorId: actorStaffIdOf(actor),
            order: updated,
            lines,
          });
          await tellOrder(tx, session, 'qr.order.marked_paid', updated.id, changeId);
          await recordActivity(tx, actor, {
            action: 'qr.order_marked_paid',
            recordId: updated.id,
            amountPaise: updated.totalPaise,
          });
          return { replay: false, order: serializeOrder(updated, lines) };
        }),
      );
      if (outcome.replay) c.header('X-Idempotent-Replay', 'true');
      return c.json({ order: outcome.order });
    } catch (err) {
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });

  app.get('/super-waiters', mayRead, async (c) => {
    const session = deps.getSession(c);
    const rows = await deps.dataDb.withTenant(session, (tx) =>
      tx
        .select({
          staffId: dkQrSuperWaiters.staffId,
          active: dkQrSuperWaiters.active,
          updatedAt: dkQrSuperWaiters.updatedAt,
        })
        .from(dkQrSuperWaiters)
        .where(eq(dkQrSuperWaiters.tenantId, session.tenantId))
        .orderBy(asc(dkQrSuperWaiters.staffId)),
    );
    return c.json({
      superWaiters: rows.map((r) => ({
        staffId: r.staffId,
        active: r.active,
        updatedAt: r.updatedAt.toISOString(),
      })),
    });
  });

  app.put('/super-waiters/:staffId', requirePermission('docks.manage'), async (c) => {
    const actor = requireActor(c);
    const session = deps.getSession(c);
    const staffId = recordId.safeParse(c.req.param('staffId'));
    if (!staffId.success) throw new AppError('INVALID_RECORD_ID');
    const input = await readJson(c, superWaiterBody);

    const row = await deps.dataDb.withTenant(session, async (tx) => {
      const now = new Date();
      const [saved] = await tx
        .insert(dkQrSuperWaiters)
        .values({
          tenantId: session.tenantId,
          id: randomUUID(),
          staffId: staffId.data,
          active: input.active,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [dkQrSuperWaiters.tenantId, dkQrSuperWaiters.staffId],
          set: { active: input.active, updatedAt: now },
        })
        .returning();
      await recordActivity(tx, actor, {
        action: 'qr.super_waiter_updated',
        recordId: staffId.data,
        details: { active: input.active },
      });
      return saved;
    });
    return c.json({
      staffId: staffId.data,
      active: row?.active ?? input.active,
      updatedAt: (row?.updatedAt ?? new Date()).toISOString(),
    });
  });
}
