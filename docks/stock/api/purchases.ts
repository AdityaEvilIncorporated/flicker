import { randomUUID } from 'node:crypto';
import { toPage, type PageInput } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { AppError } from '@flicker/station';
import { and, asc, desc, eq, inArray, max, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { PurchaseInput } from './input';
import {
  addMoves,
  itemsOf,
  lockStock,
  namesOf,
  refuse,
  type Act,
  type NewMove,
  type Place,
} from './store';

const p = t.purchases;
const l = t.purchaseLines;
type Purchase = typeof p.$inferSelect;
type Line = typeof l.$inferSelect;

const DAY_MS = 86_400_000;
/** How old a bill may be that somebody still writes down. */
const OLDEST_DAYS = 400;
const INDIA_MS = 330 * 60_000;
/** The last moment of a day in India. */
const endOf = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - INDIA_MS + DAY_MS - 1);

async function find({ tx, session }: Place, id: string): Promise<Purchase | undefined> {
  const [found] = await tx
    .select()
    .from(p)
    .where(and(eq(p.tenantId, session.tenantId), eq(p.id, id)));
  return found;
}
const linesOf = ({ tx, session }: Place, ids: readonly string[]): Promise<Line[]> =>
  ids.length === 0
    ? Promise.resolve([])
    : tx
        .select()
        .from(l)
        .where(and(eq(l.tenantId, session.tenantId), inArray(l.purchaseId, [...ids])))
        .orderBy(asc(l.position));

/** One movement for each item, also when the bill names it twice. */
function movesFor(kind: 'bought' | 'taken_back', purchase: Purchase, lines: readonly Line[]) {
  const sums = new Map<string, number>();
  for (const { itemId, amount } of lines) sums.set(itemId, (sums.get(itemId) ?? 0) + amount);
  return [...sums].map(([itemId, amount]): NewMove => ({
    ...{ itemId, kind, purchaseId: purchase.id, at: purchase.at },
    amount: kind === 'bought' ? amount : -amount,
  }));
}

const sameLines = (a: readonly Line[], b: PurchaseInput['lines']) =>
  a.length === b.length &&
  a.every((one, n) => {
    const other = b[n];
    return (
      one.itemId === other?.itemId &&
      one.amount === other.amount &&
      one.pricePaise === other.pricePaise
    );
  });

/** Answers the items that were counted since that day, whose amount therefore stays as it is. */
export async function addPurchase(act: Act, input: PurchaseInput) {
  await lockStock(act);
  const { tx, session, changeId: id, at, staffId } = act;
  const { supplier, billNumber, day } = input;
  const before = await find(act, id);
  if (before !== undefined) {
    const isSame = before.supplier === supplier && before.day === day;
    if (!isSame || !sameLines(await linesOf(act, [id]), input.lines)) refuse('id_used');
    return { id, countedSince: [] };
  }
  const today = businessDate(at);
  if (day > today) refuse('in_future');
  if (endOf(day).getTime() < at.getTime() - OLDEST_DAYS * DAY_MS) refuse('too_old');
  const items = await itemsOf(
    act,
    input.lines.map((one) => one.itemId),
  );
  if ([...items.values()].some((one) => one.archivedAt !== null)) refuse('not_found');
  const totalPaise = input.lines.reduce((sum, one) => sum + one.pricePaise, 0);
  const [saved] = await tx
    .insert(p)
    .values({
      ...{ tenantId: session.tenantId, id, supplier, billNumber, day, totalPaise },
      ...{ byStaffId: staffId, at: day === today ? at : endOf(day) },
    })
    .returning();
  if (saved === undefined) throw new Error('The purchase was not saved');
  const lines = await tx
    .insert(l)
    .values(
      input.lines.map((one, position) => ({
        ...{ tenantId: session.tenantId, id: randomUUID(), purchaseId: id, position },
        ...{ itemId: one.itemId, amount: one.amount, pricePaise: one.pricePaise },
      })),
    )
    .returning();
  const countedSince = await addMoves(act, movesFor('bought', saved, lines));
  await act.log({ action: 'stock.purchase_added', recordId: id, amountPaise: totalPaise });
  return { id, countedSince: countedSince.map((itemId) => items.get(itemId)?.name ?? '') };
}

