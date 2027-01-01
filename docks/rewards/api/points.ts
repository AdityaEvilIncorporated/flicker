import { businessDate } from '@flicker/money';
import { and, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { lastDayOf, levelOf, pointsFor } from '../rules';
import {
  earnedInYear,
  newestRules,
  openLots,
  pointsIn,
  refuse,
  type Act,
  type Lot,
  type Member,
  type OpenLot,
  type Use,
  type Visit,
} from './store';

/**
 * Points as rows that are only added. Lock the guest before anything here (`lockMember`): two changes
 * at once would both use the same points.
 */

type Move = Pick<typeof t.moves.$inferInsert, 'why' | 'points' | 'visitId' | 'useId'> & {
  readonly lotId: string;
};

async function add(act: Act, memberId: string, moves: readonly Move[]): Promise<void> {
  const rows = moves.filter((m) => m.points !== 0);
  if (rows.length === 0) return;
  await act.tx.insert(t.moves).values(
    rows.map((m) => ({
      tenantId: act.session.tenantId,
      id: crypto.randomUUID(),
      memberId,
      movedAt: act.at,
      ...m,
    })),
  );
}

const lotsOf = async (act: Act, memberId: string): Promise<OpenLot[]> =>
  (await openLots(act, [memberId], act.at)).get(memberId) ?? [];

/** Takes so many out of these lots, those that end first in front. Says how many were not there. */
function takeFrom(lots: readonly OpenLot[], points: number) {
  const taken: { lotId: string; points: number }[] = [];
  let missing = points;
  for (const lot of lots) {
    const part = Math.min(missing, Math.max(lot.left, 0));
    if (part === 0) continue;
    taken.push({ lotId: lot.id, points: -part });
    missing -= part;
  }
  return { taken, missing };
}

/** New points first make up for those that a guest used and that were taken back since. */
async function settle(act: Act, memberId: string): Promise<void> {
  const lots = await lotsOf(act, memberId);
  for (const owing of lots.filter((l) => l.left < 0)) {
    const now = await lotsOf(act, memberId);
    const { taken, missing } = takeFrom(now, -owing.left);
    const paid = -owing.left - missing;
    if (paid === 0) return;
    await add(act, memberId, [
      ...taken.map((m) => ({ ...m, why: 'settled' as const })),
      { lotId: owing.id, why: 'settled', points: paid },
    ]);
  }
}

/** Takes points off for a bill. */
export async function spendPoints(
  act: Act,
  member: Member,
  useId: string,
  points: number,
): Promise<void> {
  const lots = await lotsOf(act, member.id);
  if (pointsIn(lots) < points) refuse('too_few_points', { points: Math.max(pointsIn(lots), 0) });
  const { taken } = takeFrom(lots, points);
  await add(
    act,
    member.id,
    taken.map((m) => ({ ...m, why: 'used' as const, useId })),
  );
}

/** Gives back what one bill used, each point to where it came from. So it keeps the day it ends. */
export async function returnPoints(act: Act, use: Use): Promise<void> {
  const { memberId } = use;
  if (memberId === null) return;
  const m = t.moves;
  const rows = await act.tx
    .select({ lotId: m.lotId, points: sql<number>`sum(${m.points})::int` })
    .from(m)
    .where(and(eq(m.tenantId, act.session.tenantId), eq(m.useId, use.id)))
    .groupBy(m.lotId);
  await add(
    act,
    memberId,
    rows.map((r) => ({ lotId: r.lotId, why: 'returned', points: -r.points, useId: use.id })),
  );
  await settle(act, memberId);
}

async function lotOf({ tx, session }: Act, visit: Visit): Promise<Lot | undefined> {
  const [lot] = await tx
    .select()
    .from(t.lots)
    .where(and(eq(t.lots.tenantId, session.tenantId), eq(t.lots.visitId, visit.id)));
  return lot;
}

/**
 * Brings the points of a visit to what its bill is worth now, by the rules they were earned with. The
 * first time, those are the rules of now. Says how many points the guest got or lost.
 */
export async function setEarned(act: Act, visit: Visit, paidPaise: number): Promise<number> {
  const { tx, session, at } = act;
  const { tenantId } = session;
  const { memberId } = visit;
  let lot = await lotOf(act, visit);
  if (lot === undefined) {
    const rules = await newestRules(act);
    if (rules === undefined || !rules.active) return 0;
    const before = (await earnedInYear(act, [memberId], at)).get(memberId) ?? 0;
    const terms = {
      earnPaise: rules.earnPaise,
      percent: levelOf(rules.levels, before)?.percent ?? 100,
    };
    if (pointsFor(paidPaise, terms) === 0) return 0;
    [lot] = await tx
      .insert(t.lots)
      .values({
        tenantId,
        id: crypto.randomUUID(),
        memberId,
        visitId: visit.id,
        ...terms,
        lastDay: lastDayOf(rules, businessDate(at)),
        earnedAt: at,
      })
      .returning();
    if (lot === undefined) throw new Error('The new points are not there');
  }
  const m = t.moves;
  const [sum] = await tx
    .select({ points: sql<number>`coalesce(sum(${m.points}), 0)::int` })
    .from(m)
    .where(and(eq(m.tenantId, tenantId), eq(m.visitId, visit.id)));
  const change = pointsFor(paidPaise, lot) - (sum?.points ?? 0);
  const about = { visitId: visit.id };
  if (change > 0) {
    await add(act, memberId, [{ lotId: lot.id, why: 'earned', points: change, ...about }]);
    await settle(act, memberId);
  } else if (change < 0) {
    // From its own points first, also when those have ended since. Then from the others. What the guest
    // has used already stays owing.
    const [own] = await tx
      .select({ points: sql<number>`coalesce(sum(${m.points}), 0)::int` })
      .from(m)
      .where(and(eq(m.tenantId, tenantId), eq(m.lotId, lot.id)));
    const fromOwn = Math.min(-change, Math.max(own?.points ?? 0, 0));
    const others = (await lotsOf(act, memberId)).filter((l) => l.id !== lot.id);
    const { taken, missing } = takeFrom(others, -change - fromOwn);
    const back = { why: 'taken_back' as const, ...about };
    await add(act, memberId, [
      { lotId: lot.id, points: -(fromOwn + missing), ...back },
      ...taken.map((one) => ({ ...one, ...back })),
    ]);
  }
  return change;
}
