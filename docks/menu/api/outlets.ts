import type { TenantSession, Tx } from '@flicker/db';
import type { CallAnswer, CallInput, menuCalls } from '@flicker/schemas';
import { sendEvents } from '@flicker/station/events';
import { tellPublic, tellScreens } from '@flicker/station/live';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { menuManifest } from '../manifest';
import { editItem, type Change } from './changes';
import type { PriceSet } from './input';
import { combosWith } from './items';
import { loadMenu, lockMenu, type Item, type Menu } from './store';

type Input<K extends keyof typeof menuCalls> = CallInput<(typeof menuCalls)[K]>;
type Answer<K extends keyof typeof menuCalls> = CallAnswer<(typeof menuCalls)[K]>;
type Log = Change['log'];

const o = t.outletItems;

const priceSetOf = (p: PriceSet): PriceSet => ({
  pricePaise: p.pricePaise,
  parcelPaise: p.parcelPaise,
  deliveryPaise: p.deliveryPaise,
});
const samePrices = (a: PriceSet, b: PriceSet) =>
  a.pricePaise === b.pricePaise &&
  a.parcelPaise === b.parcelPaise &&
  a.deliveryPaise === b.deliveryPaise;

/** What has a price of its own: the dish, or each of its sizes. */
const pricedParts = (item: Item) =>
  item.prices === null
    ? item.variants.map((v) => ({ targetId: v.id, size: v.name, shared: priceSetOf(v) }))
    : [{ targetId: item.id, size: null, shared: item.prices }];

function findPriced(menu: Menu, targetId: string) {
  for (const item of menu.items) {
    const part = pricedParts(item).find((p) => p.targetId === targetId);
    if (part !== undefined) return { item, ...part };
  }
  return undefined;
}

const ownRow = (row: typeof o.$inferSelect): PriceSet | null =>
  row.pricePaise === null
    ? null
    : {
        pricePaise: row.pricePaise,
        parcelPaise: row.parcelPaise,
        deliveryPaise: row.deliveryPaise,
      };

/** The outlet of this transaction. What is kept for one outlet is never saved without. */
async function outletHere(tx: Tx): Promise<string> {
  const { rows } = await tx.execute<{ id: string | null }>(sql`SELECT app.outlet_id() AS id`);
  const id = rows[0]?.id ?? null;
  if (id === null) throw new Error('This belongs to one outlet, and none was chosen');
  return id;
}

/** The whole menu as it is set for one outlet, whatever the hour. */
export async function readOutletMenu(
  tx: Tx,
  session: TenantSession,
): Promise<Answer<'readOutletMenu'>> {
  const outletId = await outletHere(tx);
  const menu = await loadMenu(tx, session);
  const rows = await tx
    .select()
    .from(o)
    .where(and(eq(o.tenantId, session.tenantId), eq(o.outletId, outletId)));
  const byTarget = new Map(rows.map((row) => [row.targetId, row]));
  const categories = menu.categories.flatMap(({ id, name }) => {
    const items = menu.items
      .filter((i) => i.categoryId === id)
      .map((item) => ({
        itemId: item.id,
        name: item.name,
        diet: item.diet,
        soldBy: item.soldBy,
        channels: [...item.channels],
        leftOut: byTarget.get(item.id)?.leftOut === true,
        prices: pricedParts(item).map((part) => {
          const row = byTarget.get(part.targetId);
          return { ...part, own: row === undefined ? null : ownRow(row) };
        }),
      }));
    return items.length === 0 ? [] : [{ categoryId: id, name, items }];
  });
  return { ok: true, value: { categories } };
}

/** Says it to the screens, the diners and the other docks of this outlet. */
async function tellHere(
  tx: Tx,
  session: TenantSession,
  changeId: string,
  menu: Menu,
  itemId: string,
): Promise<void> {
  const recordIds = [itemId, ...combosWith(menu, itemId)];
  await sendEvents(tx, session, menuManifest, { type: 'menu.item.changed', recordIds, changeId });
  for (const id of recordIds) tellScreens(session, menuManifest, id);
  tellPublic(session, menuManifest, changeId);
}

/** The outlet's own price for a dish or a size. Null: the price of the menu, also when that changes. */
export async function setOutletPrice(
  tx: Tx,
  session: TenantSession,
  { changeId, targetId, prices }: Input<'setOutletPrice'>,
  log: Log,
): Promise<Answer<'setOutletPrice'>> {
  const outletId = await outletHere(tx);
  const { tenantId } = session;
  await lockMenu(tx, session);
  const menu = await loadMenu(tx, session);
  const found = findPriced(menu, targetId);
  if (found === undefined) return { ok: false, refusal: { reason: 'not_found' } };
  const row = prices ?? { pricePaise: null, parcelPaise: null, deliveryPaise: null };
  const was = await tx
    .select()
    .from(o)
    .where(and(eq(o.tenantId, tenantId), eq(o.outletId, outletId), eq(o.targetId, targetId)));
  const before = was[0] === undefined ? null : ownRow(was[0]);
  const same = prices === null ? before === null : before !== null && samePrices(before, prices);
  if (!same) {
    await tx
      .insert(o)
      .values({ tenantId, outletId, targetId, ...row })
      .onConflictDoUpdate({
        target: [o.tenantId, o.outletId, o.targetId],
        set: { ...row, updatedAt: sql`now()` },
      });
    await log('menu.outlet_price_set', {
      recordId: found.item.id,
      ...(prices === null ? {} : { amountPaise: prices.pricePaise }),
      details: {
        outlet: outletId,
        target: targetId,
        ...(before === null ? {} : { was: before.pricePaise }),
        now: prices === null ? 'shared' : prices.pricePaise,
      },
    });
    await tellHere(tx, session, changeId, menu, found.item.id);
  }
  return { ok: true, value: { targetId, prices } };
}

