import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import { lockSittings, type DinerRouteDeps } from '@flicker/dock-sdk';
import {
  chosenItem,
  MAX_LINES,
  menuCalls,
  ordersCalls,
  recordId,
  tablesCalls,
  type ChosenItem,
  type OrderStage,
  type PricedLine,
} from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import type { CallDock } from '@flicker/station/events';
import { confirmVisit, openVisitsAt, type DinerVisit } from '@flicker/station/public';
import { and, asc, count, eq, inArray, isNull, ne, or, type SQL } from 'drizzle-orm';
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
  sendToKitchen,
  tellOrder,
  uniqueIds,
} from './common';
import { readService } from './calls/store';
import { showOneForDiner } from './changes/store';
import { tellPhones } from './phones';
import {
  findLocalPlace,
  sittingEndedAt,
  moveDishes,
  resolvePlaceForDiner,
  unseatedAt,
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

function sameAsSaved(saved: CartItemRow, sent: ChosenItem): boolean {
  const choices = (list: readonly { choiceId: string; count: number }[]) =>
    list
      .map((choice) => `${choice.choiceId}:${choice.count}`)
      .sort()
      .join();
  const amount = (a: ChosenItem['amount']) => (a.unit === 'piece' ? a.count : `${a.grams}g`);
  return (
    saved.variantId === sent.variantId &&
    saved.note === sent.note &&
    amount(saved.amount) === amount(sent.amount) &&
    choices(saved.choices) === choices(sent.choices)
  );
}

/** Records that this anonymous visit belongs to this place/sitting/cart so sitting end ends it. */
export async function recordVisitLink(
  tx: Tx,
  visit: DinerVisit,
  sittingId: string | null,
  cartId: string | null,
): Promise<void> {
  // A phone loads the menu and its table at the same moment, so two of these meet. An upsert names one
  // unique rule and is refused by the other one then. This way both rules are only waited for.
  const [added] = await tx
    .insert(dkQrVisitLinks)
    .values({
      tenantId: visit.tenantId,
      id: visit.visitId,
      visitId: visit.visitId,
      placeId: visit.placeId,
      sittingId,
      cartId,
    })
    .onConflictDoNothing()
    .returning({ id: dkQrVisitLinks.id });
  if (added !== undefined) return;
  await tx
    .update(dkQrVisitLinks)
    .set({
      ...(sittingId !== null ? { sittingId } : {}),
      ...(cartId !== null ? { cartId } : {}),
      updatedAt: new Date(),
    })
    .where(
      and(eq(dkQrVisitLinks.tenantId, visit.tenantId), eq(dkQrVisitLinks.visitId, visit.visitId)),
    );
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
    const endedAt = await sittingEndedAt(tx, visit, callDock, link.sittingId, resolved.owner);
    // Whoever scanned after the table was really freed is the next guest, not one of that party.
    if (
      endedAt !== null &&
      !(await openVisitsAt(tx, visit, [visit.placeId], { startedAfter: endedAt })).includes(
        visit.visitId,
      )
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
    const byTable = await tables.readSitting({
      by: { kind: 'table', tableId: visit.placeId, visitId: visit.visitId },
    });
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

  const resolved = await resolvePlaceForDiner(tx, visit, callDock, {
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

/** A cart that nobody touched for this long, at a table without a party, was left by someone else. */
const LEFT_BEHIND_MS = 2 * 3_600_000;

/** Nobody who used it is here any more: their table was freed, or the code replaced. */
async function wasLeftBehind(tx: Tx, session: TenantSession, cart: CartRow): Promise<boolean> {
  if (Date.now() - cart.updatedAt.getTime() > LEFT_BEHIND_MS) return true;
  const here = await openVisitsAt(tx, session, [cart.placeId]);
  const [user] = await tx
    .select({ id: dkQrVisitLinks.id })
    .from(dkQrVisitLinks)
    .where(
      and(
        eq(dkQrVisitLinks.tenantId, session.tenantId),
        eq(dkQrVisitLinks.cartId, cart.id),
        inArray(dkQrVisitLinks.visitId, here),
      ),
    )
    .limit(1);
  return user === undefined;
}

/** Priced dishes as the lines of an order, with what was chosen to get them. */
export const orderLineRows = (
  { tenantId }: TenantSession,
  orderId: string,
  lines: readonly PricedLine[],
  chosen: ReadonlyMap<string, Pick<ChosenItem, 'variantId' | 'choices'>>,
) =>
  lines.map((line) => ({
    tenantId,
    id: line.lineId,
    orderId,
    itemId: line.itemId,
    categoryId: line.categoryId,
    variantId: chosen.get(line.lineId)?.variantId ?? null,
    name: line.name,
    variantName: line.variantName,
    chosenChoices: chosen.get(line.lineId)?.choices ?? [],
    pricedChoices: line.choices,
    parts: line.parts,
    amount: line.amount,
    unitPaise: line.unitPaise,
    linePaise: line.linePaise,
    taxClass: line.taxClass,
    note: line.note,
  }));

type CartUse =
  /** Only looks, and changes nothing. */
  | 'read'
  /** Locks it, and takes over what was filled before the party was seated. */
  | 'change'
  /** As `change`, and makes one if there is none. */
  | 'create';

/** The one open cart that a party shares. Those who are not seated yet share one for each place. */
export async function findOpenCart(
  tx: Tx,
  visit: DinerVisit,
  {
    sittingId,
    moved,
    placeId: resolvedPlaceId,
  }: Pick<ResolvedPlace, 'sittingId' | 'moved' | 'placeId'>,
  use: CartUse,
): Promise<CartRow | undefined> {
  const c = dkQrCarts;
  const { tenantId, placeId, visitId } = visit;
  const find = async (which: SQL | undefined) => {
    const query = tx
      .select()
      .from(c)
      .where(and(eq(c.tenantId, tenantId), eq(c.status, 'open'), which));
    return (use === 'read' ? await query : await query.for('update'))[0];
  };
  const unseated = and(eq(c.placeId, placeId), isNull(c.sittingId));

  if (sittingId !== null) {
    const theirs = await find(eq(c.sittingId, sittingId));
    if (theirs !== undefined) return theirs;
  }

  let before = await find(unseated);
  if (before !== undefined && (await wasLeftBehind(tx, visit, before))) {
    if (use !== 'read') {
      await tx
        .update(c)
        .set({ status: 'closed', updatedAt: new Date() })
        .where(and(eq(c.tenantId, tenantId), eq(c.id, before.id)));
    }
    before = undefined;
  }
  if (before !== undefined && moved) {
    // They left this table. The cart there is theirs only if this phone used it.
    const [mine] = await tx
      .select({ id: dkQrVisitLinks.id })
      .from(dkQrVisitLinks)
      .where(
        and(
          eq(dkQrVisitLinks.tenantId, tenantId),
          eq(dkQrVisitLinks.visitId, visitId),
          eq(dkQrVisitLinks.cartId, before.id),
        ),
      );
    if (mine === undefined) before = undefined;
  }
  if (before !== undefined) {
    if (sittingId === null || use === 'read') return before;
    if (moved) {
      // They left before tables.sitting.started ran: take only this phone's active items so a
      // new guest's items at the old table are never pulled into the moved sitting.
      const [others] = await tx
        .select({ id: dkQrCartItems.id })
        .from(dkQrCartItems)
        .where(
          and(
            eq(dkQrCartItems.tenantId, tenantId),
            eq(dkQrCartItems.cartId, before.id),
            eq(dkQrCartItems.state, 'active'),
            ne(dkQrCartItems.addedByVisitId, visitId),
          ),
        )
        .limit(1);
      const joined = await moveDishes(
        tx,
        visit,
        before,
        { sittingId, placeId: resolvedPlaceId },
        others === undefined ? 'all' : [visitId],
      );
      await tx
        .update(dkQrVisitLinks)
        .set({ sittingId, cartId: joined, updatedAt: new Date() })
        .where(
          and(
            eq(dkQrVisitLinks.tenantId, tenantId),
            eq(dkQrVisitLinks.visitId, visitId),
            eq(dkQrVisitLinks.cartId, before.id),
          ),
        );
      return find(eq(c.id, joined));
    }
    const [claimed] = await tx
      .update(c)
      .set({ sittingId, updatedAt: new Date() })
      .where(and(eq(c.tenantId, tenantId), eq(c.id, before.id)))
      .returning();
    return claimed;
  }

  if (use !== 'create') return undefined;
  await tx
    .insert(c)
    .values({
      tenantId,
      id: randomUUID(),
      placeId: sittingId !== null ? resolvedPlaceId : placeId,
      sittingId,
    })
    .onConflictDoNothing();
  return find(sittingId !== null ? eq(c.sittingId, sittingId) : unseated);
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

/** One order holds this many lines, so a cart does too. */
export async function keepRoom(
  tx: Tx,
  session: TenantSession,
  cartId: string,
  more: number,
): Promise<void> {
  const there = await loadActiveCartItems(tx, session, cartId);
  if (there.length + more > MAX_LINES) {
    throw new DockConflictError('cart_full', 'The cart is full. Send it first', {
      limit: MAX_LINES,
    });
  }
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
  const ownOnly = cart.sittingId === null && resolved.moved;
  const loaded = await loadActiveCartItems(tx, session, cart.id);
  const items = ownOnly ? loaded.filter((item) => item.addedByVisitId === visit.visitId) : loaded;
  let pricedByLine = new Map<string, PricedLine>();
  let totalPaise = 0;
  let problems: readonly unknown[] = [];

  // Two full carts of parties that joined can be more than one order holds. Then sending says so.
  if (items.length > 0 && items.length <= MAX_LINES) {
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
    note: ownOnly ? null : cart.note,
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

/** The others at the table see the same cart. */
async function tellCartPhones(
  tx: Tx,
  session: TenantSession,
  resolved: ResolvedPlace,
  cart: CartRow,
): Promise<void> {
  await tellPhones(tx, session, cart.id, {
    placeIds: [resolved.placeId],
    sittingIds: [cart.sittingId, resolved.sittingId, ...resolved.mergedSittingIds],
  });
}

/** The cart as this phone sees it. Notes that the phone is here, so that it is told of changes. */
export async function readCart(
  tx: Tx,
  visit: DinerVisit,
  callDock: CallDock,
  resolved: ResolvedPlace,
) {
  const openCart = await findOpenCart(tx, visit, resolved, 'read');
  await recordVisitLink(tx, visit, resolved.sittingId, openCart?.id ?? null);
  return serializeCart(tx, visit, callDock, visit, resolved, openCart);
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
  return showOneForDiner(tx, session, order, lines);
}

/** Why a dish cannot be changed: it was ordered by now, or it is not there. */
async function notInCart(tx: Tx, visit: DinerVisit, lineId: string): Promise<Error> {
  const i = dkQrCartItems;
  const [sent] = await tx
    .select({ itemId: i.itemId })
    .from(i)
    .where(and(eq(i.tenantId, visit.tenantId), eq(i.id, lineId), eq(i.state, 'sent')));
  return sent === undefined
    ? new AppError('NOT_FOUND')
    : new DockConflictError('already_sent', 'This dish was already sent', sent);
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
      const resolved = await resolvePlaceForDiner(tx, visit, (dockId, contract) =>
        deps.callDock(c, dockId, contract, tx),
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
      const resolved = await resolvePlaceForDiner(tx, visit, callDock);
      await assertVisitSittingOpen(tx, visit, callDock, resolved);
      return readCart(tx, visit, callDock, resolved);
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
          const cart = await findOpenCart(tx, visit, resolved, 'create');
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
            if (!sameAsSaved(already, input.item)) {
              // The first try arrived, and the diner changed the dish before trying again.
              throw new DockConflictError(
                already.state === 'sent' ? 'already_sent' : 'line_differs',
                'This dish was added in another way',
              );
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

          await keepRoom(tx, visit, cart.id, 1);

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
          await tellCartPhones(tx, visit, resolved, cart);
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
          const openCart = await findOpenCart(tx, visit, resolved, 'change');
          if (openCart === undefined) throw await notInCart(tx, visit, lineId.data);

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
          if (item === undefined) throw await notInCart(tx, visit, lineId.data);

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
          await tellCartPhones(tx, visit, resolved, openCart);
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
          const openCart = await findOpenCart(tx, visit, resolved, 'change');
          if (openCart === undefined) throw await notInCart(tx, visit, lineId.data);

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
          if (updated === undefined) throw await notInCart(tx, visit, lineId.data);

          const [bumped] = await tx
            .update(dkQrCarts)
            .set({ version: openCart.version + 1, updatedAt: new Date() })
            .where(and(eq(dkQrCarts.tenantId, visit.tenantId), eq(dkQrCarts.id, openCart.id)))
            .returning();
          await recordVisitLink(tx, visit, openCart.sittingId ?? resolved.sittingId, openCart.id);
          await tellCartPhones(tx, visit, resolved, openCart);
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
          const sentBefore = async () => {
            const [priorReq] = await tx
              .select({ orderId: dkQrSendRequests.orderId })
              .from(dkQrSendRequests)
              .where(
                and(
                  eq(dkQrSendRequests.tenantId, visit.tenantId),
                  eq(dkQrSendRequests.id, requestRecordId),
                ),
              );
            if (priorReq === undefined) return undefined;
            if (priorReq.orderId !== input.orderId) {
              throw new DockConflictError('id_used', 'This request id is already used');
            }
            const existingOrder = await loadOrderWithLines(tx, visit, priorReq.orderId);
            if (existingOrder === undefined) throw new AppError('CONFLICT');
            return { order: existingOrder, replay: true, alreadySent: true };
          };
          const earlier = await sentBefore();
          if (earlier !== undefined) return earlier;

          const cart = await findOpenCart(tx, visit, resolved, 'change');
          // The first try may have been saved while this one waited for the cart.
          const meanwhile = await sentBefore();
          if (meanwhile !== undefined) return meanwhile;
          const theirs = input.cartVersion ?? cart?.version;
          // Two phones pressing Send on the same cart version produce exactly one order.
          if (cart !== undefined && theirs !== undefined && theirs !== cart.version) {
            const [sentAtVersion] = await tx
              .select({ orderId: dkQrSendRequests.orderId })
              .from(dkQrSendRequests)
              .where(
                and(
                  eq(dkQrSendRequests.tenantId, visit.tenantId),
                  eq(dkQrSendRequests.cartId, cart.id),
                  eq(dkQrSendRequests.cartVersion, theirs),
                ),
              );
            if (sentAtVersion !== undefined) {
              const existingOrder = await loadOrderWithLines(tx, visit, sentAtVersion.orderId);
              if (existingOrder !== undefined) {
                return { order: existingOrder, replay: false, alreadySent: true };
              }
            }
          }

          // From here on it is a new order.
          if (deps.isOrderingStopped(c)) {
            throw new DockConflictError('ordering_off', 'Ordering in the app is off just now');
          }
          if ((await readService(tx, visit)).paused) {
            throw new DockConflictError('orders_paused', 'QR orders are paused. Please tell staff');
          }
          if (cart === undefined) {
            throw new DockConflictError('cart_empty', 'The cart is empty');
          }
          if (theirs !== cart.version) {
            throw new DockConflictError('cart_changed', 'The cart changed; refresh and try again', {
              currentVersion: cart.version,
            });
          }

          const activeItems = await loadActiveCartItems(tx, visit, cart.id);
          if (activeItems.length === 0) {
            throw new DockConflictError('cart_empty', 'The cart is empty');
          }
          await keepRoom(tx, visit, cart.id, 0);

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
                or(
                  inArray(dkQrOrders.sittingId, sittingScope),
                  resolved.moved
                    ? and(isNull(dkQrOrders.sittingId), eq(dkQrOrders.sentByVisitId, visit.visitId))
                    : await unseatedAt(tx, visit, visit.placeId),
                ),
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
          let stage: OrderStage = 'waiting';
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
              ...(resolved.practice ? { practice: true } : {}),
            });
            if (ordersAnswer.ok) {
              storage = 'orders_dock';
              stage = ordersAnswer.value.stage;
            } else if (ordersAnswer.refusal.reason === 'not_available') {
              storage = 'kept';
              stage = 'accepted';
              await sendToKitchen(callDock, {
                orderId: input.orderId,
                label: resolved.name,
                practice: resolved.practice,
                note: input.note ?? cart.note ?? null,
                lines: priced.lines,
              });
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
              practice: resolved.practice,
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

          const insertedLines = await tx
            .insert(dkQrOrderLines)
            .values(
              orderLineRows(
                visit,
                order.id,
                priced.lines,
                new Map(activeItems.map((item) => [item.id, item])),
              ),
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
          await tellOrder(tx, visit, 'qr.order.sent', order.id, requestRecordId);

          if (autoAccept) {
            await appendHistory(tx, visit, {
              orderId: order.id,
              action: 'auto_accepted',
              actorKind: 'system',
              actorId: null,
              order,
              lines: insertedLines,
            });
            await tellOrder(tx, visit, 'qr.order.accepted', order.id, requestRecordId);
          }

          return {
            order: await showOneForDiner(tx, visit, order, insertedLines),
            replay: false,
            alreadySent: false,
          };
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
