import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import { lockSittings, type DinerRouteDeps } from '@flicker/dock-sdk';
import {
  chosenItem,
  menuCalls,
  ordersCalls,
  recordId,
  tablesCalls,
  type ChosenItem,
  type PricedLine,
} from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { sendEvent, type CallDock } from '@flicker/station/events';
import { confirmVisit, type DinerVisit } from '@flicker/station/public';
import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import {
  dkQrCartItems,
  dkQrCarts,
  dkQrOrderLines,
  dkQrOrders,
  dkQrPlaces,
  dkQrSendRequests,
  dkQrVisitLinks,
} from '../db/schema';
import { qrManifest } from '../manifest';
import {
  appendHistory,
  conflictWithProblems,
  conflictWithReason,
  DockConflictError,
  ItemsRefusedError,
  MenuUnavailableError,
  noRepeats,
  pricedToOrderLine,
  qrAmount as amountSchema,
  qrId as idSchema,
  qrNote as noteSchema,
  readQrSettings,
  RetryLockError,
  runWithLockRetry,
  serializeOrder,
  uniqueIds,
} from './common';
import {
  findLocalPlace,
  isSittingEnded,
  resolvePlaceForDiner,
  upsertSittingMirror,
  type ResolvedPlace,
} from './places';

type CartRow = typeof dkQrCarts.$inferSelect;
type CartItemRow = typeof dkQrCartItems.$inferSelect;

const addCartItemBody = z.strictObject({
  item: chosenItem,
  expectedVersion: z.int().min(1).optional(),
});

const updateCartItemBody = z.strictObject({
  variantId: idSchema.nullable().optional(),
  choices: z
    .array(z.strictObject({ choiceId: idSchema, count: z.int().min(1).max(20) }))
    .max(50)
    .refine(
      noRepeats((c: { choiceId: string }) => c.choiceId),
      'The same choice is there twice',
    )
    .optional(),
  amount: amountSchema.optional(),
  note: noteSchema.optional(),
  expectedVersion: z.int().min(1).optional(),
});

const sendCartBody = z.strictObject({
  orderId: idSchema,
  note: noteSchema.optional(),
  cartVersion: z.int().min(1).optional(),
});

export function cartItemToChosen(item: CartItemRow): ChosenItem {
  return {
    lineId: item.id,
    itemId: item.itemId,
    variantId: item.variantId,
    choices: item.choices.map((ch) => ({ choiceId: ch.choiceId, count: ch.count })),
    amount: item.amount,
    note: item.note,
  };
}

/** Records that this anonymous visit belongs to this place/sitting/cart so sitting end ends it. */
export async function recordVisitLink(
  tx: Tx,
  visit: DinerVisit,
  sittingId: string | null,
  cartId: string | null,
): Promise<void> {
  await tx
    .insert(dkQrVisitLinks)
    .values({
      tenantId: visit.tenantId,
      id: visit.visitId,
      visitId: visit.visitId,
      placeId: visit.placeId,
      sittingId,
      cartId,
    })
    .onConflictDoUpdate({
      target: [dkQrVisitLinks.tenantId, dkQrVisitLinks.visitId],
      set: {
        ...(sittingId !== null
          ? { sittingId: sql`COALESCE(${dkQrVisitLinks.sittingId}, ${sittingId}::uuid)` }
          : {}),
        ...(cartId !== null ? { cartId } : {}),
        updatedAt: new Date(),
      },
    });
}

/** Checks that a visit's earlier sitting hasn't ended before allowing cart/order actions. */
export async function assertVisitSittingOpen(
  tx: Tx,
  visit: DinerVisit,
  callDock: CallDock,
  resolved: ResolvedPlace,
  options: { readonly asTableClosed?: boolean } = {},
): Promise<void> {
  const closedError = () =>
    options.asTableClosed === true
      ? new DockConflictError('table_closed', 'This table session has ended')
      : new AppError('VISIT_ENDED');
  if (resolved.sittingEnded) throw closedError();
  const [link] = await tx
    .select({ sittingId: dkQrVisitLinks.sittingId })
    .from(dkQrVisitLinks)
    .where(
      and(eq(dkQrVisitLinks.tenantId, visit.tenantId), eq(dkQrVisitLinks.visitId, visit.visitId)),
    );
  if (link?.sittingId != null) {
    if (await isSittingEnded(tx, visit, callDock, link.sittingId, resolved.owner)) {
      throw closedError();
    }
    if (
      resolved.sittingId !== null &&
      resolved.sittingId !== link.sittingId &&
      !resolved.mergedSittingIds.includes(link.sittingId)
    ) {
      throw closedError();
    }
  }
}

