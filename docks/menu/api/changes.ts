import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import { sendEvents } from '@flicker/station/events';
import { tellPublic, tellScreens } from '@flicker/station/live';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import * as t from '../db/schema';
import { menuManifest } from '../manifest';
import {
  MAX_CATEGORIES,
  MAX_TIMED_MENUS,
  nameKey,
  type categoryInput,
  type ItemInput,
  type TimedMenuInput,
} from './input';
import {
  checkItem,
  combosWith,
  dropPhoto,
  priceList,
  requireNewItem,
  requirePhoto,
  requireRoom,
  saveItems,
  toDraft,
  type ItemDraft,
} from './items';
import { current, loadMenu, refuse, type Item } from './store';

/** One change to the menu, by a route or from a device that had no internet. */
export interface Change {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly changeId: string;
  /** Tells other docks and open screens. Call it after changing the records. */
  readonly tell: (
    type: 'menu.item.changed' | 'menu.category.changed',
    ids: readonly string[],
  ) => Promise<void>;
  readonly log: (action: string, details?: LogDetails) => Promise<void>;
}
export interface LogDetails {
  readonly recordId?: string;
  readonly amountPaise?: number;
  readonly details?: Readonly<Record<string, string | number | readonly string[]>>;
}

export const tellAll =
  (tx: Tx, session: TenantSession, changeId: string): Change['tell'] =>
  async (type, ids) => {
    await sendEvents(tx, session, menuManifest, {
      type,
      recordIds: ids,
      changeId,
      // One menu serves all outlets.
      everywhere: true,
    });
    for (const id of ids) tellScreens(session, menuManifest, id);
    // Once, however many items an upload changed: the page loads the whole menu again anyway, and
    // finds out by itself what is on it. Strangers do not need to know which records those were.
    if (ids.length > 0) tellPublic(session, menuManifest, changeId);
  };

/** Says in the log which prices changed. An entry has room for the first 12. */
async function logPrices(change: Change, was: Item | undefined, now: ItemDraft): Promise<void> {
  const before: ReadonlyMap<string, number> =
    was === undefined ? new Map() : priceList(toDraft(was));
  const after = priceList(now);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (key) => before.get(key) !== after.get(key),
  );
  if (was !== undefined && changed.length === 0 && was.taxId === now.taxId) return;
  const listed = (prices: ReadonlyMap<string, number>) =>
    changed.slice(0, 12).flatMap((key) => {
      const paise = prices.get(key);
      return paise === undefined ? [] : [`${key}:${paise}`];
    });
  await change.log(was === undefined ? 'menu.item_added' : 'menu.price_changed', {
    recordId: now.id,
    ...(now.prices === null ? {} : { amountPaise: now.prices.pricePaise }),
    details: {
      ...(was === undefined ? {} : { was: listed(before), wasTax: was.taxId }),
      now: listed(after),
      tax: now.taxId,
      changes: changed.length,
    },
  });
}

/** Saves items and tells everyone. The menu is locked and the drafts are checked. */
export async function store(change: Change, before: readonly Item[], drafts: readonly ItemDraft[]) {
  const { tx, session } = change;
  await saveItems(tx, session, drafts);
  const old = new Map(before.map((i) => [i.id, i]));
  for (const draft of drafts) {
    const was = old.get(draft.id);
    await logPrices(change, was?.archived === true ? undefined : was, draft);
    if (was !== undefined && was.photoId !== draft.photoId)
      await dropPhoto(tx, session, was.photoId);
  }
  await change.tell(
    'menu.item.changed',
    drafts.map((d) => d.id),
  );
}

export async function archiveItems(change: Change, items: readonly Item[]): Promise<void> {
  const ids = items.map((i) => i.id);
  if (ids.length === 0) return;
  const { tx, session } = change;
  await tx
    .update(t.items)
    .set({ archivedAt: sql`now()`, updatedAt: sql`now()`, version: sql`${t.items.version} + 1` })
    .where(and(eq(t.items.tenantId, session.tenantId), inArray(t.items.id, ids)));
  for (const recordId of ids) await change.log('menu.item_archived', { recordId });
  await change.tell('menu.item.changed', ids);
}

