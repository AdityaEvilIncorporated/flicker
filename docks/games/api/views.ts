import { businessDate } from '@flicker/money';
import { getCustomers } from '@flicker/station/customers';
import { eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { addDays, standing } from '../rules';
import type { Running } from './games';
import { friendsOf, streakDays, usedThrough } from './play';
import { findWins, openVisits, type Ask, type Member, type WinNow } from './store';

/** What staff see of a guest and of a prize. */

export type WinState = 'open' | 'given' | 'gone' | 'ended';
export interface WinView {
  readonly winId: string;
  readonly kind: t.Kind;
  readonly name: string;
  readonly lastDay: string;
  readonly wonAt: string;
  /** `gone`: its bill was cancelled. `ended`: nobody collected it in time. */
  readonly state: WinState;
  readonly givenAt: string | null;
}

export const viewWin = (win: WinNow, at: Date): WinView => ({
  ...{ winId: win.id, kind: win.kind, name: win.name, lastDay: win.lastDay },
  wonAt: win.wonAt.toISOString(),
  state:
    win.ended === 'given'
      ? 'given'
      : win.ended !== null
        ? 'gone'
        : win.lastDay < businessDate(at)
          ? 'ended'
          : 'open',
  givenAt: win.ended === 'given' ? (win.endedAt?.toISOString() ?? null) : null,
});

/** Cards that won nothing stay on the guest's page for so many days, to be scratched. */
const CARD_DAYS = 14;

/** Cards of this guest's bills that are still to be scratched or collected, the newest first. */
export async function cardsOf(
  act: Ask,
  memberId: string,
  wins: readonly WinNow[],
  at: Date,
): Promise<{ readonly code: string; readonly prize: string | null; readonly lastDay: string }[]> {
  const { rows } = await act.tx.execute<{ id: string; code: string; played: string }>(sql`
    SELECT c.id, c.code, (c.played_at AT TIME ZONE 'Asia/Kolkata')::date::text AS played
      FROM dk_games_cards c
      JOIN dk_games_visits v ON v.tenant_id = c.tenant_id AND v.bill_id = c.bill_id
     WHERE c.tenant_id = ${act.session.tenantId} AND v.member_id = ${memberId}
       AND NOT EXISTS (SELECT 1 FROM dk_games_visit_ends x
                        WHERE x.tenant_id = v.tenant_id AND x.visit_id = v.id)
     ORDER BY c.created_at DESC, c.id DESC`);
  const today = businessDate(at);
  return rows.flatMap<{ code: string; prize: string | null; lastDay: string }>((row) => {
    const { id, code, played } = row;
    const win = wins.find((w) => w.cardId === id);
    if (win !== undefined) {
      const open = viewWin(win, at).state === 'open';
      return open ? [{ code, prize: win.name, lastDay: win.lastDay }] : [];
    }
    const lastDay = addDays(played, CARD_DAYS);
    return lastDay < today ? [] : [{ code, prize: null, lastDay }];
  });
}

export interface StreakView {
  readonly done: number;
  readonly times: number;
  readonly every: t.Every;
  /** The last day on which a visit keeps it going. Null: nothing is begun. */
  readonly comeBy: string | null;
  /** This day, week or month has its visit. */
  readonly doneNow: boolean;
  readonly prize: string;
}

/** Null while no streak runs. */
export async function streakOf(
  act: Ask,
  memberId: string,
  game: Running | undefined,
  at: Date,
): Promise<StreakView | null> {
  if (game === undefined) return null;
  const { terms } = game;
  const { every, times } = terms;
  if (every === null || times === null) return null;
  const days = streakDays(terms, await openVisits(act, { memberId }));
  const after = await usedThrough(act, memberId);
  const now = standing(days, { every, times }, after, businessDate(at));
  return { ...now, times, every, prize: terms.prizes[0]?.name ?? '' };
}

export interface MemberView {
  readonly memberId: string;
  readonly customerId: string;
  readonly name: string | null;
  readonly deleted: boolean;
  readonly streak: StreakView | null;
  readonly friends: number | null;
  /** All prizes they won by name, and those of scratch cards on their bills. The newest first. */
  readonly prizes: readonly WinView[];
}

/** Check `customers.use` on the address: this has a name. */
export async function viewMember(
  act: Ask,
  member: Member,
  games: ReadonlyMap<t.Kind, Running>,
  at: Date,
): Promise<MemberView> {
  const [person] = await getCustomers(act.tx, act.session.tenantId, [member.customerId]);
  const referral = games.get('referral');
  return {
    memberId: member.id,
    customerId: member.customerId,
    name: person?.name ?? null,
    deleted: person?.deleted ?? true,
    streak: await streakOf(act, member.id, games.get('streak'), at),
    friends: referral === undefined ? null : await friendsOf(act, member.id, referral.terms.gameId),
    prizes: (await winsOf(act, member.id)).map((w) => viewWin(w, at)),
  };
}

/** Prizes won by name, and by the cards of this guest's bills. */
export async function winsOf(act: Ask, memberId: string): Promise<WinNow[]> {
  return findWins(
    act,
    sql`(${eq(t.wins.memberId, memberId)} OR ${t.wins.cardId} IN (
      SELECT c.id FROM dk_games_cards c
        JOIN dk_games_visits v ON v.tenant_id = c.tenant_id AND v.bill_id = c.bill_id
       WHERE c.tenant_id = ${act.session.tenantId} AND v.member_id = ${memberId}
         AND NOT EXISTS (SELECT 1 FROM dk_games_visit_ends x
                          WHERE x.tenant_id = v.tenant_id AND x.visit_id = v.id)))`,
  );
}