/**
 * Discovers candidate sittings without row locks, takes `lockSittings` FIRST, then `confirmVisit`,
 * then locks/re-reads the place and verifies no new sitting appeared while waiting (D-019).
 */
export async function lockAndConfirmDinerPlace(
  tx: Tx,
  visit: DinerVisit,
  callDock: CallDock,
  options: {
    readonly extraSittingIds?: readonly (string | null | undefined)[];
    readonly asTableClosed?: boolean;
  } = {},
): Promise<ResolvedPlace> {
  const [link] = await tx
    .select({ sittingId: dkQrVisitLinks.sittingId })
    .from(dkQrVisitLinks)
    .where(
      and(eq(dkQrVisitLinks.tenantId, visit.tenantId), eq(dkQrVisitLinks.visitId, visit.visitId)),
    );
  const localUnlocked = await findLocalPlace(tx, visit, visit.placeId);
  const discovered: (string | null | undefined)[] = [
    ...(options.extraSittingIds ?? []),
    link?.sittingId,
    localUnlocked?.sittingId,
  ];
  if (localUnlocked === undefined) {
    const tables = callDock('tables', tablesCalls);
    const byTable = await tables.readSitting({ by: { kind: 'table', tableId: visit.placeId } });
    const tableSittingId = byTable.ok ? byTable.value.sitting?.sittingId : undefined;
    if (byTable.ok && byTable.value.sitting !== null) {
      discovered.push(byTable.value.sitting.sittingId, ...byTable.value.sitting.mergedSittingIds);
    }
    if (link?.sittingId != null && link.sittingId !== tableSittingId) {
      const byLink = await tables.readSitting({
        by: { kind: 'sitting', sittingId: link.sittingId },
      });
      if (byLink.ok && byLink.value.sitting !== null) {
        discovered.push(byLink.value.sitting.sittingId, ...byLink.value.sitting.mergedSittingIds);
      }
    }
  }

  const lockedIds = uniqueIds(discovered);
  const lockedSet = new Set(lockedIds);
  if (lockedIds.length > 0) {
    await lockSittings(tx, visit, lockedIds);
  }

  await confirmVisit(tx, visit);

  const resolved = await resolvePlaceForDiner(tx, visit, callDock, visit.placeId, {
    lockLocal: true,
  });
  if (resolved.sittingId !== null && !lockedSet.has(resolved.sittingId)) {
    throw new RetryLockError();
  }
  if (resolved.owner === 'spot' && localUnlocked === undefined) {
    throw new RetryLockError();
  }
  if (resolved.owner === 'table' && localUnlocked !== undefined) {
    throw new RetryLockError();
  }

  await assertVisitSittingOpen(tx, visit, callDock, resolved, {
    asTableClosed: options.asTableClosed === true,
  });
  return resolved;
}

