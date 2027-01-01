import type { PublicRouteDeps, PublicRoutes } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { AppError } from '@flicker/station';
import { getCustomers } from '@flicker/station/customers';
import { PERSONAL } from '@flicker/station/public';
import { levelOf } from '../rules';
import { memberCode } from './input';
import { listOffers, shownOffer } from './offers';
import {
  creditOf,
  earnedInYear,
  endingFirst,
  findMember,
  newestRules,
  openLots,
  pointsIn,
} from './store';

/**
 * A guest's points, for whoever has the address. That may be a stranger, so it says nothing about the
 * person: no name, no number, no bills and no ids. Coupons are left out, because their codes are only
 * for those who were given one.
 */
export function registerRewardsPublicRoutes(
  app: PublicRoutes,
  deps: PublicRouteDeps,
  now: () => Date,
): void {
  app.get('/guests/:guest', async (c) => {
    const code = memberCode.safeParse(c.req.param('guest'));
    if (!code.success) throw new AppError('NOT_FOUND');
    const session = deps.getSession(c);
    const at = now();
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const act = { tx, session };
      const member = await findMember(act, { code: code.data });
      if (member === undefined) return undefined;
      const [person] = await getCustomers(tx, session.tenantId, [member.customerId]);
      if (person === undefined || person.deleted) return undefined;
      const rules = await newestRules(act);
      const lots = (await openLots(act, [member.id], at)).get(member.id) ?? [];
      const earned = (await earnedInYear(act, [member.id], at)).get(member.id) ?? 0;
      const today = businessDate(at);
      const levels = rules?.levels ?? [];
      const next = levels.find((l) => l.fromPoints > earned);
      return {
        points: Math.max(pointsIn(lots), 0),
        creditPaise: (await creditOf(act, [member.id])).get(member.id) ?? 0,
        earning: rules?.active === true ? { earnPaise: rules.earnPaise } : null,
        pointPaise: rules?.pointPaise ?? 0,
        ending: endingFirst(lots),
        level: levelOf(levels, earned)?.name ?? null,
        nextLevel:
          next === undefined ? null : { name: next.name, points: next.fromPoints - earned },
        offers: (await listOffers(act))
          .filter(
            ({ kind, terms: o }) =>
              kind !== 'coupon' &&
              o.active &&
              (o.firstDay === null || o.firstDay <= today) &&
              (o.lastDay === null || o.lastDay >= today),
          )
          .map((o) => {
            const { name, discount, mostPaise, minSpendPaise, lastDay, everyVisits, hours } =
              shownOffer(o, 0);
            return { name, discount, mostPaise, minSpendPaise, lastDay, everyVisits, hours };
          }),
      };
    });
    if (page === undefined) throw new AppError('NOT_FOUND');
    c.header('Cache-Control', PERSONAL);
    return c.json({ restaurant: deps.getPlace(c).restaurantName, ...page });
  });
}
