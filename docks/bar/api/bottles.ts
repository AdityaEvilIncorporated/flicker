import { randomUUID } from 'node:crypto';
import { toPage, type PageInput } from '@flicker/dock-sdk';
import { AppError } from '@flicker/station';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { CountBody } from '../offline-bodies';
import { openMl, pour, type Bottles } from '../rules';
import type { BottlesInput } from './input';
import {
  drinksOf,
  lockBar,
  namesOf,
  refuse,
  sizesOf,
  type Act,
  type Drink,
  type Place,
} from './store';

const m = t.moves;
type Move = typeof m.$inferSelect;

/** When each of these was counted last. */
async function lastCounts({ tx, session }: Place, ids: readonly string[]) {
  const rows =
    ids.length === 0
      ? []
      : await tx
          .selectDistinctOn([m.drinkId])
          .from(m)
          .where(
            and(
              eq(m.tenantId, session.tenantId),
              eq(m.kind, 'counted'),
              inArray(m.drinkId, [...ids]),
            ),
          )
          .orderBy(m.drinkId, desc(m.at));
  return new Map(rows.map((one) => [one.drinkId, one]));
}

const madeBy = ({ session, changeId, staffId, deviceId, offline }: Act) => ({
  ...{ tenantId: session.tenantId, id: randomUUID(), changeId, madeOffline: offline },
  ...{ byStaffId: staffId, deviceId },
});

/** A drink whose bottles are counted. */
async function counted(act: Act, id: string): Promise<Drink & { readonly bottleMl: number }> {
  const [drink] = await drinksOf(act, [id]);
  if (drink === undefined || drink.bottleMl === null) return refuse('not_found');
  return { ...drink, bottleMl: drink.bottleMl };
}

/** Takes lines of a tab out of their bottles. Take `lockBar` first. */
export async function pourLines(
  act: Act,
  lines: readonly { id: string; drinkId: string; ml: number | null; count: number }[],
): Promise<void> {
  const ids = [...new Set(lines.map((one) => one.drinkId))];
  const drinks = new Map((await drinksOf(act, ids)).map((one) => [one.id, one]));
  const counts = await lastCounts(act, ids);
  const now = new Map<string, Bottles>(drinks);
  const rows = lines.flatMap((line) => {
    const bottleMl = drinks.get(line.drinkId)?.bottleMl;
    const before = now.get(line.drinkId);
    if (!bottleMl || before === undefined || line.ml === null) return [];
    const last = counts.get(line.drinkId);
    const inCount = last !== undefined && act.at < last.at;
    const out = pour(before, bottleMl, line.ml, line.count);
    if (!inCount) {
      now.set(line.drinkId, {
        ml: before.ml + out.ml,
        closedBottles: before.closedBottles + out.closedBottles,
      });
    }
    return [
      {
        ...madeBy(act),
        ...out,
        ...{ drinkId: line.drinkId, kind: 'sold' as const, lineId: line.id, inCount, at: act.at },
      },
    ];
  });
  if (rows.length > 0) await act.tx.insert(m).values(rows);
}

/**
 * What a line took goes back, as of the time at which it was poured: whoever counted since has seen
 * what was really there. A bottle that was opened for it stays open.
 */
export async function putBack(act: Act, lineId: string): Promise<void> {
  const mine = and(eq(m.tenantId, act.session.tenantId), eq(m.lineId, lineId), eq(m.kind, 'sold'));
  const [sold] = await act.tx.select().from(m).where(mine);
  if (sold === undefined) return;
  const last = (await lastCounts(act, [sold.drinkId])).get(sold.drinkId);
  await act.tx.insert(m).values({
    ...madeBy(act),
    ...{ drinkId: sold.drinkId, kind: 'put_back', lineId, at: sold.at },
    ...{ ml: -sold.ml, closedBottles: sold.opened > 0 ? 0 : -sold.closedBottles },
    inCount: sold.inCount || (last !== undefined && sold.at < last.at),
  });
}

const movesOfChange = ({ tx, session, changeId }: Act): Promise<Move[]> =>
  tx
    .select()
    .from(m)
    .where(and(eq(m.tenantId, session.tenantId), eq(m.changeId, changeId)));