/** Finds or atomically creates the single open shared cart for a place or sitting, locked FOR UPDATE. */
export async function getOrCreateOpenCart(
  tx: Tx,
  session: TenantSession,
  placeId: string,
  sittingId: string | null,
  options: { readonly create?: boolean; readonly lock?: boolean } = {},
): Promise<CartRow | undefined> {
  const selectCart = async (whereSitting: string | null) => {
    const query = tx
      .select()
      .from(dkQrCarts)
      .where(
        and(
          eq(dkQrCarts.tenantId, session.tenantId),
          eq(dkQrCarts.status, 'open'),
          whereSitting !== null
            ? eq(dkQrCarts.sittingId, whereSitting)
            : and(eq(dkQrCarts.placeId, placeId), isNull(dkQrCarts.sittingId)),
        ),
      );
    const rows = options.lock === true ? await query.for('update') : await query;
    return rows[0];
  };

  if (sittingId !== null) {
    const bySitting = await selectCart(sittingId);
    if (bySitting !== undefined) return bySitting;
    // Claim an open pre-sitting cart at this place when its first sitting just started.
    const preSitting = await selectCart(null);
    if (preSitting !== undefined) {
      const [claimed] = await tx
        .update(dkQrCarts)
        .set({ sittingId, updatedAt: new Date() })
        .where(
          and(
            eq(dkQrCarts.tenantId, session.tenantId),
            eq(dkQrCarts.id, preSitting.id),
            eq(dkQrCarts.status, 'open'),
            isNull(dkQrCarts.sittingId),
          ),
        )
        .returning();
      if (claimed !== undefined) {
        await tx
          .update(dkQrVisitLinks)
          .set({ sittingId, updatedAt: new Date() })
          .where(
            and(
              eq(dkQrVisitLinks.tenantId, session.tenantId),
              eq(dkQrVisitLinks.cartId, claimed.id),
              isNull(dkQrVisitLinks.sittingId),
            ),
          );
        return claimed;
      }
      const retry = await selectCart(sittingId);
      if (retry !== undefined) return retry;
    }
  } else {
    const existing = await selectCart(null);
    if (existing !== undefined) return existing;
  }

  if (options.create !== true) return undefined;

  await tx
    .insert(dkQrCarts)
    .values({
      tenantId: session.tenantId,
      id: randomUUID(),
      placeId,
      sittingId,
      version: 1,
      status: 'open',
    })
    .onConflictDoNothing();

  return (sittingId !== null ? await selectCart(sittingId) : undefined) ?? (await selectCart(null));
}

async function loadActiveCartItems(
  tx: Tx,
  session: TenantSession,
  cartId: string,
): Promise<CartItemRow[]> {
  return tx
    .select()
    .from(dkQrCartItems)
    .where(
      and(
        eq(dkQrCartItems.tenantId, session.tenantId),
        eq(dkQrCartItems.cartId, cartId),
        eq(dkQrCartItems.state, 'active'),
      ),
    )
    .orderBy(asc(dkQrCartItems.createdAt), asc(dkQrCartItems.id));
}

async function serializeCart(
  tx: Tx,
  session: TenantSession,
  callDock: CallDock,
  visit: DinerVisit,
  resolved: ResolvedPlace,
  cart: CartRow | undefined,
) {
  if (cart === undefined) {
    return {
      cartId: null,
      placeId: resolved.placeId,
      placeName: resolved.name,
      sittingId: resolved.sittingId,
      version: 0,
      note: null,
      items: [],
      totalPaise: 0,
      problems: [],
    };
  }
  const items = await loadActiveCartItems(tx, session, cart.id);
  let pricedByLine = new Map<string, PricedLine>();
  let totalPaise = 0;
  let problems: readonly unknown[] = [];

  if (items.length > 0) {
    const menuAnswer = await callDock('menu', menuCalls).priceItems({
      channel: 'dine_in',
      items: items.map(cartItemToChosen),
      agreed: [],
    });
    if (menuAnswer.ok) {
      pricedByLine = new Map(menuAnswer.value.lines.map((l) => [l.lineId, l]));
      totalPaise = menuAnswer.value.totalPaise;
    } else if (menuAnswer.refusal.reason === 'items_refused') {
      problems = menuAnswer.refusal.problems;
    }
  }

  return {
    cartId: cart.id,
    placeId: resolved.placeId,
    placeName: resolved.name,
    sittingId: cart.sittingId ?? resolved.sittingId,
    version: cart.version,
    note: cart.note,
    items: items.map((item) => {
      const priced = pricedByLine.get(item.id);
      return {
        lineId: item.id,
        itemId: item.itemId,
        variantId: item.variantId,
        choices: item.choices,
        amount: item.amount,
        note: item.note,
        addedByMe: item.addedByVisitId === visit.visitId,
        price:
          priced !== undefined
            ? {
                name: priced.name,
                variantName: priced.variantName,
                choices: priced.choices,
                unitPaise: priced.unitPaise,
                linePaise: priced.linePaise,
                taxClass: priced.taxClass,
              }
            : null,
      };
    }),
    totalPaise,
    problems,
  };
}

async function priceOrThrow(callDock: CallDock, items: readonly ChosenItem[]) {
  const answer = await callDock('menu', menuCalls).priceItems({
    channel: 'dine_in',
    items: [...items],
    agreed: [],
  });
  if (!answer.ok) {
    if (answer.refusal.reason === 'items_refused') {
      throw new ItemsRefusedError(answer.refusal.problems);
    }
    throw new MenuUnavailableError();
  }
  return answer.value;
}

