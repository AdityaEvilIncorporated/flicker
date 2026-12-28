import type { TenantSession, Tx } from '@flicker/db';
import { and, eq, inArray, isNull, sql, type AnyColumn } from 'drizzle-orm';
import * as t from '../db/schema';
import { MAX_ITEMS, nameKey, type ItemInput } from './input';
import { refuse, type Item, type Menu } from './store';

export interface ItemDraft extends ItemInput {
  readonly id: string;
}

/** The combos that contain this item. While there are any, it must stay as they need it. */
export const combosWith = (menu: Menu, itemId: string) =>
  menu.items
    .filter((i) => !i.archived && i.parts.some((p) => p.itemId === itemId))
    .map((i) => i.id);

/** Refuses an item that does not fit the rest of the menu. */
export function checkItem(menu: Menu, draft: ItemDraft): void {
  if (!menu.categories.some((c) => c.id === draft.categoryId)) refuse('no_category');
  if (!menu.taxes.some((x) => x.id === draft.taxId)) refuse('no_tax');
  const live = menu.items.filter((i) => !i.archived && i.id !== draft.id);
  const twin = live.find(
    (i) => i.categoryId === draft.categoryId && nameKey(i.name) === nameKey(draft.name),
  );
  if (twin !== undefined) refuse('name_taken', { itemId: twin.id });
  for (const { itemId } of draft.parts) {
    const part = live.find((i) => i.id === itemId);
    // A combo inside a combo would hide what the kitchen has to make.
    if (part === undefined || part.soldBy !== 'piece' || part.parts.length > 0) {
      refuse('bad_part', { itemId });
    }
  }
  if (draft.parts.length > 0 || draft.soldBy === 'weight') {
    const comboIds = combosWith(menu, draft.id);
    if (comboIds.length > 0) refuse('used_in_combo', { itemId: draft.id, comboIds });
  }
}

/** The saved item in the shape its screen sends, to restore or change part of it. */
export function toDraft(item: Item): ItemDraft {
  return {
    id: item.id,
    categoryId: item.categoryId,
    taxId: item.taxId,
    photoId: item.photoId,
    name: item.name,
    description: item.description,
    diet: item.diet,
    soldBy: item.soldBy,
    channels: [...item.channels],
    prices: item.prices,
    variants: item.variants.map(({ id, name, pricePaise, parcelPaise, deliveryPaise }) => ({
      id,
      name,
      pricePaise,
      parcelPaise,
      deliveryPaise,
    })),
    groups: item.groups.map(({ id, name, min, max, choices }) => ({
      id,
      name,
      min,
      max,
      choices: choices.map((c) => ({ id: c.id, name: c.name, pricePaise: c.pricePaise })),
    })),
    parts: item.parts.map((p) => ({ ...p })),
  };
}

/** Postgres takes 65,535 values in one statement. No row here has more than 8. */
const ROWS_AT_ONCE = 5000;
function inParts<T>(rows: readonly T[]): T[][] {
  const parts: T[][] = [];
  for (let at = 0; at < rows.length; at += ROWS_AT_ONCE)
    parts.push(rows.slice(at, at + ROWS_AT_ONCE));
  return parts;
}
/** `NOT IN` as one value, however long the list is. */
const notOneOf = (column: AnyColumn, rows: readonly { readonly id: string }[]) =>
  sql`${column} <> ALL(${`{${rows.map((r) => r.id).join(',')}}`}::uuid[])`;

/**
 * Saves whole items. A variant, group or choice that is no longer in one is archived, and one that
 * comes back keeps its sold-out mark. Call it with the menu locked, after `checkItem`.
 */