/** Behind every category there is, by this many places. */
export const lastCategory = (tenantId: string, places: number) =>
  sql`(SELECT coalesce(max(position), 0) FROM dk_menu_categories WHERE tenant_id = ${tenantId}) + ${places}::int`;

function requireItems(items: readonly Item[], ids: readonly string[]): void {
  const live = new Set(items.map((i) => i.id));
  const missing = ids.filter((id) => !live.has(id));
  if (missing.length > 0) refuse('not_on_menu', { itemIds: missing });
}

async function setTimedItems(
  tx: Tx,
  { tenantId }: TenantSession,
  timedMenuId: string,
  itemIds: readonly string[],
): Promise<void> {
  // Archived items are not in the editor. They keep their hours for when they come back.
  const live = tx
    .select({ id: t.items.id })
    .from(t.items)
    .where(and(eq(t.items.tenantId, tenantId), isNull(t.items.archivedAt)));
  await tx
    .delete(t.timedItems)
    .where(
      and(
        eq(t.timedItems.tenantId, tenantId),
        eq(t.timedItems.timedMenuId, timedMenuId),
        inArray(t.timedItems.itemId, live),
      ),
    );
  if (itemIds.length === 0) return;
  await tx
    .insert(t.timedItems)
    .values(itemIds.map((itemId) => ({ tenantId, id: randomUUID(), timedMenuId, itemId })));
}

type CategoryInput = z.infer<typeof categoryInput>;
interface Added<R> {
  readonly id: string;
  readonly record: R;
}
interface Edited<R> extends Added<R> {
  /** The version it was made from. */
  readonly version: number;
}
type Archived = Omit<Edited<unknown>, 'record'>;
interface Saved {
  readonly id: string;
  readonly version: number;
}

export async function addCategory(change: Change, input: Added<CategoryInput>): Promise<Saved> {
  const { tx, session, tell } = change;
  const { tenantId } = session;
  const { id } = input;
  const { name } = input.record;
  const { categories } = await loadMenu(tx, session);
  if (categories.some((x) => nameKey(x.name) === nameKey(name))) refuse('name_taken');
  if (categories.length >= MAX_CATEGORIES) refuse('menu_full', { most: MAX_CATEGORIES });
  await tx.insert(t.categories).values({ tenantId, id, name, position: lastCategory(tenantId, 1) });
  await requireRoom(tx, session, ['categories']);
  await tell('menu.category.changed', [id]);
  return { id, version: 1 };
}

export async function editCategory(change: Change, input: Edited<CategoryInput>): Promise<Saved> {
  const { tx, session, tell } = change;
  const { id } = input;
  const { categories } = await loadMenu(tx, session);
  const { name } = input.record;
  const { version } = current(categories, id, input.version);
  if (categories.some((x) => x.id !== id && nameKey(x.name) === nameKey(name))) {
    refuse('name_taken');
  }
  await tx
    .update(t.categories)
    .set({ name, version: version + 1, updatedAt: sql`now()` })
    .where(and(eq(t.categories.tenantId, session.tenantId), eq(t.categories.id, id)));
  await tell('menu.category.changed', [id]);
  return { id, version: version + 1 };
}

export async function archiveCategory(change: Change, input: Archived): Promise<Saved> {
  const { tx, session, tell, log } = change;
  const { id } = input;
  const menu = await loadMenu(tx, session);
  const { version } = current(menu.categories, id, input.version);
  const left = menu.items.filter((i) => i.categoryId === id).length;
  if (left > 0) refuse('category_not_empty', { items: left });
  await tx
    .update(t.categories)
    .set({ archivedAt: sql`now()`, version: version + 1, updatedAt: sql`now()` })
    .where(and(eq(t.categories.tenantId, session.tenantId), eq(t.categories.id, id)));
  await log('menu.category_archived', { recordId: id });
  await tell('menu.category.changed', [id]);
  return { id, version: version + 1 };
}

