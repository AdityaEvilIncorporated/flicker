import { randomUUID } from 'node:crypto';
import { data, type TenantSession, type Tx } from '@flicker/db';
import type { recordActivity } from '@flicker/station/activity';
import { and, desc, eq, getTableColumns, gt, inArray, isNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';

/** Why nothing was saved. Throwing undoes the transaction. */
export type Refusal = { readonly reason: string } & Readonly<Record<string, unknown>>;
export class Refused extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super('The change was refused');
    this.name = 'Refused';
    this.refusal = refusal;
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

export interface Place {
  readonly tx: Tx;
  readonly session: TenantSession;
}
/** Who does something, when and with which id. Everything goes through its `tx`. */
export interface Act extends Place {
  /** The request's record id, or the id of the record made without internet. */
  readonly changeId: string;
  readonly at: Date;
  /** Null for an owner signed in by email, and for what an order used. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
  readonly offline: boolean;
  readonly log: (
    activity: Omit<Parameters<typeof recordActivity>[2], 'approvedBy'>,
  ) => Promise<void>;
}

/** Changes of a restaurant's stock take turns, so that a count sees everything before it. */
export const lockStock = ({ tx, session }: Place) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`stock:${session.tenantId}`}, 0))`,
  );

export type Item = typeof t.items.$inferSelect;

/** What there is at this outlet. What the first has is on the item, and the others have rows of their own. */
const others = sql`SELECT sum(a.amount) FROM dk_stock_amounts a
  WHERE a.tenant_id = ${t.items.tenantId} AND a.item_id = ${t.items.id}`;
export const itemFields = {
  ...getTableColumns(t.items),
  amount: sql<number>`((CASE WHEN app.own_outlet() IS NULL THEN ${t.items.amount} ELSE 0 END)
    + coalesce((${others}), 0))::float8`.mapWith(Number),
};
export type Move = typeof t.moves.$inferSelect;

/** These items, archived ones too. Refuses ids of nothing here. */
export async function itemsOf(
  { tx, session }: Place,
  ids: readonly string[],
): Promise<Map<string, Item>> {
  const wanted = [...new Set(ids)];
  const i = t.items;
  const found =
    wanted.length === 0
      ? []
      : await tx
          .select(itemFields)
          .from(i)
          .where(and(eq(i.tenantId, session.tenantId), inArray(i.id, wanted)));
  if (found.length !== wanted.length) refuse('not_found');
  return new Map(found.map((one) => [one.id, one]));
}

/** When each of these was counted last. */
export async function lastCounts(
  { tx, session }: Place,
  ids?: readonly string[],
): Promise<Map<string, Date>> {
  if (ids?.length === 0) return new Map();
  const m = t.moves;
  const rows = await tx
    .selectDistinctOn([m.itemId], { itemId: m.itemId, at: m.at })
    .from(m)
    .where(
      and(
        eq(m.tenantId, session.tenantId),
        eq(m.kind, 'counted'),
        ids && inArray(m.itemId, [...ids]),
      ),
    )
    .orderBy(m.itemId, desc(m.at));
  return new Map(rows.map((one) => [one.itemId, one.at]));
}

export type NewMove = Pick<Move, 'itemId' | 'kind' | 'amount'> &
  Partial<Pick<Move, 'reason' | 'purchaseId' | 'orderLineId' | 'at'>>;

/**
 * Adds movements, and answers the items whose amount stays as it is because they were counted
 * since. Take `lockStock` first.
 */
export async function addMoves(
  act: Omit<Act, 'log'>,
  added: readonly NewMove[],
): Promise<string[]> {
  if (added.length === 0) return [];
  const counted = await lastCounts(act, [...new Set(added.map((one) => one.itemId))]);
  const rows = added.map((one) => {
    const at = one.at ?? act.at;
    const last = counted.get(one.itemId);
    return { ...row(act), ...one, at, inCount: last !== undefined && at < last };
  });
  await act.tx.insert(t.moves).values(rows);
  return [...new Set(rows.filter((one) => one.inCount).map((one) => one.itemId))];
}

const row = ({ session, changeId, staffId, deviceId, offline }: Omit<Act, 'log'>) => ({
  ...{ tenantId: session.tenantId, id: randomUUID(), changeId, madeOffline: offline },
  ...{ byStaffId: staffId, deviceId },
});

/**
 * Saves what somebody counted at `act.at`. What should have been there is the amount now without what
 * happened after that moment, so a count that arrives late still says the right thing.
 */
export async function addCounts(
  act: Omit<Act, 'log'>,
  counts: readonly { readonly itemId: string; readonly amount: number }[],
): Promise<void> {
  if (counts.length === 0) return;
  const { tx, session, at } = act;
  const ids = counts.map((one) => one.itemId);
  const items = await itemsOf(act, ids);
  const counted = await lastCounts(act, ids);
  const m = t.moves;
  const since = await tx
    .select({ itemId: m.itemId, amount: sql<string>`sum(${m.amount})` })
    .from(m)
    .where(
      and(
        ...[eq(m.tenantId, session.tenantId), inArray(m.itemId, ids)],
        ...[gt(m.at, at), eq(m.inCount, false)],
      ),
    )
    .groupBy(m.itemId);
  const after = new Map(since.map((one) => [one.itemId, Number(one.amount)]));
  await tx.insert(m).values(
    counts.map(({ itemId, amount }) => {
      const expected = (items.get(itemId)?.amount ?? 0) - (after.get(itemId) ?? 0);
      const last = counted.get(itemId);
      return {
        ...row(act),
        ...{ itemId, kind: 'counted' as const, counted: amount, amount: amount - expected, at },
        inCount: last !== undefined && at < last,
      };
    }),
  );
}

/** What was saved under this id before. */
export const movesOfChange = ({
  tx,
  session,
  changeId,
}: Pick<Act, 'tx' | 'session' | 'changeId'>) =>
  tx
    .select()
    .from(t.moves)
    .where(and(eq(t.moves.tenantId, session.tenantId), eq(t.moves.changeId, changeId)));

/** What was paid for each item the last time. A purchase that was taken back does not count. */
export async function lastPrices({ tx, session }: Place) {
  const [l, p] = [t.purchaseLines, t.purchases];
  const rows = await tx
    .selectDistinctOn([l.itemId], { itemId: l.itemId, amount: l.amount, pricePaise: l.pricePaise })
    .from(l)
    .innerJoin(p, and(eq(p.tenantId, l.tenantId), eq(p.id, l.purchaseId)))
    .where(and(eq(l.tenantId, session.tenantId), isNull(p.takenBackAt)))
    .orderBy(l.itemId, desc(p.day), desc(p.createdAt), desc(l.position));
  return new Map(rows.map(({ itemId, ...paid }) => [itemId, paid]));
}

/** The names of those who did something, also of those who left. */
export async function namesOf(
  { tx, session }: Place,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  if (wanted.length === 0) return new Map();
  const s = data.staff;
  const rows = await tx
    .select({ id: s.id, name: s.name })
    .from(s)
    .where(and(eq(s.tenantId, session.tenantId), inArray(s.id, wanted)));
  return new Map(rows.map((one) => [one.id, one.name]));
}
