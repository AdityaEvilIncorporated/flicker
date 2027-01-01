import type { DinerRouteDeps } from '@flicker/dock-sdk';
import { paymentsCalls } from '@flicker/schemas';
import type { StationEnv } from '@flicker/station';
import type { CallDock } from '@flicker/station/events';
import { confirmVisit } from '@flicker/station/public';
import type { Hono } from 'hono';
import { forDiner, theirs } from './calls/routes';
import { loadOpenCalls, readService } from './calls/store';
import { assertVisitSittingOpen, readCart } from './cart';
import { readOrders } from './orders';
import { resolvePlaceForDiner } from './places';

/**
 * Everything a diner's open page shows that can change, in one answer. A phone asks each time it is
 * told of a change, and every request counts towards a daily limit shared by all restaurants.
 */
export function registerStateDinerRoute(
  app: Hono<StationEnv>,
  deps: DinerRouteDeps,
  now: () => Date,
): void {
  app.get('/state', async (c) => {
    const visit = deps.getVisit(c);
    const state = await deps.dataDb.withTenant(visit, async (tx) => {
      await confirmVisit(tx, visit);
      const callDock: CallDock = (dockId, contract) => deps.callDock(c, dockId, contract, tx);
      const resolved = await resolvePlaceForDiner(tx, visit, callDock);
      await assertVisitSittingOpen(tx, visit, callDock, resolved);
      const at = now();
      const calls = await loadOpenCalls(tx, visit, theirs(visit, resolved));
      const paying = await callDock('payments', paymentsCalls).isTakingPayments({});
      return {
        practice: resolved.practice,
        cart: await readCart(tx, visit, callDock, resolved),
        orders: await readOrders(tx, visit, callDock, resolved),
        service: { ...(await readService(tx, visit)), off: deps.isOrderingStopped(c) },
        /** Guests can look at their bill here, and pay it where the restaurant allows that. */
        paying: paying.ok && !resolved.practice,
        calls: calls.map((call) => forDiner(call, at)),
      };
    });
    return c.json(state);
  });
}