async function shouldAutoAccept(
  tx: Tx,
  session: TenantSession,
  acceptMode: 'every_order' | 'first_order',
  resolved: ResolvedPlace,
): Promise<boolean> {
  if (acceptMode !== 'first_order' || resolved.sittingId === null) return false;
  const sittingIds = [resolved.sittingId, ...resolved.mergedSittingIds];
  const [found] = await tx
    .select({ id: dkQrOrders.id })
    .from(dkQrOrders)
    .where(
      and(
        eq(dkQrOrders.tenantId, session.tenantId),
        eq(dkQrOrders.status, 'accepted'),
        inArray(dkQrOrders.sittingId, sittingIds),
      ),
    )
    .limit(1);
  return found !== undefined;
}

async function loadOrderWithLines(tx: Tx, session: TenantSession, orderId: string) {
  const [order] = await tx
    .select()
    .from(dkQrOrders)
    .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, orderId)));
  if (order === undefined) return undefined;
  const lines = await tx
    .select()
    .from(dkQrOrderLines)
    .where(and(eq(dkQrOrderLines.tenantId, session.tenantId), eq(dkQrOrderLines.orderId, orderId)))
    .orderBy(asc(dkQrOrderLines.createdAt), asc(dkQrOrderLines.id));
  return serializeOrder(order, lines);
}

