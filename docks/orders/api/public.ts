/**
 * What people without a sign-in may ask: where takeaway orders go, the status of the one order
 * whose code they hold, the numbers on the pickup screen, and sending a takeaway order.
 */
import type { TenantSession, Tx } from '@flicker/db';
import type { DinerRouteDeps, PublicRouteDeps, PublicRoutes } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { chosenItem, displayName, MAX_LINES, menuCalls, recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { addCustomerFromDiner } from '@flicker/station/customers';
import { tellScreens } from '@flicker/station/live';
import { confirmVisit } from '@flicker/station/public';
import { readSettings } from '@flicker/station/settings';
import { and, arrayContains, count, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import * as t from '../db/schema';
import { ordersManifest } from '../manifest';
import { amountPaise } from './input';
import { beginOrder, findSent, lockOrderIds, type Act } from './orders';
import { isRequest, statusCodeOf } from './preorders';
import { findOrders, Refused, refuse, tokenOf, type Order } from './store';
import { watch } from './watch';

/** How far ahead a diner may order. */
const DAYS_AHEAD = 7;
/** Orders that nobody has answered yet: from one phone number, and in the whole restaurant. */
const MAX_WAITING_EACH = 3;
const MAX_WAITING = 40;
/** A finished order's page works this much longer. */
const SHOWN_AFTER_MS = 24 * 60 * 60 * 1000;

export type CustomerStage =
  'requested' | 'scheduled' | 'payment' | 'accepted' | 'preparing' | 'ready' | 'done' | 'cancelled';

export function customerStage(order: Order): CustomerStage {
  if (isRequest(order)) return 'requested';
  const { stage } = order.row;
  if (stage === 'draft') return 'scheduled';
  if (stage === 'waiting') return 'payment';
  if (stage === 'served' || stage === 'collected') return 'done';
  return stage;
}

/** Nothing about who ordered, and nothing of any other order. */
export function toCustomerView(order: Order) {
  const { row } = order;
  return {
    token: tokenOf(row),
    stage: customerStage(order),
    pickupAt: row.pickupAt?.toISOString() ?? null,
    lines: order.lines
      .filter((l) => l.cancelled === null)
      .map((l) => ({
        name: l.variantName === null ? l.name : `${l.name} (${l.variantName})`,
        amount: l.amount,
      })),
    totalPaise: order.totalPaise,
    paid: order.marks.reduce((sum, m) => sum + m.amountPaise, 0) >= order.totalPaise,
  };
}
export type CustomerOrderView = ReturnType<typeof toCustomerView>;

export function registerOrdersPublicRoutes(app: PublicRoutes, deps: PublicRouteDeps): void {
  /** The restaurant's name, and whether takeaway orders are sent here. If not, to WhatsApp. */
  app.get('/place', async (c) => {
    const session = deps.getSession(c);
    const { restaurantName } = deps.getPlace(c);
    const { takeawayOrdersOnWhatsapp } = await deps.dataDb.withTenant(session, (tx) =>
      readSettings(tx, session, ordersManifest),
    );
    return c.json({
      restaurant: restaurantName,
      app: !takeawayOrdersOnWhatsapp && !deps.isOrderingStopped(c),
      docks: deps.guestDocks(c),
    });
  });
}

const preorderInput = z.strictObject({
  id: recordId.toLowerCase(),
  name: displayName,
  /** As typed. The customer list reads it. */
  phone: z.string().trim().min(6).max(20),
  /** Left out: as soon as it can be made. */
  pickupAt: z.iso.datetime().nullable(),
  lines: z.array(chosenItem).min(1).max(MAX_LINES),
  totalPaise: amountPaise,
  /** Earlier tries of this order, before something was changed on it, that got no answer. */
  replaces: z.array(recordId.toLowerCase()).max(20).default([]),
});

/**
 * One phone's tries of one order take turns, and only one of them is ever saved. A change after an
 * answer was lost must not become a second order, whichever of the two the server gets first.
 */
async function onlyOneTry(
  tx: Tx,
  { tenantId }: TenantSession,
  { id, replaces }: { readonly id: string; readonly replaces: readonly string[] },
): Promise<void> {
  const [later] = await tx
    .select({ id: t.orders.id })
    .from(t.orders)
    .where(and(eq(t.orders.tenantId, tenantId), arrayContains(t.orders.replaces, [id])))
    .limit(1);
  if (later !== undefined) refuse('replaced');
  if (replaces.length === 0) return;
  const [first] = await tx
    .select({ status: t.orders.statusCode })
    .from(t.orders)
    .where(
      and(
        eq(t.orders.tenantId, tenantId),
        inArray(t.orders.id, [...replaces]),
        eq(t.orders.source, 'diner'),
        // One that the restaurant turned down is no longer in the way.
        ne(t.orders.stage, 'cancelled'),
      ),
    )
    .limit(1);
  if (first !== undefined) refuse('already_here', { status: first.status });
}

async function countWaiting(
  tx: Tx,
  { tenantId }: TenantSession,
  { customerId, since }: { readonly customerId?: string; readonly since?: Date },
) {
  const [found] = await tx
    .select({ total: count() })
    .from(t.orders)
    .where(
      and(
        eq(t.orders.tenantId, tenantId),
        eq(t.orders.stage, 'draft'),
        eq(t.orders.source, 'diner'),
        isNull(t.orders.confirmedAt),
        customerId === undefined ? undefined : eq(t.orders.customerId, customerId),
        // So that old requests nobody cleared do not stop new diners.
        since === undefined ? undefined : gt(t.orders.placedAt, since),
      ),
    );
  return found?.total ?? 0;
}

export function registerOrdersDinerRoutes(
  app: Hono<StationEnv>,
  deps: DinerRouteDeps,
  now: () => Date,
): void {
  /** The one order whose code this is. */
  app.get('/status/:code', async (c) => {
    const { visitId } = deps.getVisit(c);
    const session = deps.getSession(c);
    const code = c.req.param('code') ?? '';
    const found = await deps.dataDb.withTenant(session, async (tx) => {
      const [order] = await findOrders(tx, session, eq(t.orders.statusCode, code));
      if (order === undefined) return undefined;
      const { closedAt } = order.row;
      if (closedAt !== null && now().getTime() - closedAt.getTime() > SHOWN_AFTER_MS) {
        return undefined;
      }
      // First, so that no change between reading and marking is missed.
      await watch(tx, session, visitId, order.row.id);
      const [fresh] = await findOrders(tx, session, eq(t.orders.id, order.row.id));
      return fresh;
    });
    if (found === undefined) throw new AppError('NOT_FOUND');
    return c.json({ order: toCustomerView(found) });
  });

  /** Token numbers only, of today: what is being made and what can be collected. */
  app.get('/board', async (c) => {
    const { visitId } = deps.getVisit(c);
    const session = deps.getSession(c);
    const rows = await deps.dataDb.withTenant(session, async (tx) => {
      await watch(tx, session, visitId, null);
      return tx
        .select({
          number: t.orders.number,
          numberLetter: t.orders.numberLetter,
          stage: t.orders.stage,
        })
        .from(t.orders)
        .where(
          and(
            eq(t.orders.tenantId, session.tenantId),
            eq(t.orders.numberDay, businessDate(now())),
            inArray(t.orders.stage, ['accepted', 'preparing', 'ready']),
          ),
        )
        .orderBy(t.orders.placedAt, t.orders.id)
        .limit(200);
    });
    const tokens = (ready: boolean) =>
      rows.filter((r) => (r.stage === 'ready') === ready).map((r) => tokenOf(r));
    return c.json({ ready: tokens(true), preparing: tokens(false) });
  });

  /**
   * A takeaway order from a diner's phone. It is held until staff say yes, so nothing reaches the
   * kitchen from outside. The order id decides what is a repeat.
   */
  app.post('/preorders', async (c) => {
    const visit = deps.getVisit(c);
    const session = deps.getSession(c);
    const input = await readJson(c, preorderInput);
    const at = now();
    try {
      const code = await deps.dataDb.withTenant(session, async (tx) => {
        await confirmVisit(tx, visit);
        const act: Act = {
          tx,
          session,
          changeId: input.id,
          at,
          source: 'diner',
          staffId: null,
          deviceId: null,
          offline: false,
          log: () => Promise.resolve(),
        };
        const { customerId } = await addCustomerFromDiner(tx, session.tenantId, {
          id: input.id,
          name: input.name,
          phone: input.phone,
        });
        const sent = {
          orderId: input.id,
          channel: 'parcel' as const,
          place: null,
          phone: { customerId, pickupAt: input.pickupAt },
          note: null,
          draft: true,
          lines: input.lines.map(({ lineId, itemId, amount, note }) => ({
            lineId,
            itemId,
            amount,
            note,
            course: null,
            hold: false,
          })),
        };
        await lockOrderIds(tx, session, [input.id, ...input.replaces]);
        // A repeat of an order that arrived is answered with its code, whatever has been chosen
        // since. Refused, the diner would order the same meal again on WhatsApp.
        if ((await findSent(act, sent)) === undefined) {
          await onlyOneTry(tx, session, input);
          const { takeawayOrdersOnWhatsapp } = await readSettings(tx, session, ordersManifest);
          // Throwing also undoes the customer that was just saved.
          if (takeawayOrdersOnWhatsapp || deps.isOrderingStopped(c)) refuse('app_off');
          if (input.pickupAt !== null) {
            const ahead = new Date(input.pickupAt).getTime() - at.getTime();
            if (ahead < -5 * 60_000 || ahead > DAYS_AHEAD * 86_400_000) refuse('wrong_time');
          }
          if (
            (await countWaiting(tx, session, { customerId })) >= MAX_WAITING_EACH ||
            (await countWaiting(tx, session, { since: new Date(at.getTime() - 86_400_000) })) >=
              MAX_WAITING
          ) {
            refuse('too_many');
          }
          const menu = deps.callDock(c, 'menu', menuCalls, tx);
          const priced = await menu.priceItems({
            channel: 'parcel',
            items: input.lines,
            agreed: [],
          });
          if (!priced.ok) {
            const { reason } = priced.refusal;
            refuse(reason === 'items_refused' ? reason : 'menu_is_off');
          }
          const lines = priced.value.lines.map((l) => ({ ...l, course: null, hold: false }));
          const total = lines.reduce((sum, l) => sum + l.linePaise, 0);
          if (total !== input.totalPaise) refuse('total_changed', { totalPaise: total });
          await beginOrder(
            act,
            {
              ...sent,
              lines,
              remindAt: input.pickupAt,
              token: null,
              accepted: false,
            },
            { counterPayFirst: false, kitchenAfterPayment: false },
          );
          await tx
            .update(t.orders)
            .set({
              guestName: input.name,
              ...(input.replaces.length > 0 ? { replaces: [...input.replaces] } : {}),
            })
            .where(and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.id, input.id)));
          tellScreens(session, ordersManifest, input.id);
        }
        return statusCodeOf(tx, session, input.id);
      });
      return c.json({ status: code });
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  });
}
