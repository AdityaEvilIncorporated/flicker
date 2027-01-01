import type { PublicRouteDeps, PublicRoutes } from '@flicker/dock-sdk';
import { AppError } from '@flicker/station';
import { PERSONAL } from '@flicker/station/public';
import { getCustomers } from '@flicker/station/customers';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import { cardCode } from '../offline-bodies';
import { countStamps, findCard, findRewards, isOpen, newestRules } from './store';

/**
 * The diner's card, for whoever has its address. That may be a stranger, so it says nothing about the
 * person: no name, no number, no birthday, not which reward is a birthday treat, and no ids.
 */
export function registerPunchCardPublicRoutes(
  app: PublicRoutes,
  deps: PublicRouteDeps,
  now: () => Date,
): void {
  app.get('/cards/:card', async (c) => {
    const code = cardCode.safeParse(c.req.param('card'));
    if (!code.success) throw new AppError('NOT_FOUND');
    const session = deps.getSession(c);
    const at = now();
    const card = await deps.dataDb.withTenant(session, async (tx) => {
      const found = await findCard(tx, session, { code: code.data });
      if (found === undefined) return undefined;
      const [person] = await getCustomers(tx, session.tenantId, [found.customerId]);
      const rules = await newestRules(tx, session);
      if (person === undefined || person.deleted || rules === undefined) return undefined;
      const count = (await countStamps(tx, session, [found.id])).get(found.id) ?? 0;
      const open = and(eq(t.rewards.cardId, found.id), isOpen(at));
      const rewards = await findRewards(tx, session, at, open);
      return {
        active: rules.active,
        stamps: Math.max(count, 0),
        stampsNeeded: rules.stampsNeeded,
        reward: rules.reward,
        theme: rules.theme,
        minSpendPaise: rules.minSpendPaise,
        rewards: rewards.map(({ words, lastDay }) => ({ words, lastDay })),
      };
    });
    if (card === undefined) throw new AppError('NOT_FOUND');
    c.header('Cache-Control', PERSONAL);
    return c.json({ restaurant: deps.getPlace(c).restaurantName, card });
  });
}