export function registerCartDinerRoutes(app: Hono<StationEnv>, deps: DinerRouteDeps): void {
  app.get('/menu', async (c) => {
    const visit = deps.getVisit(c);
    const answer = await deps.callDock(c, 'menu', menuCalls).readMenu({ channel: 'dine_in' });
    if (!answer.ok) {
      throw new AppError('SERVICE_UNAVAILABLE');
    }
    // Keep anonymous visit link fresh when reading menu at this place.
    await deps.dataDb.withTenant(visit, async (tx) => {
      await confirmVisit(tx, visit);
      const resolved = await resolvePlaceForDiner(
        tx,
        visit,
        (dockId, contract) => deps.callDock(c, dockId, contract, tx),
        visit.placeId,
      );
      await assertVisitSittingOpen(
        tx,
        visit,
        (dockId, contract) => deps.callDock(c, dockId, contract, tx),
        resolved,
      );
      await recordVisitLink(tx, visit, resolved.sittingId, null);
    });
    return c.json(answer.value);
  });

  app.get('/cart', async (c) => {
    const visit = deps.getVisit(c);
    const cart = await deps.dataDb.withTenant(visit, async (tx) => {
      await confirmVisit(tx, visit);
      const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
      const resolved = await resolvePlaceForDiner(tx, visit, callDock, visit.placeId);
      await assertVisitSittingOpen(tx, visit, callDock, resolved);
      const openCart = await getOrCreateOpenCart(tx, visit, resolved.placeId, resolved.sittingId);
      await recordVisitLink(tx, visit, resolved.sittingId, openCart?.id ?? null);
      return serializeCart(tx, visit, callDock, visit, resolved, openCart);
    });
    return c.json({ cart });
  });

  app.post('/cart/items', async (c) => {
    const visit = deps.getVisit(c);
    const input = await readJson(c, addCartItemBody);

    try {
      const result = await runWithLockRetry(() =>
        deps.dataDb.withTenant(visit, async (tx) => {
          const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
          const resolved = await lockAndConfirmDinerPlace(tx, visit, callDock);
          const cart = await getOrCreateOpenCart(tx, visit, resolved.placeId, resolved.sittingId, {
            create: true,
            lock: true,
          });
          if (cart === undefined) throw new AppError('CONFLICT');

          // Idempotent replay check before version check so a retry after add returns 200.
          const [already] = await tx
            .select()
            .from(dkQrCartItems)
            .where(
              and(
                eq(dkQrCartItems.tenantId, visit.tenantId),
                eq(dkQrCartItems.id, input.item.lineId),
              ),
            );
          if (already !== undefined) {
            if (already.cartId !== cart.id || already.itemId !== input.item.itemId) {
              throw new DockConflictError('id_used', 'This line id is already used');
            }
            await recordVisitLink(tx, visit, cart.sittingId ?? resolved.sittingId, cart.id);
            return {
              replay: true,
              cart: await serializeCart(tx, visit, callDock, visit, resolved, cart),
            };
          }

          if (input.expectedVersion !== undefined && input.expectedVersion !== cart.version) {
            throw new DockConflictError('cart_changed', 'The cart changed; refresh and try again', {
              currentVersion: cart.version,
            });
          }

          // Validate against Menu so invalid choices or sold-out items are caught immediately.
          await priceOrThrow(callDock, [input.item]);

          await tx.insert(dkQrCartItems).values({
            tenantId: visit.tenantId,
            id: input.item.lineId,
            cartId: cart.id,
            itemId: input.item.itemId,
            variantId: input.item.variantId,
            choices: input.item.choices,
            amount: input.item.amount,
            note: input.item.note,
            addedByVisitId: visit.visitId,
            state: 'active',
          });

          const [bumped] = await tx
            .update(dkQrCarts)
            .set({ version: cart.version + 1, updatedAt: new Date() })
            .where(and(eq(dkQrCarts.tenantId, visit.tenantId), eq(dkQrCarts.id, cart.id)))
            .returning();
          await recordVisitLink(tx, visit, cart.sittingId ?? resolved.sittingId, cart.id);
          return {
            replay: false,
            cart: await serializeCart(tx, visit, callDock, visit, resolved, bumped ?? cart),
          };
        }),
      );
      if (result.replay) c.header('X-Idempotent-Replay', 'true');
      return c.json({ cart: result.cart }, result.replay ? 200 : 201);
    } catch (err) {
      if (err instanceof ItemsRefusedError) return conflictWithProblems(c, err.problems);
      if (err instanceof MenuUnavailableError) throw new AppError('SERVICE_UNAVAILABLE');
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });

  app.patch('/cart/items/:lineId', async (c) => {
    const visit = deps.getVisit(c);
    const lineId = recordId.safeParse(c.req.param('lineId'));
    if (!lineId.success) throw new AppError('INVALID_RECORD_ID');
    const input = await readJson(c, updateCartItemBody);

    try {
      const cart = await runWithLockRetry(() =>
        deps.dataDb.withTenant(visit, async (tx) => {
          const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
          const resolved = await lockAndConfirmDinerPlace(tx, visit, callDock);
          const openCart = await getOrCreateOpenCart(
            tx,
            visit,
            resolved.placeId,
            resolved.sittingId,
            {
              lock: true,
            },
          );
          if (openCart === undefined) throw new AppError('NOT_FOUND');

          if (input.expectedVersion !== undefined && input.expectedVersion !== openCart.version) {
            throw new DockConflictError('cart_changed', 'The cart changed; refresh and try again', {
              currentVersion: openCart.version,
            });
          }

          const [item] = await tx
            .select()
            .from(dkQrCartItems)
            .where(
              and(
                eq(dkQrCartItems.tenantId, visit.tenantId),
                eq(dkQrCartItems.cartId, openCart.id),
                eq(dkQrCartItems.id, lineId.data),
                eq(dkQrCartItems.state, 'active'),
              ),
            );
          if (item === undefined) throw new AppError('NOT_FOUND');

          const nextChosen: ChosenItem = {
            lineId: item.id,
            itemId: item.itemId,
            variantId: input.variantId !== undefined ? input.variantId : item.variantId,
            choices: input.choices !== undefined ? input.choices : item.choices,
            amount: input.amount !== undefined ? input.amount : item.amount,
            note: input.note !== undefined ? input.note : item.note,
          };
          await priceOrThrow(callDock, [nextChosen]);

          await tx
            .update(dkQrCartItems)
            .set({
              variantId: nextChosen.variantId,
              choices: nextChosen.choices,
              amount: nextChosen.amount,
              note: nextChosen.note,
              updatedAt: new Date(),
            })
            .where(and(eq(dkQrCartItems.tenantId, visit.tenantId), eq(dkQrCartItems.id, item.id)));

          const [bumped] = await tx
            .update(dkQrCarts)
            .set({ version: openCart.version + 1, updatedAt: new Date() })
            .where(and(eq(dkQrCarts.tenantId, visit.tenantId), eq(dkQrCarts.id, openCart.id)))
            .returning();
          await recordVisitLink(tx, visit, openCart.sittingId ?? resolved.sittingId, openCart.id);
          return serializeCart(tx, visit, callDock, visit, resolved, bumped ?? openCart);
        }),
      );
      return c.json({ cart });
    } catch (err) {
      if (err instanceof ItemsRefusedError) return conflictWithProblems(c, err.problems);
      if (err instanceof MenuUnavailableError) throw new AppError('SERVICE_UNAVAILABLE');
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });

  app.delete('/cart/items/:lineId', async (c) => {
    const visit = deps.getVisit(c);
    const lineId = recordId.safeParse(c.req.param('lineId'));
    if (!lineId.success) throw new AppError('INVALID_RECORD_ID');

    try {
      const cart = await runWithLockRetry(() =>
        deps.dataDb.withTenant(visit, async (tx) => {
          const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
          const resolved = await lockAndConfirmDinerPlace(tx, visit, callDock);
          const openCart = await getOrCreateOpenCart(
            tx,
            visit,
            resolved.placeId,
            resolved.sittingId,
            {
              lock: true,
            },
          );
          if (openCart === undefined) throw new AppError('NOT_FOUND');

          const [updated] = await tx
            .update(dkQrCartItems)
            .set({ state: 'removed', removedAt: new Date(), updatedAt: new Date() })
            .where(
              and(
                eq(dkQrCartItems.tenantId, visit.tenantId),
                eq(dkQrCartItems.cartId, openCart.id),
                eq(dkQrCartItems.id, lineId.data),
                eq(dkQrCartItems.state, 'active'),
              ),
            )
            .returning({ id: dkQrCartItems.id });
          if (updated === undefined) throw new AppError('NOT_FOUND');

          const [bumped] = await tx
            .update(dkQrCarts)
            .set({ version: openCart.version + 1, updatedAt: new Date() })
            .where(and(eq(dkQrCarts.tenantId, visit.tenantId), eq(dkQrCarts.id, openCart.id)))
            .returning();
          await recordVisitLink(tx, visit, openCart.sittingId ?? resolved.sittingId, openCart.id);
          return serializeCart(tx, visit, callDock, visit, resolved, bumped ?? openCart);
        }),
      );
      return c.json({ cart });
    } catch (err) {
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });

  app.post('/cart/send', async (c) => {
    const visit = deps.getVisit(c);
    const requestRecordId = c.get('recordId');
    if (requestRecordId === undefined) throw new AppError('RECORD_ID_REQUIRED');
    const input = await readJson(c, sendCartBody);

    try {
      const outcome = await runWithLockRetry(() =>
        deps.dataDb.withTenant(visit, async (tx) => {
          const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
          // Lock sittings FIRST, then confirmVisit, then lock/re-read place (D-019, L-073).
          const resolved = await lockAndConfirmDinerPlace(tx, visit, callDock, {
            asTableClosed: true,
          });

          // Exact retry of the same send request returns the original order.
          const [priorReq] = await tx
            .select({ orderId: dkQrSendRequests.orderId })
            .from(dkQrSendRequests)
            .where(
              and(
                eq(dkQrSendRequests.tenantId, visit.tenantId),
                eq(dkQrSendRequests.id, requestRecordId),
              ),
            );
          if (priorReq !== undefined) {
            if (priorReq.orderId !== input.orderId) {
              throw new DockConflictError('id_used', 'This request id is already used');
            }
            const existingOrder = await loadOrderWithLines(tx, visit, priorReq.orderId);
            if (existingOrder === undefined) throw new AppError('CONFLICT');
            return { order: existingOrder, replay: true, alreadySent: true };
          }

          const cart = await getOrCreateOpenCart(tx, visit, resolved.placeId, resolved.sittingId, {
            lock: true,
          });
          if (cart === undefined) {
            throw new DockConflictError('cart_empty', 'The cart is empty');
          }

          // Two phones pressing Send on the same cart version produce exactly one order.
          if (input.cartVersion !== undefined && input.cartVersion !== cart.version) {
            const [sentAtVersion] = await tx
              .select({ orderId: dkQrSendRequests.orderId })
              .from(dkQrSendRequests)
              .where(
                and(
                  eq(dkQrSendRequests.tenantId, visit.tenantId),
                  eq(dkQrSendRequests.cartId, cart.id),
                  eq(dkQrSendRequests.cartVersion, input.cartVersion),
                ),
              );
            if (sentAtVersion !== undefined) {
              const existingOrder = await loadOrderWithLines(tx, visit, sentAtVersion.orderId);
              if (existingOrder !== undefined) {
                return { order: existingOrder, replay: false, alreadySent: true };
              }
            }
            throw new DockConflictError('cart_changed', 'The cart changed; refresh and try again', {
              currentVersion: cart.version,
            });
          }

          const activeItems = await loadActiveCartItems(tx, visit, cart.id);
          if (activeItems.length === 0) {
            throw new DockConflictError('cart_empty', 'The cart is empty');
          }

          const [orderIdUsed] = await tx
            .select({ id: dkQrOrders.id })
            .from(dkQrOrders)
            .where(and(eq(dkQrOrders.tenantId, visit.tenantId), eq(dkQrOrders.id, input.orderId)));
          if (orderIdUsed !== undefined) {
            throw new DockConflictError('id_used', 'This order id is already used');
          }

          const settings = await readQrSettings(tx, visit);
          const sittingScope =
            resolved.sittingId !== null ? [resolved.sittingId, ...resolved.mergedSittingIds] : [];
          const [waitingCount] = await tx
            .select({ total: count() })
            .from(dkQrOrders)
            .where(
              and(
                eq(dkQrOrders.tenantId, visit.tenantId),
                eq(dkQrOrders.status, 'waiting'),
                sittingScope.length > 0
                  ? sql`(${dkQrOrders.placeId} = ${resolved.placeId}::uuid OR ${dkQrOrders.sittingId} = ANY (${sittingScope}::uuid[]))`
                  : eq(dkQrOrders.placeId, resolved.placeId),
              ),
            );
          const autoAccept = await shouldAutoAccept(tx, visit, settings.acceptMode, resolved);
          if (!autoAccept && (waitingCount?.total ?? 0) >= settings.maxWaitingPerPlace) {
            throw new DockConflictError(
              'waiting_limit_reached',
              'Too many orders are already waiting for staff at this place',
              { limit: settings.maxWaitingPerPlace },
            );
          }

          // Server computes prices from Menu; phones never send prices.
          const priced = await priceOrThrow(callDock, activeItems.map(cartItemToChosen));
          const now = new Date();
          let storage: 'waiting' | 'orders_dock' | 'kept' = 'waiting';
          let stage:
            | 'waiting'
            | 'accepted'
            | 'preparing'
            | 'ready'
            | 'served'
            | 'collected'
            | 'cancelled'
            | 'draft' = 'waiting';
          let acceptedAt: Date | null = null;

          if (autoAccept && resolved.sittingId !== null) {
            if (resolved.owner === 'table') {
              await upsertSittingMirror(tx, visit, {
                sittingId: resolved.sittingId,
                ownerKind: 'table',
                placeId: resolved.placeId,
                placeName: resolved.name,
              });
            } else {
              // Confirm local sitting hasn't been freed concurrently (place is locked FOR UPDATE).
              const [local] = await tx
                .select({ sittingId: dkQrPlaces.sittingId })
                .from(dkQrPlaces)
                .where(
                  and(eq(dkQrPlaces.tenantId, visit.tenantId), eq(dkQrPlaces.id, resolved.placeId)),
                );
              if (local?.sittingId !== resolved.sittingId) {
                throw new DockConflictError('table_closed', 'This table session has ended');
              }
            }

            const ordersAnswer = await callDock('orders', ordersCalls).takeOrder({
              changeId: input.orderId,
              orderId: input.orderId,
              channel: 'dine_in',
              place: {
                kind: resolved.owner,
                placeId: resolved.placeId,
                name: resolved.name,
                sittingId: resolved.sittingId,
              },
              note: input.note ?? cart.note ?? null,
              lines: priced.lines.map(pricedToOrderLine),
            });
            if (ordersAnswer.ok) {
              storage = 'orders_dock';
              stage = ordersAnswer.value.stage;
            } else if (ordersAnswer.refusal.reason === 'not_available') {
              storage = 'kept';
              stage = 'accepted';
            } else if (ordersAnswer.refusal.reason === 'table_closed') {
              throw new DockConflictError('table_closed', 'This table session has ended');
            } else {
              throw new DockConflictError(
                ordersAnswer.refusal.reason,
                'Orders dock could not take this order',
              );
            }
            acceptedAt = now;
          }

          const [order] = await tx
            .insert(dkQrOrders)
            .values({
              tenantId: visit.tenantId,
              id: input.orderId,
              placeId: resolved.placeId,
              placeKind: resolved.kind,
              placeName: resolved.name,
              placeOwner: resolved.owner,
              sittingId: resolved.sittingId,
              sentByVisitId: visit.visitId,
              channel: 'dine_in',
              status: autoAccept ? 'accepted' : 'waiting',
              storage,
              stage,
              markedPaid: false,
              note: input.note ?? cart.note ?? null,
              totalPaise: priced.totalPaise,
              autoAccepted: autoAccept,
              acceptedByKind: autoAccept ? 'auto' : null,
              acceptedByStaffId: null,
              acceptedAt,
              sentAt: now,
            })
            .returning();
          if (order === undefined) throw new AppError('DATABASE_ERROR');

          const activeByLineId = new Map(activeItems.map((item) => [item.id, item]));
          const insertedLines = await tx
            .insert(dkQrOrderLines)
            .values(
              priced.lines.map((line) => {
                const source = activeByLineId.get(line.lineId);
                return {
                  tenantId: visit.tenantId,
                  id: line.lineId,
                  orderId: order.id,
                  itemId: line.itemId,
                  categoryId: line.categoryId,
                  variantId: source?.variantId ?? null,
                  name: line.name,
                  variantName: line.variantName,
                  chosenChoices: source?.choices ?? [],
                  pricedChoices: line.choices,
                  parts: line.parts,
                  amount: line.amount,
                  unitPaise: line.unitPaise,
                  linePaise: line.linePaise,
                  taxClass: line.taxClass,
                  note: line.note,
                };
              }),
            )
            .returning();

          await tx.insert(dkQrSendRequests).values({
            tenantId: visit.tenantId,
            id: requestRecordId,
            cartId: cart.id,
            cartVersion: cart.version,
            orderId: order.id,
          });

          await tx
            .update(dkQrCartItems)
            .set({ state: 'sent', sentOrderId: order.id, updatedAt: now })
            .where(
              and(
                eq(dkQrCartItems.tenantId, visit.tenantId),
                eq(dkQrCartItems.cartId, cart.id),
                eq(dkQrCartItems.state, 'active'),
              ),
            );

          await tx
            .update(dkQrCarts)
            .set({ version: cart.version + 1, note: null, updatedAt: now })
            .where(and(eq(dkQrCarts.tenantId, visit.tenantId), eq(dkQrCarts.id, cart.id)));

          await recordVisitLink(tx, visit, resolved.sittingId, cart.id);

          await appendHistory(tx, visit, {
            orderId: order.id,
            action: 'sent',
            actorKind: 'diner',
            actorId: visit.visitId,
            order,
            lines: insertedLines,
          });
          await sendEvent(tx, visit, qrManifest, {
            type: 'qr.order.sent',
            recordId: order.id,
            changeId: requestRecordId,
          });

          if (autoAccept) {
            await appendHistory(tx, visit, {
              orderId: order.id,
              action: 'auto_accepted',
              actorKind: 'system',
              actorId: null,
              order,
              lines: insertedLines,
            });
            await sendEvent(tx, visit, qrManifest, {
              type: 'qr.order.accepted',
              recordId: order.id,
              changeId: requestRecordId,
            });
          }

          return { order: serializeOrder(order, insertedLines), replay: false, alreadySent: false };
        }),
      );

      if (outcome.replay) c.header('X-Idempotent-Replay', 'true');
      return c.json(
        { order: outcome.order, ...(outcome.alreadySent ? { alreadySent: true } : {}) },
        outcome.replay || outcome.alreadySent ? 200 : 201,
      );
    } catch (err) {
      if (err instanceof ItemsRefusedError) return conflictWithProblems(c, err.problems);
      if (err instanceof MenuUnavailableError) throw new AppError('SERVICE_UNAVAILABLE');
      if (err instanceof DockConflictError) {
        return conflictWithReason(c, err.reason, err.publicMessage, err.extra);
      }
      throw err;
    }
  });
}
