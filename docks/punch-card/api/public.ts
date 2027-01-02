import { createHash } from 'node:crypto';
import type { DinerRouteDeps, PublicRouteDeps, PublicRoutes } from '@flicker/dock-sdk';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { addNamedGuest, getCustomers, holdCustomer } from '@flicker/station/customers';
import { tellScreens } from '@flicker/station/live';
import { codesForPlaces, confirmVisit, newPublicCode, PERSONAL } from '@flicker/station/public';
import { and, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import * as t from '../db/schema';
import { punchCardManifest } from '../manifest';
import { cardCode } from '../offline-bodies';
import { startInput } from './input';
import { countStamps, findCard, findRewards, isOpen, newestRules } from './store';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

/**
 * The same for every code of one restaurant, so that a phone which scans a table finds the card it
 * was given at the counter. It opens nothing, and the restaurant's id cannot be told from it.
 */
const restaurantMark = (tenantId: string) => digest(`punch-card:${tenantId}`).slice(0, 16);

/** One visit starts one card, however often the phone asks: its id comes from the visit's. */
function idFrom(visitId: string): string {
  const hex = digest(`punch-card-start:${visitId}`);
  const variant = '89ab'[parseInt(hex.charAt(16), 16) % 4] ?? '8';
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

/**
 * The diner's card, for whoever has its address. That may be a stranger, so it says nothing about the
 * person: no name, no number, no birthday, not which reward is a birthday treat, and no ids.
 */
export function registerPunchCardPublicRoutes(
  app: PublicRoutes,
  deps: PublicRouteDeps,
  now: () => Date,
): void {
  /** What a guest at a table is offered, and how their phone finds the card it has already. */
  app.get('/here', async (c) => {
    const session = deps.getSession(c);
    const rules = await deps.dataDb.withTenant(session, (tx) => newestRules(tx, session));
    const mayStart = rules?.active === true && !deps.isReadOnly(c);
    return c.json({
      restaurant: restaurantMark(session.tenantId),
      offer: mayStart
        ? { stampsNeeded: rules.stampsNeeded, reward: rules.reward, theme: rules.theme }
        : null,
    });
  });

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
    return c.json({
      restaurant: deps.getPlace(c).restaurantName,
      mark: restaurantMark(session.tenantId),
      card,
      docks: deps.guestDocks(c),
    });
  });
}

/**
 * A guest starts a card on their own phone. Only a name is taken, never a number: whoever types
 * somebody's number must neither see that person's card nor join it. Staff can add the number later.
 */
export function registerPunchCardDinerRoutes(app: Hono<StationEnv>, deps: DinerRouteDeps): void {
  app.post('/cards', async (c) => {
    const { name } = await readJson(c, startInput);
    const session = deps.getSession(c);
    const visit = deps.getVisit(c);
    const { tenantId } = session;
    const id = idFrom(visit.visitId);
    const link = await deps.dataDb.withTenant(session, async (tx) => {
      await confirmVisit(tx, visit);
      const rules = await newestRules(tx, session);
      if (rules?.active !== true) throw new AppError('CONFLICT');
      await addNamedGuest(tx, tenantId, { id, name });
      await holdCustomer(tx, tenantId, id);
      const added = await tx
        .insert(t.cards)
        .values({ tenantId, id, customerId: id, code: newPublicCode() })
        .onConflictDoNothing()
        .returning({ id: t.cards.id });
      const card = await findCard(tx, session, { cardId: id });
      const [place] = await codesForPlaces(tx, session, [tenantId]);
      if (card === undefined || place === undefined) throw new AppError('CONFLICT');
      if (added.length > 0) tellScreens(session, punchCardManifest, id);
      return { place: place.code, card: card.code };
    });
    return c.json(link);
  });
}