export async function saveBottles(act: Act, input: BottlesInput) {
  await lockBar(act);
  const drink = await counted(act, input.drinkId);
  const { bottleMl } = drink;
  const isReceived = input.kind === 'received';
  const change = isReceived
    ? { ml: input.bottles * bottleMl, closedBottles: input.bottles, opened: 0 }
    : pour(drink, bottleMl, input.ml, 1);
  const reason = isReceived ? null : input.reason;
  const [before] = await movesOfChange(act);
  if (before !== undefined) {
    const isSame =
      before.drinkId === drink.id && before.ml === change.ml && before.reason === reason;
    return isSame ? { drinkId: drink.id } : refuse('id_used');
  }
  await act.tx.insert(m).values({
    ...{ ...madeBy(act), ...change, drinkId: drink.id, kind: input.kind, reason },
    ...{ inCount: false, at: act.at },
  });
  await act.log({
    ...{ action: isReceived ? 'bar.bottles_received' : 'bar.spilled', recordId: drink.id },
  });
  return { drinkId: drink.id };
}

/** What a later movement does to what was counted: other bottles may have been open than we thought. */
function follow(was: Bottles, move: Move, bottleMl: number): Bottles {
  const isPoured = move.ml < 0 && move.ml !== move.closedBottles * bottleMl;
  const closed = isPoured ? pour(was, bottleMl, 1, -move.ml).closedBottles : move.closedBottles;
  return { ml: was.ml + move.ml, closedBottles: was.closedBottles + closed };
}

/**
 * What somebody counted at `act.at`. What should have been there is what is there now without what
 * happened after that moment, so a count that arrives late still says the right thing.
 */
export async function saveCount(act: Act, { counts }: CountBody) {
  await lockBar(act);
  const ids = counts.map((one) => one.drinkId);
  const drinks = new Map((await drinksOf(act, ids)).map((one) => [one.id, one]));
  const wanted = counts.map(({ drinkId, closedBottles, openMl: open }) => {
    const drink = drinks.get(drinkId);
    if (drink === undefined || drink.bottleMl === null) return refuse('not_found');
    return { drink, closedBottles, ml: closedBottles * drink.bottleMl + open };
  });
  const before = new Map((await movesOfChange(act)).map((one) => [one.drinkId, one]));
  if (before.size > 0) {
    const isSame =
      before.size === wanted.length &&
      wanted.every(({ drink, closedBottles, ml }) => {
        const was = before.get(drink.id);
        return was?.countedMl === ml && was.countedClosed === closedBottles;
      });
    return isSame ? { counted: counts.length } : refuse('id_used');
  }
  const since = await act.tx
    .select()
    .from(m)
    .where(
      and(
        ...[eq(m.tenantId, act.session.tenantId), inArray(m.drinkId, ids)],
        ...[gt(m.at, act.at), eq(m.inCount, false)],
      ),
    )
    .orderBy(asc(m.at), asc(m.createdAt));
  const last = await lastCounts(act, ids);
  await act.tx.insert(m).values(
    wanted.map(({ drink, closedBottles, ml }) => {
      const later = since.filter((one) => one.drinkId === drink.id);
      const previous = last.get(drink.id);
      const now = later.reduce<Bottles>((was, one) => follow(was, one, drink.bottleMl ?? 1), {
        ml,
        closedBottles,
      });
      return {
        ...{ ...madeBy(act), drinkId: drink.id, kind: 'counted' as const, at: act.at },
        ...{ countedMl: ml, countedClosed: closedBottles },
        // So that what is there now is the count and what happened after it.
        ...{ ml: now.ml - drink.ml, closedBottles: now.closedBottles - drink.closedBottles },
        inCount: previous !== undefined && act.at < previous.at,
      };
    }),
  );
  await act.log({ action: 'bar.counted', details: { count: counts.length } });
  return { counted: counts.length };
}

