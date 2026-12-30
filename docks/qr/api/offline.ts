import type { Tx } from '@flicker/db';
import { menuCalls, type ChosenItem } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { defineSyncKind, SyncHold, type SyncContext } from '@flicker/station/offline/server';
import {
  confirmVisit,
  findCode,
  openVisitsAt,
  visitStartedAt,
  type DinerVisit,
} from '@flicker/station/public';
import { and, eq, inArray } from 'drizzle-orm';
import { dkQrCartItems, dkQrCarts, dkQrOrderLines, dkQrOrders } from '../db/schema';
import { SCANNED_KIND, scannedOrder } from '../offline-bodies';
import { findOpenCart, lockAndConfirmDinerPlace, orderLineRows, recordVisitLink } from './cart';
import {
  appendHistory,
  DockConflictError,
  logged,
  RetryLockError,
  sameJson,
  tellOrder,
} from './common';
import type { ResolvedPlace } from './places';

/**
 * A diner without internet showed their order as a code and a waiter scanned it. Here it becomes an
 * order that waits, like any other: nobody has accepted it, and Menu prices it again.
 *
 * The dishes keep the ids they have in the diner's cart. That is what makes a second scan, a second
 * device, and a diner who sends the same cart once the internet is back all end in one order.
 */
export const qrSyncKinds = [
  defineSyncKind({
    kind: SCANNED_KIND,
    dockId: 'qr',
    permission: 'orders.take',
    body: scannedOrder,
    async save(context, { code, visitId, note, items }) {
      const { tx, session, record, callDock, orderingStoppedAt } = context;
      const place = await findCode(tx, session, code);
      if (place === undefined) throw new SyncHold('qr_code_unknown');
      const visit: DinerVisit = { tenantId: session.tenantId, visitId, placeId: place.placeId };
      const resolved = await theirPlace(context, visit);

      const asked = items.map(
        ({ lineId, itemId, variantId, choices, amount, note }): ChosenItem => ({
          lineId,
          itemId,
          variantId,
          choices,
          amount,
          note,
        }),
      );
      const sorted = await notOrderedYet(tx, visit, resolved, asked);
      const review = sorted.differs ? { review: 'qr_dishes_differ' } : undefined;
      if (sorted.fresh.length === 0) return review;
      // Only for dishes that no order has yet, or staff would be told to order them a second time.
      // One scanned before that moment was sent, only not heard of yet.
      if (orderingStoppedAt && record.madeAt >= orderingStoppedAt) {
        throw new SyncHold('qr_ordering_off');
      }

      const menu = callDock('menu', menuCalls);
      const price = (list: ChosenItem[]) =>
        menu.priceItems({ channel: 'dine_in', items: list, agreed: [] });
      let fresh = sorted.fresh;
      let priced = await price(fresh);
      let leftOut = false;
      if (!priced.ok && priced.refusal.reason === 'items_refused' && context.accepted) {
        // A manager saw it: what can still be had goes on, and the rest does not hold it up.
        const refused = new Set(priced.refusal.problems.map((p) => p.lineId));
        fresh = fresh.filter((item) => !refused.has(item.lineId));
        leftOut = true;
        if (fresh.length === 0) throw new SyncHold('qr_items_changed');
        priced = await price(fresh);
      }
      if (!priced.ok) {
        throw new SyncHold(
          priced.refusal.reason === 'items_refused' ? 'qr_items_changed' : 'qr_menu_off',
        );
      }

      const now = new Date();
      // The device says when, so never before these guests came or later than now.
      const startedAt = await visitStartedAt(tx, visit);
      const scannedAt = new Date(
        Math.min(Math.max(record.madeAt.getTime(), startedAt.getTime()), now.getTime()),
      );
      const [order] = await tx
        .insert(dkQrOrders)
        .values({
          tenantId: visit.tenantId,
          id: record.id,
          placeId: resolved.placeId,
          placeKind: resolved.kind,
          placeName: resolved.name,
          placeOwner: resolved.owner,
          practice: resolved.practice,
          sittingId: resolved.sittingId,
          sentByVisitId: visit.visitId,
          channel: 'dine_in',
          status: 'waiting',
          storage: 'waiting',
          stage: 'waiting',
          note,
          totalPaise: priced.value.totalPaise,
          sentAt: now,
          scannedAt,
        })
        .returning();
      if (order === undefined) throw new AppError('DATABASE_ERROR');
      const lines = await tx
        .insert(dkQrOrderLines)
        .values(
          orderLineRows(
            visit,
            order.id,
            priced.value.lines,
            new Map(fresh.map((i) => [i.lineId, i])),
          ),
        )
        .returning();
      await takeFromCart(tx, visit, sorted.cart, fresh, order.id);
      await recordVisitLink(tx, visit, resolved.sittingId, sorted.cart.id);
      await appendHistory(tx, session, {
        orderId: order.id,
        action: 'sent_offline',
        // Who scanned it. The diner is on the order itself.
        actorKind: 'staff',
        actorId: context.staffId,
        order,
        lines,
      });
      await context.log({
        action: logged(order, 'order_scanned'),
        recordId: order.id,
        amountPaise: order.totalPaise,
      });
      await tellOrder(tx, session, 'qr.order.sent', order.id, record.id);
      return leftOut ? { review: 'qr_dishes_left_out' } : review;
    },
  }),
];