export async function saveItems(
  tx: Tx,
  { tenantId }: TenantSession,
  drafts: readonly ItemDraft[],
): Promise<void> {
  if (drafts.length === 0) return;
  const itemIds = drafts.map((d) => d.id);

  await tx
    .insert(t.items)
    .values(
      drafts.map((d, place) => ({
        tenantId,
        id: d.id,
        categoryId: d.categoryId,
        taxId: d.taxId,
        photoId: d.photoId,
        name: d.name,
        description: d.description,
        diet: d.diet,
        soldBy: d.soldBy,
        channels: d.channels,
        pricePaise: d.prices?.pricePaise ?? null,
        parcelPaise: d.prices?.parcelPaise ?? null,
        deliveryPaise: d.prices?.deliveryPaise ?? null,
        // New items go last, in the order given.
        position: sql`(SELECT coalesce(max(position), 0) FROM dk_menu_items WHERE tenant_id = ${tenantId}) + ${place + 1}::int`,
      })),
    )
    .onConflictDoUpdate({
      target: [t.items.tenantId, t.items.id],
      set: {
        categoryId: sql`excluded.category_id`,
        taxId: sql`excluded.tax_id`,
        photoId: sql`excluded.photo_id`,
        name: sql`excluded.name`,
        description: sql`excluded.description`,
        diet: sql`excluded.diet`,
        soldBy: sql`excluded.sold_by`,
        channels: sql`excluded.channels`,
        pricePaise: sql`excluded.price_paise`,
        parcelPaise: sql`excluded.parcel_paise`,
        deliveryPaise: sql`excluded.delivery_paise`,
        version: sql`${t.items.version} + 1`,
        archivedAt: null,
        updatedAt: sql`now()`,
      },
    });

  const variants = drafts.flatMap((d) =>
    d.variants.map((v, position) => ({ tenantId, itemId: d.id, position, ...v })),
  );
  for (const rows of inParts(variants)) {
    const saved = await tx
      .insert(t.variants)
      .values(rows)
      .onConflictDoUpdate({
        target: [t.variants.tenantId, t.variants.id],
        set: {
          name: sql`excluded.name`,
          pricePaise: sql`excluded.price_paise`,
          parcelPaise: sql`excluded.parcel_paise`,
          deliveryPaise: sql`excluded.delivery_paise`,
          position: sql`excluded.position`,
          archivedAt: null,
        },
        setWhere: sql`${t.variants.itemId} = excluded.item_id`,
      })
      .returning({ id: t.variants.id });
    if (saved.length !== rows.length) refuse('id_used');
  }
  await tx
    .update(t.variants)
    .set({ archivedAt: sql`now()` })
    .where(
      and(
        eq(t.variants.tenantId, tenantId),
        inArray(t.variants.itemId, itemIds),
        isNull(t.variants.archivedAt),
        notOneOf(t.variants.id, variants),
      ),
    );

  const groups = drafts.flatMap((d) =>
    d.groups.map(({ id, name, min, max }, position) => ({
      tenantId,
      itemId: d.id,
      position,
      id,
      name,
      min,
      max,
    })),
  );
  for (const rows of inParts(groups)) {
    const saved = await tx
      .insert(t.groups)
      .values(rows)
      .onConflictDoUpdate({
        target: [t.groups.tenantId, t.groups.id],
        set: {
          name: sql`excluded.name`,
          min: sql`excluded.min_count`,
          max: sql`excluded.max_count`,
          position: sql`excluded.position`,
          archivedAt: null,
        },
        setWhere: sql`${t.groups.itemId} = excluded.item_id`,
      })
      .returning({ id: t.groups.id });
    if (saved.length !== rows.length) refuse('id_used');
  }
  const choices = drafts.flatMap((d) =>
    d.groups.flatMap((g) =>
      g.choices.map((c, position) => ({ tenantId, groupId: g.id, position, ...c })),
    ),
  );
  for (const rows of inParts(choices)) {
    const saved = await tx
      .insert(t.choices)
      .values(rows)
      .onConflictDoUpdate({
        target: [t.choices.tenantId, t.choices.id],
        set: {
          name: sql`excluded.name`,
          pricePaise: sql`excluded.price_paise`,
          position: sql`excluded.position`,
          archivedAt: null,
        },
        setWhere: sql`${t.choices.groupId} = excluded.group_id`,
      })
      .returning({ id: t.choices.id });
    if (saved.length !== rows.length) refuse('id_used');
  }
  const ownGroups = tx
    .select({ id: t.groups.id })
    .from(t.groups)
    .where(and(eq(t.groups.tenantId, tenantId), inArray(t.groups.itemId, itemIds)));
  await tx
    .update(t.choices)
    .set({ archivedAt: sql`now()` })
    .where(
      and(
        eq(t.choices.tenantId, tenantId),
        inArray(t.choices.groupId, ownGroups),
        isNull(t.choices.archivedAt),
        notOneOf(t.choices.id, choices),
      ),
    );
  await tx
    .update(t.groups)
    .set({ archivedAt: sql`now()` })
    .where(
      and(
        eq(t.groups.tenantId, tenantId),
        inArray(t.groups.itemId, itemIds),
        isNull(t.groups.archivedAt),
        notOneOf(t.groups.id, groups),
      ),
    );

  await tx
    .delete(t.comboParts)
    .where(and(eq(t.comboParts.tenantId, tenantId), inArray(t.comboParts.comboId, itemIds)));
  const parts = drafts.flatMap((d) =>
    d.parts.map((p, position) => ({ tenantId, comboId: d.id, position, ...p })),
  );
  for (const rows of inParts(parts)) await tx.insert(t.comboParts).values(rows);

  const [live] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(t.items)
    .where(and(eq(t.items.tenantId, tenantId), isNull(t.items.archivedAt)));
  if ((live?.count ?? 0) > MAX_ITEMS) refuse('menu_full', { most: MAX_ITEMS });
}

