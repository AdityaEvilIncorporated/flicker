import type { Tx, TenantSession } from '@flicker/db';
import type { DockRouteDeps, PublicRouteDeps, PublicRoutes } from '@flicker/dock-sdk';
import type { MenuCategory, MenuItem } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { codesForPlaces, replaceCode } from '@flicker/station/public';
import { readSettings } from '@flicker/station/settings';
import { getPrincipal, requirePermission } from '@flicker/station/staff';
import { and, eq, exists, isNull, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { whatsappDigits, type PublicItem, type PublicMenu } from '../client/public-menu';
import * as t from '../db/schema';
import { menuManifest } from '../manifest';
import { menuNow } from './rules';
import { readLook, shownLook } from './look';
import { loadMenu } from './store';

/** Tax is already in the price, or there is none to add. */
const taxIncluded = (taxClass: string) =>
  taxClass.endsWith('_incl') || taxClass === 'exempt' || taxClass === 'gst_0';

/** The menu that is on now, for eating here and for taking away. */
export async function publicMenu(
  tx: Tx,
  session: TenantSession,
  restaurant: string,
  now: Date,
): Promise<PublicMenu> {
  const menu = await loadMenu(tx, session, { here: true });
  const settings = await readSettings(tx, session, menuManifest);
  const look = await shownLook(tx, session);
  const byItem = (categories: readonly MenuCategory[]) =>
    new Map(categories.flatMap((c) => c.items.map((i) => [i.itemId, i] as const)));
  const photoId = (id: string) => id;
  const here = byItem(menuNow(menu, 'dine_in', now, photoId));
  const away = byItem(menuNow(menu, 'parcel', now, photoId));

  const shown = (item: MenuItem): PublicItem => {
    const dine = here.get(item.itemId);
    const parcel = away.get(item.itemId);
    return {
      id: item.itemId,
      name: item.name,
      description: item.description,
      diet: item.diet,
      unit: item.soldBy,
      photo: look.showPhotos ? item.photoUrl : null,
      soldOut: item.soldOut,
      taxIncluded: taxIncluded(item.taxClass),
      price: dine?.unitPaise ?? null,
      parcel: parcel?.unitPaise ?? null,
      variants: item.variants.map((v) => ({
        id: v.variantId,
        name: v.name,
        soldOut: v.soldOut,
        price: dine?.variants.find((x) => x.variantId === v.variantId)?.unitPaise ?? null,
        parcel: parcel?.variants.find((x) => x.variantId === v.variantId)?.unitPaise ?? null,
      })),
      groups: item.groups.map((g) => ({
        id: g.groupId,
        name: g.name,
        min: g.min,
        max: g.max,
        choices: g.choices.map((c) => ({
          id: c.choiceId,
          name: c.name,
          price: c.unitPaise,
          soldOut: c.soldOut,
        })),
      })),
      parts: item.parts.map((p) => `${p.count} x ${p.name}`),
    };
  };

  const categories = menu.categories.flatMap(({ id, name }) => {
    const items = menu.items.flatMap((i) => {
      const found = i.categoryId === id ? (here.get(i.id) ?? away.get(i.id)) : undefined;
      return found === undefined ? [] : [shown(found)];
    });
    return items.length === 0 ? [] : [{ id, name, items }];
  });
  const orders = {
    takeaway: settings.whatsappTakeaway,
    takeawayInApp: settings.takeawayInApp,
    table: settings.whatsappTables,
  };
  const whatsapp = whatsappDigits(settings.whatsappNumber);
  return { restaurant, look, whatsapp, orders, categories };
}

/**
 * For anyone with a printed code. The base keeps each answer on the phone for a minute, so nothing
 * here may depend on who asks.
 */
export function registerMenuPublicRoutes(
  app: PublicRoutes,
  deps: PublicRouteDeps,
  now: () => Date,
): void {
  app.get('/', async (c) => {
    const session = deps.getSession(c);
    const { restaurantName } = deps.getPlace(c);
    const menu = await deps.dataDb.withTenant(session, (tx) =>
      publicMenu(tx, session, restaurantName, now()),
    );
    return c.json({ ...menu, docks: deps.guestDocks(c) });
  });

  /** The look alone, for the pages of other features that show this restaurant. */
  app.get('/look', async (c) => {
    const session = deps.getSession(c);
    const look = await deps.dataDb.withTenant(session, (tx) => shownLook(tx, session));
    return c.json(look);
  });

  /** Only a photo that is on the menu or part of its look: one that was uploaded and never used stays private. */
  app.get('/photos/:id', async (c) => {
    const id = z.uuid().safeParse(c.req.param('id'));
    if (!id.success) throw new AppError('NOT_FOUND');
    const { tenantId } = deps.getSession(c);
    const [photo] = await deps.dataDb.withTenant({ tenantId }, async (tx) => {
      const onItem = tx
        .select({ id: t.items.id })
        .from(t.items)
        .where(
          and(
            eq(t.items.tenantId, tenantId),
            eq(t.items.photoId, id.data),
            isNull(t.items.archivedAt),
          ),
        );
      const look = await readLook(tx, { tenantId });
      const inLook = look.logoId === id.data || look.coverId === id.data;
      return tx
        .select({ jpeg: t.photos.jpeg })
        .from(t.photos)
        .where(
          and(
            eq(t.photos.tenantId, tenantId),
            eq(t.photos.id, id.data),
            inLook ? undefined : look.showPhotos ? exists(onItem) : sql`false`,
          ),
        )
        .limit(1);
    });
    if (photo === undefined) throw new AppError('NOT_FOUND');
    return c.body(new Uint8Array(photo.jpeg), 200, {
      'Content-Type': 'image/jpeg',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    });
  });
}

const replaceBody = z.strictObject({ codeId: z.uuid() });

/**
 * The code to print for the menu alone. Its place is the restaurant itself, or an outlet
 * after the first, which needs no table or counter, so this works with every other feature off.
 */
export function registerMenuCodeRoutes(app: Hono<StationEnv>, deps: DockRouteDeps): void {
  const mayManage = requirePermission('tables.manage');
  /** The place of the first outlet's code is the restaurant, as before there were more. */
  const placeHere = async (tx: Tx): Promise<string> => {
    const { rows } = await tx.execute<{ id: string }>(sql`SELECT app.outlet_key() AS id`);
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('The database did not say where this is');
    return id;
  };

  /** Makes the code the first time, and answers the same one from then on. */
  app.post('/public-code', mayManage, async (c) => {
    const session = deps.getSession(c);
    const [code] = await deps.dataDb.withTenant(session, async (tx) =>
      codesForPlaces(tx, session, [await placeHere(tx)]),
    );
    return c.json({ id: code?.id, code: code?.code });
  });

  /** A new code, when the printed one is in the wrong hands. The old one stops at once. */
  app.post('/public-code/replace', mayManage, async (c) => {
    const session = deps.getSession(c);
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    const { codeId } = await readJson(c, replaceBody);
    const code = await deps.dataDb.withTenant(session, async (tx) =>
      replaceCode(tx, principal, { placeId: await placeHere(tx), codeId }),
    );
    return c.json({ id: code.id, code: code.code });
  });
}