const TRIES = 5;

/** Where the party is now, locked. If they have left, nobody can be served, so it stays held. */
async function theirPlace(context: SyncContext, visit: DinerVisit): Promise<ResolvedPlace> {
  const { tx, callDock } = context;
  try {
    // First without locks, so that a code of guests who left does not wait for anyone.
    await confirmVisit(tx, visit);
    // The code says which table and which visit, and a made-up one may mix two tables.
    if (!(await openVisitsAt(tx, visit, [visit.placeId])).includes(visit.visitId)) {
      throw new SyncHold('qr_guests_left');
    }
    for (let i = 1; ; i++) {
      try {
        return await lockAndConfirmDinerPlace(tx, visit, callDock, { asTableClosed: true });
      } catch (err) {
        if (!(err instanceof RetryLockError) || i === TRIES) throw err;
      }
    }
  } catch (err) {
    if (err instanceof AppError && ['VISIT_ENDED', 'NOT_FOUND'].includes(err.code)) {
      throw new SyncHold('qr_guests_left');
    }
    if (err instanceof DockConflictError) throw new SyncHold('qr_guests_left');
    throw err;
  }
}

type Cart = typeof dkQrCarts.$inferSelect;

const asChosen = (i: Pick<ChosenItem, 'itemId' | 'variantId' | 'choices' | 'amount' | 'note'>) => [
  i.itemId,
  i.variantId,
  i.choices.map((c) => `${c.choiceId}:${c.count}`).sort(),
  i.amount.unit === 'piece' ? i.amount.count : `${i.amount.grams}g`,
  i.note,
];

/** Leaves out what is on an order already, and what the table took out of its cart since. */
async function notOrderedYet(
  tx: Tx,
  visit: DinerVisit,
  resolved: ResolvedPlace,
  asked: readonly ChosenItem[],
): Promise<{ readonly cart: Cart; readonly fresh: ChosenItem[]; readonly differs: boolean }> {
  const cart = await findOpenCart(tx, visit, resolved, 'create');
  if (cart === undefined) throw new AppError('CONFLICT');
  const ids = asked.map((i) => i.lineId);
  const l = dkQrOrderLines;
  const i = dkQrCartItems;
  const ordered = await tx
    .select()
    .from(l)
    .where(and(eq(l.tenantId, visit.tenantId), inArray(l.id, ids)));
  const inCarts = await tx
    .select()
    .from(i)
    .where(and(eq(i.tenantId, visit.tenantId), inArray(i.id, ids)));

  const fresh: ChosenItem[] = [];
  let differs = false;
  for (const item of asked) {
    const line = ordered.find((o) => o.id === item.lineId);
    if (line !== undefined) {
      if (!sameJson(asChosen({ ...line, choices: [...line.chosenChoices] }), asChosen(item))) {
        differs = true;
      }
      continue;
    }
    const saved = inCarts.find((c) => c.id === item.lineId);
    if (saved !== undefined && (saved.cartId !== cart.id || saved.state !== 'active')) {
      differs = true;
      continue;
    }
    fresh.push(item);
  }
  return { cart, fresh, differs };
}

/** They are on an order now, so the diner's phone must not send them again. */
async function takeFromCart(
  tx: Tx,
  visit: DinerVisit,
  cart: Cart,
  sent: readonly ChosenItem[],
  orderId: string,
): Promise<void> {
  const now = new Date();
  for (const { lineId, itemId, variantId, choices, amount, note } of sent) {
    const as = { variantId, choices, amount, note, state: 'sent' as const, sentOrderId: orderId };
    await tx
      .insert(dkQrCartItems)
      .values({
        tenantId: visit.tenantId,
        id: lineId,
        cartId: cart.id,
        itemId,
        addedByVisitId: visit.visitId,
        ...as,
      })
      .onConflictDoUpdate({
        target: [dkQrCartItems.tenantId, dkQrCartItems.id],
        set: { ...as, itemId, updatedAt: now },
      });
  }
  await tx
    .update(dkQrCarts)
    .set({ version: cart.version + 1, updatedAt: now })
    .where(and(eq(dkQrCarts.tenantId, visit.tenantId), eq(dkQrCarts.id, cart.id)));
}