export async function takeBack(act: Act, id: string, reason: string) {
  await lockStock(act);
  const { tx, session, at, staffId, changeId } = act;
  const purchase = await find(act, id);
  if (purchase === undefined) return refuse('not_found');
  if (purchase.takenBackAt !== null) {
    const m = t.moves;
    const mine = and(
      ...[eq(m.tenantId, session.tenantId), eq(m.changeId, changeId)],
      ...[eq(m.purchaseId, id), eq(m.kind, 'taken_back')],
    );
    if ((await tx.$count(m, mine)) === 0) refuse('taken_back');
    return { id };
  }
  await tx
    .update(p)
    .set({ takenBackAt: at, takenBackBy: staffId, takenBackReason: reason })
    .where(and(eq(p.tenantId, session.tenantId), eq(p.id, id)));
  // At the time of the purchase: whoever counted since has seen what really came.
  await addMoves(act, movesFor('taken_back', purchase, await linesOf(act, [id])));
  await act.log({
    ...{ action: 'stock.purchase_taken_back', recordId: id, amountPaise: purchase.totalPaise },
  });
  return { id };
}

const view = (one: Purchase) => ({
  ...{ id: one.id, supplier: one.supplier, billNumber: one.billNumber, day: one.day },
  ...{ totalPaise: one.totalPaise, isTakenBack: one.takenBackAt !== null },
});

export async function listPurchases(place: Place, { after, limit }: PageInput) {
  const { tx, session } = place;
  const mine = eq(p.tenantId, session.tenantId);
  let older;
  if (after !== undefined) {
    const last = await find(place, after);
    if (last === undefined) throw new AppError('NOT_FOUND');
    older = sql`(${p.day}, ${p.id}) < (${last.day}::date, ${after}::uuid)`;
  }
  const found = await tx
    .select()
    .from(p)
    .where(and(mine, older))
    .orderBy(desc(p.day), desc(p.id))
    .limit(limit + 1);
  const { rows, next } = toPage(found, limit);
  return { purchases: rows.map(view), total: await tx.$count(p, mine), next };
}

/** Who was bought from lately, to choose from instead of typing. */
export async function suppliersOf({ tx, session }: Place) {
  const rows = await tx
    .select({ supplier: p.supplier })
    .from(p)
    .where(eq(p.tenantId, session.tenantId))
    .groupBy(p.supplier)
    .orderBy(desc(max(p.createdAt)))
    .limit(30);
  return { suppliers: rows.map((one) => one.supplier) };
}

export async function readPurchase(place: Place, id: string) {
  const purchase = await find(place, id);
  if (purchase === undefined) throw new AppError('NOT_FOUND');
  const lines = await linesOf(place, [id]);
  const items = await itemsOf(
    place,
    lines.map((one) => one.itemId),
  );
  const names = await namesOf(place, [purchase.byStaffId, purchase.takenBackBy]);
  const by = (staffId: string | null) => (staffId === null ? null : (names.get(staffId) ?? null));
  return {
    ...view(purchase),
    ...{ by: by(purchase.byStaffId), savedAt: purchase.createdAt.toISOString() },
    takenBack: purchase.takenBackAt && {
      ...{ at: purchase.takenBackAt.toISOString(), by: by(purchase.takenBackBy) },
      reason: purchase.takenBackReason,
    },
    lines: lines.map(({ id: lineId, itemId, amount, pricePaise }) => ({
      ...{ id: lineId, itemId, amount, pricePaise },
      ...{ name: items.get(itemId)?.name ?? '', unit: items.get(itemId)?.unit ?? 'piece' },
    })),
  };
}