/** Takes a dish off the menu of this outlet, or puts it back. A combo that contains it goes with it. */
export async function setLeftOut(
  tx: Tx,
  session: TenantSession,
  { changeId, itemId, leftOut }: Input<'setLeftOut'>,
  log: Log,
): Promise<Answer<'setLeftOut'>> {
  const outletId = await outletHere(tx);
  const { tenantId } = session;
  await lockMenu(tx, session);
  const menu = await loadMenu(tx, session);
  if (!menu.items.some((i) => i.id === itemId)) {
    return { ok: false, refusal: { reason: 'not_found' } };
  }
  await tx
    .insert(o)
    .values({ tenantId, outletId, targetId: itemId, leftOut })
    .onConflictDoUpdate({
      target: [o.tenantId, o.outletId, o.targetId],
      set: { leftOut, updatedAt: sql`now()` },
    });
  await log(leftOut ? 'menu.left_out' : 'menu.put_back', {
    recordId: itemId,
    details: { outlet: outletId },
  });
  await tellHere(tx, session, changeId, menu, itemId);
  return { ok: true, value: { itemId, leftOut } };
}

/** The price of the menu, and every outlet that asks its own. Needs a transaction at no outlet. */
export async function readOwnPrices(
  tx: Tx,
  session: TenantSession,
  { targetId }: Input<'readOwnPrices'>,
): Promise<Answer<'readOwnPrices'>> {
  const found = findPriced(await loadMenu(tx, session), targetId);
  if (found === undefined) return { ok: false, refusal: { reason: 'not_found' } };
  const { item, size, shared } = found;
  const rows = await tx
    .select()
    .from(o)
    .where(
      and(eq(o.tenantId, session.tenantId), eq(o.targetId, targetId), isNotNull(o.pricePaise)),
    );
  const outlets = rows.flatMap((row) => {
    const own = ownRow(row);
    return own === null ? [] : [{ outletId: row.outletId, own }];
  });
  return {
    ok: true,
    value: { itemId: item.id, name: item.name, size, soldBy: item.soldBy, shared, outlets },
  };
}

/**
 * Gives the menu another price, which every outlet without its own follows. An own price goes only
 * where somebody said so, and only if it is still the one they saw.
 */
export async function pushPrice(
  change: Change,
  { targetId, was, prices, replace }: Input<'pushPrice'>,
): Promise<Answer<'pushPrice'>> {
  const { tx, session, log } = change;
  const { tenantId } = session;
  await lockMenu(tx, session);
  const found = findPriced(await loadMenu(tx, session), targetId);
  if (found === undefined) return { ok: false, refusal: { reason: 'not_found' } };
  const now = await readOwnPrices(tx, session, { targetId });
  if (!now.ok) return now;
  const own = new Map(now.value.outlets.map((x) => [x.outletId, x.own]));
  const asSeen =
    samePrices(found.shared, was) &&
    replace.every(({ outletId, own: seen }) => {
      const there = own.get(outletId);
      return there !== undefined && samePrices(there, seen);
    });
  if (!asSeen) return { ok: false, refusal: { reason: 'changed_by_someone' } };

  const { item } = found;
  if (!samePrices(was, prices)) {
    const record = {
      ...item,
      channels: [...item.channels],
      parts: [...item.parts],
      prices: item.prices === null ? null : prices,
      variants: item.variants.map(({ id, name, ...v }) => ({
        ...{ id, name },
        ...(id === targetId ? prices : priceSetOf(v)),
      })),
      groups: item.groups.map((g) => ({
        ...{ id: g.id, name: g.name, min: g.min, max: g.max },
        choices: g.choices.map(({ id, name, pricePaise }) => ({ id, name, pricePaise })),
      })),
    };
    await editItem(change, { id: item.id, version: item.version, record });
  }
  const ids = replace.map((r) => r.outletId);
  if (ids.length > 0) {
    await tx
      .update(o)
      .set({ pricePaise: null, parcelPaise: null, deliveryPaise: null, updatedAt: sql`now()` })
      .where(and(eq(o.tenantId, tenantId), eq(o.targetId, targetId), inArray(o.outletId, ids)));
    for (const { outletId, own: before } of replace) {
      await log('menu.outlet_price_set', {
        recordId: item.id,
        details: { outlet: outletId, target: targetId, was: before.pricePaise, now: 'shared' },
      });
    }
    await change.tell('menu.item.changed', [item.id]);
  }
  return { ok: true, value: { targetId, prices, replaced: ids } };
}