export async function addItem(change: Change, input: Added<ItemInput>): Promise<Saved> {
  const { tx, session } = change;
  const draft = { ...input.record, id: input.id };
  await requireNewItem(tx, session, draft.id);
  await requirePhoto(tx, session, draft.photoId);
  checkItem(await loadMenu(tx, session), draft);
  await store(change, [], [draft]);
  return { id: draft.id, version: 1 };
}

export async function editItem(change: Change, input: Edited<ItemInput>): Promise<Saved> {
  const { id } = input;
  const { tx, session } = change;
  const menu = await loadMenu(tx, session);
  const { version } = current(menu.items, id, input.version);
  const draft = { ...input.record, id };
  await requirePhoto(tx, session, draft.photoId);
  checkItem(menu, draft);
  await store(change, menu.items, [draft]);
  return { id, version: version + 1 };
}

export async function archiveItem(change: Change, input: Archived): Promise<Saved> {
  const { id } = input;
  const menu = await loadMenu(change.tx, change.session);
  const item = current(menu.items, id, input.version);
  const comboIds = combosWith(menu, id);
  if (comboIds.length > 0) refuse('used_in_combo', { itemId: id, comboIds });
  await archiveItems(change, [item]);
  return { id, version: item.version + 1 };
}

export async function addTimedMenu(change: Change, input: Added<TimedMenuInput>): Promise<Saved> {
  const { tx, session, tell } = change;
  const { id } = input;
  const { itemIds, ...record } = input.record;
  const { timedMenus, items } = await loadMenu(tx, session);
  if (timedMenus.some((m) => nameKey(m.name) === nameKey(record.name))) refuse('name_taken');
  if (timedMenus.length >= MAX_TIMED_MENUS) refuse('menu_full', { most: MAX_TIMED_MENUS });
  requireItems(items, itemIds);
  await tx.insert(t.timedMenus).values({ tenantId: session.tenantId, id, ...record });
  await requireRoom(tx, session, ['timedMenus']);
  await setTimedItems(tx, session, id, itemIds);
  await tell('menu.item.changed', itemIds);
  return { id, version: 1 };
}

export async function editTimedMenu(change: Change, input: Edited<TimedMenuInput>): Promise<Saved> {
  const { tx, session, tell } = change;
  const { id } = input;
  const { itemIds, ...record } = input.record;
  const { timedMenus, items } = await loadMenu(tx, session);
  const was = current(timedMenus, id, input.version);
  if (timedMenus.some((m) => m.id !== id && nameKey(m.name) === nameKey(record.name))) {
    refuse('name_taken');
  }
  requireItems(items, itemIds);
  await tx
    .update(t.timedMenus)
    .set({ ...record, version: was.version + 1, updatedAt: sql`now()` })
    .where(and(eq(t.timedMenus.tenantId, session.tenantId), eq(t.timedMenus.id, id)));
  await setTimedItems(tx, session, id, itemIds);
  await tell('menu.item.changed', [...new Set([...was.itemIds, ...itemIds])]);
  return { id, version: was.version + 1 };
}

export async function archiveTimedMenu(change: Change, input: Archived): Promise<Saved> {
  const { tx, session, tell, log } = change;
  const { id } = input;
  const was = current((await loadMenu(tx, session)).timedMenus, id, input.version);
  await tx
    .update(t.timedMenus)
    .set({ archivedAt: sql`now()`, version: was.version + 1, updatedAt: sql`now()` })
    .where(and(eq(t.timedMenus.tenantId, session.tenantId), eq(t.timedMenus.id, id)));
  await log('menu.timed_menu_archived', { recordId: id });
  await tell('menu.item.changed', was.itemIds);
  return { id, version: was.version + 1 };
}
