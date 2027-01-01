import { businessDate } from '@flicker/money';
import { and, desc, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { DRAWS, isLeft, type Taken } from '../rules';
import type { GameInput } from './input';
import { refuse, type Ask, type PersonAct } from './store';

/** How each game is played now, and what is left of its budget. */

export type Terms = typeof t.terms.$inferSelect;
/** `used_up`: no prize fits in the budget any more. */
export type GameState = 'on' | 'off' | 'ended' | 'used_up';

/** The newest terms of each kind that the restaurant has set up. */
export async function newestTerms({ tx, session }: Ask): Promise<Map<t.Kind, Terms>> {
  const rows = await tx
    .selectDistinctOn([t.terms.kind])
    .from(t.terms)
    .where(eq(t.terms.tenantId, session.tenantId))
    .orderBy(t.terms.kind, desc(t.terms.createdAt), desc(t.terms.id));
  return new Map(rows.map((r) => [r.kind, r]));
}

/** Handed over, or won and still to be collected. What ended uncollected is free again. */
const COUNTS = (today: string) =>
  sql`(e.why = 'given' OR (e.why IS NULL AND w.last_day >= ${today}::date))`;

export async function takenOf({ tx, session }: Ask, gameId: string, at: Date): Promise<Taken> {
  const { rows } = await tx.execute<{ prize_id: string; n: number; cost: string }>(sql`
    SELECT w.prize_id, count(*)::int AS n, sum(w.cost_paise) AS cost
      FROM dk_games_wins w
      LEFT JOIN dk_games_win_ends e ON e.tenant_id = w.tenant_id AND e.win_id = w.id
     WHERE w.tenant_id = ${session.tenantId} AND w.game_id = ${gameId}
       AND ${COUNTS(businessDate(at))}
     GROUP BY w.prize_id`);
  return {
    costPaise: rows.reduce((sum, r) => sum + Number(r.cost), 0),
    byPrize: new Map(rows.map((r) => [r.prize_id, r.n])),
  };
}

export function stateOf(terms: Terms, taken: Taken, today: string): GameState {
  if (!terms.active) return 'off';
  if (terms.lastDay !== null && terms.lastDay < today) return 'ended';
  const fits =
    terms.kind === 'scratch'
      ? terms.prizes.some((p) => isLeft(p, terms.budgetPaise, taken))
      : // Bringing a friend wins two at once.
        taken.costPaise + terms.prizes.reduce((sum, p) => sum + p.costPaise, 0) <=
        terms.budgetPaise;
  return fits ? 'on' : 'used_up';
}

export interface Running {
  readonly terms: Terms;
  readonly taken: Taken;
}
/** The games that can be won now. Lock the game and ask again before a prize is given out. */
export async function runningGames(act: Ask, at: Date): Promise<Map<t.Kind, Running>> {
  const running = new Map<t.Kind, Running>();
  for (const [kind, terms] of await newestTerms(act)) {
    const taken = await takenOf(act, terms.gameId, at);
    if (stateOf(terms, taken, businessDate(at)) === 'on') running.set(kind, { terms, taken });
  }
  return running;
}

export const spendIsEnough = (terms: Terms, spentPaise: number): boolean =>
  spentPaise >= (terms.minSpendPaise ?? 0);

/** Adds new terms. Prizes that were won before stay as they were named. */
export async function setGame(
  act: PersonAct,
  input: GameInput,
  lockKind: () => Promise<unknown>,
): Promise<{ readonly repeat: boolean }> {
  const { tx, session, staffId, at } = act;
  await lockKind();
  const same = and(eq(t.terms.tenantId, session.tenantId), eq(t.terms.id, input.id));
  if ((await tx.$count(t.terms, same)) > 0) return { repeat: true };
  const today = businessDate(at);
  const now = (await newestTerms(act)).get(input.kind);
  const goesOn = now?.gameId === input.gameId;
  if (!goesOn) {
    const ofGame = and(eq(t.terms.tenantId, session.tenantId), eq(t.terms.gameId, input.gameId));
    // Somebody else began it again meanwhile, or the id is of another game.
    if ((await tx.$count(t.terms, ofGame)) > 0) refuse('game_changed');
  }
  const { id, gameId, kind, active, budgetPaise, minSpendPaise, lastDay, prizeDays } = input;
  const whole = { chance: DRAWS, most: null };
  const prizes: readonly t.Prize[] =
    input.kind === 'scratch'
      ? input.prizes.map((p) => ({ ...p, who: 'guest' }))
      : input.kind === 'streak'
        ? [{ ...input.prize, ...whole, who: 'guest' }]
        : [
            { ...input.guestPrize, ...whole, who: 'guest' },
            { ...input.friendPrize, ...whole, who: 'friend' },
          ];
  await tx.insert(t.terms).values({
    ...{ tenantId: session.tenantId, id, gameId, kind, active, prizes },
    ...{ budgetPaise, minSpendPaise, lastDay, prizeDays, staffId },
    firstDay: goesOn ? now.firstDay : today,
    every: input.kind === 'streak' ? input.every : null,
    times: input.kind === 'streak' ? input.times : null,
    mostFriends: input.kind === 'referral' ? input.mostFriends : null,
  });
  await act.log({
    action: goesOn ? 'games.changed' : 'games.begun',
    recordId: id,
    amountPaise: budgetPaise,
    details: { game: kind, on: active ? 1 : 0 },
  });
  return { repeat: false };
}

export interface ShownGame {
  readonly kind: t.Kind;
  readonly gameId: string;
  readonly active: boolean;
  readonly state: GameState;
  readonly prizes: readonly (t.Prize & { readonly won: number })[];
  readonly budgetPaise: number;
  /** Handed over, and won but not collected yet. */
  readonly givenPaise: number;
  readonly openPaise: number;
  readonly givenCount: number;
  readonly openCount: number;
  /** Cards given out, or friends who came. Streaks have only their prizes. */
  readonly played: number;
  readonly minSpendPaise: number | null;
  readonly lastDay: string | null;
  readonly prizeDays: number;
  readonly every: t.Every | null;
  readonly times: number | null;
  readonly mostFriends: number | null;
}

/** For managers: how each game is set up, and how it goes. */
export async function shownGames(act: Ask, at: Date): Promise<ShownGame[]> {
  const today = businessDate(at);
  const { tx, session } = act;
  const shown: ShownGame[] = [];
  for (const terms of (await newestTerms(act)).values()) {
    const { gameId, kind } = terms;
    const taken = await takenOf(act, gameId, at);
    const [sums] = (
      await tx.execute<{ given: string; given_count: number; open_count: number; played: number }>(
        sql`
      SELECT coalesce(sum(w.cost_paise) FILTER (WHERE e.why = 'given'), 0) AS given,
             count(*) FILTER (WHERE e.why = 'given')::int AS given_count,
             count(*) FILTER (WHERE e.why IS NULL AND w.last_day >= ${today}::date)::int AS open_count,
             CASE ${kind}::text
               WHEN 'scratch' THEN (SELECT count(*) FROM dk_games_cards c
                 JOIN dk_games_terms g ON g.tenant_id = c.tenant_id AND g.id = c.terms_id
                WHERE g.tenant_id = ${session.tenantId} AND g.game_id = ${gameId})
               WHEN 'referral' THEN (SELECT count(*) FROM dk_games_referrals r
                WHERE r.tenant_id = ${session.tenantId} AND r.game_id = ${gameId}
                  AND NOT EXISTS (SELECT 1 FROM dk_games_visit_ends x
                                   WHERE x.tenant_id = r.tenant_id AND x.visit_id = r.visit_id))
               ELSE 0 END::int AS played
        FROM dk_games_wins w
        LEFT JOIN dk_games_win_ends e ON e.tenant_id = w.tenant_id AND e.win_id = w.id
       WHERE w.tenant_id = ${session.tenantId} AND w.game_id = ${gameId}`,
      )
    ).rows;
    const givenPaise = Number(sums?.given ?? 0);
    shown.push({
      ...{ kind, gameId, active: terms.active, state: stateOf(terms, taken, today) },
      prizes: terms.prizes.map((p) => ({ ...p, won: taken.byPrize.get(p.id) ?? 0 })),
      ...{ budgetPaise: terms.budgetPaise, givenPaise, openPaise: taken.costPaise - givenPaise },
      ...{ givenCount: sums?.given_count ?? 0, openCount: sums?.open_count ?? 0 },
      played: sums?.played ?? 0,
      ...{ minSpendPaise: terms.minSpendPaise, lastDay: terms.lastDay },
      ...{ prizeDays: terms.prizeDays, every: terms.every, times: terms.times },
      mostFriends: terms.mostFriends,
    });
  }
  return shown;
}
