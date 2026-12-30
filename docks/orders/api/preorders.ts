/**
 * What staff do with pre-orders: see what is held for later and say yes to what diners sent. Also
 * the addresses that customers are given. Saving, sending and cancelling use the order routes.
 */
import type { TenantSession, Tx } from '@flicker/db';
import type { DockRouteDeps } from '@flicker/dock-sdk';
import { recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { getCustomers } from '@flicker/station/customers';
import { tellScreens } from '@flicker/station/live';
import { codesForPlaces, newPublicCode } from '@flicker/station/public';
import { can, getPrincipal, requirePermission } from '@flicker/station/staff';
import { and, eq, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import * as t from '../db/schema';
import { ordersManifest } from '../manifest';
import { findOrders, lockOrder, Refused, toStaffView, type Order } from './store';
import { tellDiners } from './watch';

/** More held orders than this are unheard of. The screen says if some are left out. */
const PREORDERS_LISTED = 200;

/** Sent by a diner, and nobody here has said yes yet. */
export const isRequest = ({ row }: Pick<Order, 'row'>): boolean =>
  row.stage === 'draft' && row.source === 'diner' && row.confirmedAt === null;

/** Kept for a later time, or sent by a diner and not yet sent on. */
const held = ({ tenantId }: TenantSession) =>
  and(
    eq(t.orders.tenantId, tenantId),
    eq(t.orders.stage, 'draft'),
    or(isNotNull(t.orders.pickupAt), eq(t.orders.source, 'diner')),
  ) as SQL;

/** The code in an order's own address, made the first time it is asked for. */
export async function statusCodeOf(tx: Tx, { tenantId }: TenantSession, orderId: string) {
  // Nobody outside is shown a practice order.
  const mine = and(
    eq(t.orders.tenantId, tenantId),
    eq(t.orders.id, orderId),
    eq(t.orders.practice, false),
  );
  await tx
    .update(t.orders)
    .set({ statusCode: newPublicCode() })
    .where(and(mine, isNull(t.orders.statusCode)));
  const [row] = await tx.select({ code: t.orders.statusCode }).from(t.orders).where(mine);
  if (row?.code == null) throw new AppError('NOT_FOUND');
  return row.code;
}

const linksInput = z.strictObject({ orderId: recordId.toLowerCase().nullable() });

export function registerPreorderRoutes(app: Hono<StationEnv>, deps: DockRouteDeps): void {
  const mayTake = requirePermission('orders.take');

  /** Soonest first; what was wanted as soon as possible before everything. */
  app.get('/preorders', async (c) => {
    const session = deps.getSession(c);
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    const body = await deps.dataDb.withTenant(session, async (tx) => {
      const found = await findOrders(tx, session, held(session));
      const sorted = found.sort(
        (a, b) => (a.row.pickupAt?.getTime() ?? 0) - (b.row.pickupAt?.getTime() ?? 0),
      );
      const shown = sorted.slice(0, PREORDERS_LISTED);
      // Names only for who may use the customer list. The number stays behind its own check.
      const ids = shown.flatMap((o) => (o.row.customerId === null ? [] : [o.row.customerId]));
      const people = can(principal.role, 'customers.use')
        ? await getCustomers(tx, session.tenantId, ids)
        : [];
      const names = new Map(people.map((p) => [p.id, p.name]));
      return {
        preorders: shown.map((o) => ({
          ...toStaffView(o),
          waiting: isRequest(o),
          customerName: names.get(o.row.customerId ?? '') ?? null,
          // What the diner typed, for the same people who may see the saved name.
          guestName: can(principal.role, 'customers.use') ? o.row.guestName : null,
        })),
        total: sorted.length,
      };
    });
    return c.json(body);
  });

  /** Says yes to a diner's order. It goes to the kitchen when staff send it. */
  app.post('/preorders/:id/accept', mayTake, async (c) => {
    const session = deps.getSession(c);
    const parsed = recordId.safeParse(c.req.param('id'));
    if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
    const id = parsed.data.toLowerCase();
    try {
      await deps.dataDb.withTenant(session, async (tx) => {
        const order = await lockOrder(tx, session, id);
        if (order.row.stage === 'cancelled') throw new Refused({ reason: 'order_closed' });
        if (!isRequest(order)) return;
        await tx
          .update(t.orders)
          .set({ confirmedAt: sql`now()`, updatedAt: sql`now()` })
          .where(and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.id, id)));
        tellScreens(session, ordersManifest, id);
        await tellDiners(tx, session, id);
      });
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
    return c.json({ ok: true });
  });

  /**
   * What the addresses for customers end with: the restaurant's own code, the same one its printed
   * menu has, and for one order its secret code. With no order it is for the pickup screen.
   */
  app.post('/links', mayTake, async (c) => {
    const session = deps.getSession(c);
    const { orderId } = await readJson(c, linksInput);
    const body = await deps.dataDb.withTenant(session, async (tx) => {
      const [place] = await codesForPlaces(tx, session, [session.tenantId]);
      if (place === undefined) throw new AppError('CONFLICT');
      return {
        code: place.code,
        status: orderId === null ? null : await statusCodeOf(tx, session, orderId),
      };
    });
    return c.json(body);
  });
}
