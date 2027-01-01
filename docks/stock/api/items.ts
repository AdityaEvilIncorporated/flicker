import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { isLow, MOST_ITEMS, sameKind, type Unit } from '../rules';
import type { CountBody, WasteBody } from '../offline-bodies';
import {
  addCounts,
  addMoves,
  itemsOf,
  lastCounts,
  lockStock,
  movesOfChange,
  refuse,
  type Act,
  type Item,
  itemFields,
  type Place,
} from './store';

const i = t.items;
export interface ItemInput {
  readonly name: string;
  readonly unit: Unit;
  readonly low: number | null;
}

export const activeItems = ({ tx, session }: Place): Promise<Item[]> =>
  tx
    .select(itemFields)
    .from(i)
    .where(and(eq(i.tenantId, session.tenantId), isNull(i.archivedAt)))
    .orderBy(asc(sql`lower(${i.name})`), asc(i.id));

export const itemView = (item: Item, countedAt?: Date) => ({
  ...{ id: item.id, name: item.name, unit: item.unit, low: item.low, amount: item.amount },
  isLow: item.archivedAt === null && isLow(item),
  isArchived: item.archivedAt !== null,
  countedAt: countedAt?.toISOString() ?? null,
});

export async function listItems(place: Place) {
  const [items, counted] = [await activeItems(place), await lastCounts(place)];
  return { items: items.map((one) => itemView(one, counted.get(one.id))) };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** New items, with what is there of them now if somebody knows. A name that is there is left out. */
export async function addItems(
  act: Act,
  added: readonly (ItemInput & { readonly id: string; readonly amount: number | null })[],
): Promise<{ added: number; there: number }> {
  await lockStock(act);
  const { tx, session, log } = act;
  const before = await activeItems(act);
  const names = new Set(before.map((one) => one.name.toLowerCase()));
  const fresh = added.filter(({ name }) => {
    const isNew = !names.has(name.toLowerCase());
    names.add(name.toLowerCase());
    return isNew;
  });
  if (before.length + fresh.length > MOST_ITEMS) refuse('too_many', { most: MOST_ITEMS });
  if (fresh.length > 0) {
    const saved = await tx
      .insert(i)
      .values(
        fresh.map(({ id, name, unit, low }) => ({
          ...{ tenantId: session.tenantId, id, name, unit, low },
        })),
      )
      .onConflictDoNothing({ target: [i.tenantId, i.id] })
      .returning({ id: i.id });
    if (saved.length !== fresh.length) refuse('id_used');
    const counts = fresh.flatMap(({ id, amount }) =>
      amount === null ? [] : [{ itemId: id, amount }],
    );
    await addCounts(act, counts);
    await log({ action: 'stock.items_added', details: { count: fresh.length } });
  }
  return { added: fresh.length, there: added.length - fresh.length };
}

export async function addItem(act: Act, input: ItemInput & { readonly amount: number | null }) {
  await lockStock(act);
  const id = act.changeId;
  const [known] = await act.tx
    .select()
    .from(i)
    .where(and(eq(i.tenantId, act.session.tenantId), eq(i.id, id)));
  if (known !== undefined) {
    if (!same(known.name, input.name)) refuse('id_used');
    return { id };
  }
  const { added } = await addItems(act, [{ id, ...input }]);
  if (added === 0) refuse('name_taken');
  return { id };
}

async function activeItem(act: Act, id: string): Promise<Item> {
  const item = (await itemsOf(act, [id])).get(id);
  if (item === undefined || item.archivedAt !== null) return refuse('not_found');
  return item;
}

export async function changeItem(act: Act, id: string, input: ItemInput) {
  await lockStock(act);
  const item = await activeItem(act, id);
  if (!sameKind(item.unit, input.unit)) refuse('other_kind');
  const others = (await activeItems(act)).filter((one) => one.id !== id);
  if (others.some((one) => same(one.name, input.name))) refuse('name_taken');
  await act.tx
    .update(i)
    .set({ name: input.name, unit: input.unit, low: input.low })
    .where(and(eq(i.tenantId, act.session.tenantId), eq(i.id, id)));
  await act.log({ action: 'stock.item_changed', recordId: id });
  return { id };
}

/** Takes it off the list and out of the recipes. Everything that happened to it stays. */
export async function archiveItem(act: Act, id: string) {
  await lockStock(act);
  const item = (await itemsOf(act, [id])).get(id);
  if (item !== undefined && item.archivedAt === null) {
    const { tenantId } = act.session;
    const r = t.recipeParts;
    await act.tx.delete(r).where(and(eq(r.tenantId, tenantId), eq(r.itemId, id)));
    await act.tx
      .update(i)
      .set({ archivedAt: act.at })
      .where(and(eq(i.tenantId, tenantId), eq(i.id, id)));
    await act.log({ action: 'stock.item_archived', recordId: id });
  }
  return { id };
}

/** An item that left the list meanwhile is counted all the same: nothing somebody did is lost. */
export async function saveCount(act: Act, { counts }: CountBody) {
  await lockStock(act);
  const before = await movesOfChange(act);
  if (before.length > 0) {
    const was = new Map(before.map((one) => [one.itemId, one.counted]));
    if (was.size !== counts.length || counts.some((one) => was.get(one.itemId) !== one.amount)) {
      refuse('id_used');
    }
    return { counted: counts.length };
  }
  await addCounts(act, counts);
  await act.log({ action: 'stock.counted', details: { count: counts.length } });
  return { counted: counts.length };
}

export async function saveWaste(act: Act, { itemId, amount, reason }: WasteBody) {
  await lockStock(act);
  const [before] = await movesOfChange(act);
  if (before !== undefined) {
    const isSame =
      before.kind === 'wasted' &&
      before.itemId === itemId &&
      before.amount === -amount &&
      before.reason === reason;
    return isSame ? { itemId } : refuse('id_used');
  }
  await itemsOf(act, [itemId]);
  await addMoves(act, [{ itemId, kind: 'wasted', amount: -amount, reason }]);
  await act.log({ action: 'stock.wasted', recordId: itemId });
  return { itemId };
}