/** Each drink with bottles: what should be there now, and what became of it since the last count. */
export async function readBottles(place: Place, only?: string) {
  const { tx, session } = place;
  const found = await drinksOf(place, only === undefined ? undefined : [only]);
  const drinks = found.filter((one) => one.bottleMl !== null);
  const ids = drinks.map((one) => one.id);
  const counts = await lastCounts(place, ids);
  const smallest = new Map<string, { name: string; ml: number }>();
  for (const { drinkId, name, ml } of await sizesOf(place)) {
    const known = smallest.get(drinkId);
    if (ml !== null && (known === undefined || ml < known.ml)) smallest.set(drinkId, { name, ml });
  }
  const c = tx
    .select({ drinkId: m.drinkId, at: sql<Date>`max(${m.at})`.as('at') })
    .from(m)
    .where(and(eq(m.tenantId, session.tenantId), eq(m.kind, 'counted')))
    .groupBy(m.drinkId)
    .as('c');
  const of = (...kinds: string[]) =>
    sql<string>`coalesce(sum(${m.ml}) FILTER (WHERE ${inArray(m.kind, kinds as Move['kind'][])}), 0)`;
  const rows =
    ids.length === 0
      ? []
      : await tx
          .select({
            drinkId: m.drinkId,
            ...{ received: of('received'), sold: of('sold', 'put_back'), spilled: of('spilled') },
            opened: sql<string>`coalesce(sum(${m.opened}), 0)`,
          })
          .from(m)
          .leftJoin(c, eq(c.drinkId, m.drinkId))
          .where(
            and(
              ...[eq(m.tenantId, session.tenantId), inArray(m.drinkId, ids)],
              ...[eq(m.inCount, false), sql`(c.at IS NULL OR ${m.at} > c.at)`],
            ),
          )
          .groupBy(m.drinkId);
  const sums = new Map(rows.map((one) => [one.drinkId, one]));
  return drinks.map(({ id, name, kind, ml, closedBottles, archivedAt, ...drink }) => {
    const [sum, last, bottleMl] = [sums.get(id), counts.get(id), drink.bottleMl ?? 1];
    return {
      ...{
        id,
        name,
        kind,
        bottleMl,
        ml,
        closedBottles,
        openMl: openMl({ ml, closedBottles }, bottleMl),
      },
      isArchived: archivedAt !== null,
      /** What one glass of it is, to say how many are missing. */
      peg: smallest.get(id) ?? null,
      since: {
        receivedMl: Number(sum?.received ?? 0),
        soldMl: -Number(sum?.sold ?? 0),
        spilledMl: -Number(sum?.spilled ?? 0),
        openedBottles: Number(sum?.opened ?? 0),
      },
      lastCount: last
        ? { at: last.at.toISOString(), countedMl: last.countedMl ?? 0, differenceMl: last.ml }
        : null,
    };
  });
}

/** One drink, and everything that happened to its bottles but what was sold, the newest first. */
export async function readBottle(place: Place, id: string, { after, limit }: PageInput) {
  const { tx, session } = place;
  const [bottle] = await readBottles(place, id);
  if (bottle === undefined) throw new AppError('NOT_FOUND');
  const mine = and(
    ...[eq(m.tenantId, session.tenantId), eq(m.drinkId, id)],
    inArray(m.kind, ['received', 'spilled', 'counted']),
  );
  let older;
  if (after !== undefined) {
    const [last] = await tx
      .select({ at: sql<string>`${m.at}::text` })
      .from(m)
      .where(and(mine, eq(m.id, after)));
    if (last === undefined) throw new AppError('NOT_FOUND');
    older = sql`(${m.at}, ${m.id}) < (${last.at}::timestamptz, ${after}::uuid)`;
  }
  const found = await tx
    .select()
    .from(m)
    .where(and(mine, older))
    .orderBy(desc(m.at), desc(m.id))
    .limit(limit + 1);
  const { rows, next } = toPage(found, limit);
  const nameOf = await namesOf(
    place,
    rows.map((one) => one.byStaffId),
  );
  return {
    bottle,
    moves: rows.map((one) => ({
      ...{ id: one.id, kind: one.kind, ml: one.ml, countedMl: one.countedMl },
      ...{ countedClosed: one.countedClosed, reason: one.reason, inCount: one.inCount },
      ...{ by: nameOf(one.byStaffId), at: one.at.toISOString() },
    })),
    ...{ total: await tx.$count(m, mine), next },
  };
}
