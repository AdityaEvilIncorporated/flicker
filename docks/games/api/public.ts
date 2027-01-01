import type { PublicRouteDeps, PublicRoutes } from '@flicker/dock-sdk';
import { AppError } from '@flicker/station';
import { getCustomers } from '@flicker/station/customers';
import { PERSONAL } from '@flicker/station/public';
import { and, eq } from 'drizzle-orm';
import type { Context } from 'hono';
import * as t from '../db/schema';
import { isLeft } from '../rules';
import { runningGames, takenOf, type Running } from './games';
import { code as codeText } from './input';
import { findMember, findWins } from './store';
import { cardsOf, streakOf, viewWin, winsOf } from './views';

/**
 * A card, a guest's prizes and an invitation, for whoever has the address. That may be a stranger, so
 * nothing here says who the person is: no name, no number, no bills and no ids.
 */
export function registerGamesPublicRoutes(
  app: PublicRoutes,
  deps: PublicRouteDeps,
  now: () => Date,
): void {
  const codeOf = (c: Context, name: string): string => {
    const code = codeText.safeParse(c.req.param(name));
    if (!code.success) throw new AppError('NOT_FOUND');
    return code.data;
  };

  /** The result was drawn when the card was given out. Scratching only shows it. */
  app.get('/cards/:card', async (c) => {
    const code = codeOf(c, 'card');
    const session = deps.getSession(c);
    const at = now();
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const act = { tx, session };
      const [found] = await tx
        .select({ card: t.cards, terms: t.terms })
        .from(t.cards)
        .innerJoin(
          t.terms,
          and(eq(t.terms.tenantId, t.cards.tenantId), eq(t.terms.id, t.cards.termsId)),
        )
        .where(and(eq(t.cards.tenantId, session.tenantId), eq(t.cards.code, code)));
      if (found === undefined) return undefined;
      const { card, terms } = found;
      const [win] = await findWins(act, eq(t.wins.cardId, card.id));
      const taken = await takenOf(act, terms.gameId, at);
      const view = win === undefined ? undefined : viewWin(win, at);
      return {
        prize:
          view === undefined ? null : { name: view.name, lastDay: view.lastDay, state: view.state },
        chances: terms.prizes.map((p) => ({
          name: p.name,
          chance: p.chance,
          left: isLeft(p, terms.budgetPaise, taken),
        })),
      };
    });
    if (page === undefined) throw new AppError('NOT_FOUND');
    c.header('Cache-Control', PERSONAL);
    return c.json({ restaurant: deps.getPlace(c).restaurantName, ...page });
  });

  app.get('/guests/:guest', async (c) => {
    const code = codeOf(c, 'guest');
    const session = deps.getSession(c);
    const at = now();
    // What can be begun only while the restaurant pays for the feature.
    const readOnly = deps.isReadOnly(c);
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const act = { tx, session };
      const member = await findMember(act, { code });
      if (member === undefined) return undefined;
      const [person] = await getCustomers(tx, session.tenantId, [member.customerId]);
      if (person === undefined || person.deleted) return undefined;
      const games: ReadonlyMap<t.Kind, Running> = readOnly
        ? new Map()
        : await runningGames(act, at);
      const invite = games.get('referral')?.terms;
      const wins = await winsOf(act, member.id);
      const open = wins.map((w) => viewWin(w, at)).filter((w) => w.state === 'open');
      return {
        prizes: open
          .filter((w) => w.kind !== 'scratch')
          .map(({ name, lastDay, kind }) => ({ name, lastDay, kind })),
        /** With the prize, which the phone shows once it was scratched there. */
        cards: await cardsOf(act, member.id, wins, at),
        streak: await streakOf(act, member.id, games.get('streak'), at),
        invite:
          invite === undefined
            ? null
            : {
                code: member.inviteCode,
                forGuest: invite.prizes.find((p) => p.who === 'guest')?.name ?? '',
                forFriend: invite.prizes.find((p) => p.who === 'friend')?.name ?? '',
                minSpendPaise: invite.minSpendPaise,
              },
      };
    });
    if (page === undefined) throw new AppError('NOT_FOUND');
    c.header('Cache-Control', PERSONAL);
    return c.json({ restaurant: deps.getPlace(c).restaurantName, ...page });
  });

  /** What a friend opens. It does not say who invites them. */
  app.get('/invites/:invite', async (c) => {
    const inviteCode = codeOf(c, 'invite');
    const session = deps.getSession(c);
    const at = now();
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const act = { tx, session };
      const member = await findMember(act, { inviteCode });
      if (member === undefined) return undefined;
      const [person] = await getCustomers(tx, session.tenantId, [member.customerId]);
      if (person === undefined || person.deleted) return undefined;
      const game = (await runningGames(act, at)).get('referral')?.terms;
      return {
        offer:
          game === undefined
            ? null
            : {
                prize: game.prizes.find((p) => p.who === 'friend')?.name ?? '',
                minSpendPaise: game.minSpendPaise,
                lastDay: game.lastDay,
              },
      };
    });
    if (page === undefined) throw new AppError('NOT_FOUND');
    c.header('Cache-Control', PERSONAL);
    return c.json({ restaurant: deps.getPlace(c).restaurantName, ...page });
  });
}