/** A photo that no item shows any more is not worth its space on the disk. */
export async function dropPhoto(
  tx: Tx,
  { tenantId }: TenantSession,
  photoId: string | null,
): Promise<void> {
  if (photoId === null) return;
  const [user] = await tx
    .select({ id: t.items.id })
    .from(t.items)
    .where(and(eq(t.items.tenantId, tenantId), eq(t.items.photoId, photoId)))
    .limit(1);
  if (user !== undefined) return;
  await tx.delete(t.photos).where(and(eq(t.photos.tenantId, tenantId), eq(t.photos.id, photoId)));
}

export async function requirePhoto(
  tx: Tx,
  { tenantId }: TenantSession,
  photoId: string | null,
): Promise<void> {
  if (photoId === null) return;
  const [photo] = await tx
    .select({ id: t.photos.id })
    .from(t.photos)
    .where(and(eq(t.photos.tenantId, tenantId), eq(t.photos.id, photoId)));
  if (photo === undefined) refuse('no_photo');
}

export async function requireNewItem(
  tx: Tx,
  { tenantId }: TenantSession,
  id: string,
): Promise<void> {
  const [taken] = await tx
    .select({ id: t.items.id })
    .from(t.items)
    .where(and(eq(t.items.tenantId, tenantId), eq(t.items.id, id)));
  if (taken !== undefined) refuse('id_used');
}

/** Every price of an item by what it is for, to say in the activity log what changed. */
export function priceList(item: Pick<ItemDraft, 'id' | 'prices' | 'variants' | 'groups'>) {
  const list = new Map<string, number>();
  const add = (id: string, p: NonNullable<ItemDraft['prices']>) => {
    list.set(`dine_in:${id}`, p.pricePaise);
    list.set(`parcel:${id}`, p.parcelPaise ?? p.pricePaise);
    list.set(`delivery:${id}`, p.deliveryPaise ?? p.pricePaise);
  };
  if (item.prices !== null) add(item.id, item.prices);
  for (const v of item.variants) add(v.id, v);
  for (const g of item.groups) {
    for (const c of g.choices) list.set(`choice:${c.id}`, c.pricePaise);
  }
  return list;
}
