import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import {
  answerCalls,
  asRead,
  defineDock,
  pageInput,
  toPage,
  type DockRouteDeps,
} from '@flicker/dock-sdk';
import { MAX_FILE_BYTES, MenuFileError, readMenuFile } from '@flicker/menu-import';
import { channel, menuCalls, recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { sendEvents } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { getPrincipal, requirePermission, type Principal } from '@flicker/station/staff';
import { and, count, desc, eq, inArray, isNotNull, isNull, lt, notExists, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import * as t from '../db/schema';
import { menuManifest } from '../manifest';
import { priceItems, readMenu } from './calls';
import { planImport } from './import';
import {
  adding,
  categoryInput,
  editing,
  importInput,
  importPreviewInput,
  itemInput,
  MAX_CATEGORIES,
  MAX_TAXES,
  MAX_TIMED_MENUS,
  nameKey,
  orderInput,
  restoreInput,
  soldOutInput,
  taxInput,
  timedMenuInput,
  versionOnly,
} from './input';
import {
  checkItem,
  combosWith,
  dropPhoto,
  priceList,
  requireNewItem,
  requirePhoto,
  saveItems,
  toDraft,
  type ItemDraft,
} from './items';
import { cleanJpeg, MAX_PHOTO_BYTES, MAX_PHOTOS_BYTES } from './photo';
import { registerMenuCodeRoutes, registerMenuPublicRoutes } from './public';
import { markSoldOut } from './sold-out';
import { changeOnce, current, loadMenu, refuse, Refused, type Item } from './store';

/** Everything about the menu itself. Not prices for an order, sold-out marks or the public code. */
const SETUP_ROUTES = [
  'GET /',
  'GET /archive',
  'GET /photos/:id',
  'POST /photos',
  'POST /categories',
  'PUT /categories/:id',
  'POST /categories/:id/archive',
  'PUT /category-order',
  'POST /taxes',
  'PUT /taxes/:id',
  'POST /taxes/:id/archive',
  'POST /items',
  'PUT /items/:id',
  'POST /items/:id/archive',
  'POST /items/:id/restore',
  'POST /timed-menus',
  'PUT /timed-menus/:id',
  'POST /timed-menus/:id/archive',
  'POST /import',
  'POST /import/preview',
  'POST /import/read',
];

/** Enough for 1,000 rows with add-ons. */
export const MAX_IMPORT_BYTES = 1024 * 1024;
/** A photo that was sent but never saved on an item is removed after a day. */
const UNUSED_PHOTO_HOURS = 24;

type Ctx = Context<StationEnv>;

interface Change {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly principal: Principal;
  readonly changeId: string;
  /** Tells other docks and open screens. Call it after changing the records. */
  readonly tell: (
    type: 'menu.item.changed' | 'menu.category.changed',
    ids: readonly string[],
  ) => Promise<void>;
  readonly log: (action: string, details?: LogDetails) => Promise<void>;
}
interface LogDetails {
  readonly recordId?: string;
  readonly amountPaise?: number;
  readonly details?: Readonly<Record<string, string | number | readonly string[]>>;
}

function idParam(c: Ctx): string {
  const parsed = recordId.safeParse(c.req.param('id'));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data.toLowerCase();
}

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
async function store(change: Change, before: readonly Item[], drafts: readonly ItemDraft[]) {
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

async function archiveItems(change: Change, items: readonly Item[]): Promise<void> {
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

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  const mayManage = requirePermission('menu.manage');

  /** One change to the menu: saved whole, once, with its log entries and messages, or not at all. */
  async function save<T extends object>(
    c: Ctx,
    action: string,
    request: unknown,
    work: (change: Change) => Promise<T>,
  ): Promise<Response> {
    const session = deps.getSession(c);
    const principal = getPrincipal(c);
    const changeId = c.get('recordId');
    if (principal === undefined || changeId === undefined) throw new AppError('UNAUTHORIZED');
    try {
      const { answer, repeat } = await deps.dataDb.withTenant(session, (tx) =>
        changeOnce(tx, session, { changeId, action, request: [c.req.path, request] }, () =>
          work({
            tx,
            session,
            principal,
            changeId,
            async tell(type, ids) {
              await sendEvents(tx, session, menuManifest, { type, recordIds: ids, changeId });
              for (const id of ids) tellScreens(session, menuManifest, id);
            },
            log: (what, details = {}) =>
              recordActivity(tx, principal, { action: what as `menu.${string}`, ...details }),
          }),
        ),
      );
      if (repeat) c.header('X-Idempotent-Replay', 'true');
      return c.json(answer);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }

  // Reading

  /** Everything staff need to show and edit the menu, whatever the time. */
  app.get('/', async (c) => {
    const session = deps.getSession(c);
    return c.json({ menu: await deps.dataDb.withTenant(session, (tx) => loadMenu(tx, session)) });
  });

  /** What can be ordered now, as every other dock gets it. */
  app.get('/now', async (c) => {
    const session = deps.getSession(c);
    const input = menuCalls.readMenu.input.parse({
      channel: channel.parse(c.req.query('channel') ?? 'dine_in'),
    });
    return c.json(
      await deps.dataDb.withTenant(session, (tx) => readMenu(tx, session, input, now())),
    );
  });

  app.post('/price', async (c) => {
    const session = deps.getSession(c);
    const input = await readJson(c, menuCalls.priceItems.input);
    return c.json(
      await deps.dataDb.withTenant(session, (tx) => priceItems(tx, session, input, now())),
    );
  });

  /** Archived items, the newest first, to bring one back. */
  app.get('/archive', mayManage, async (c) => {
    const { tenantId } = deps.getSession(c);
    const { after, limit } = pageInput.parse(c.req.query());
    const page = await deps.dataDb.withTenant({ tenantId }, async (tx) => {
      const archived = and(eq(t.items.tenantId, tenantId), isNotNull(t.items.archivedAt));
      let older;
      if (after !== undefined) {
        const [last] = await tx
          .select({ at: sql<string>`${t.items.archivedAt}::text` })
          .from(t.items)
          .where(and(archived, eq(t.items.id, after)));
        if (last === undefined) throw new AppError('NOT_FOUND');
        older = sql`(${t.items.archivedAt}, ${t.items.id}) < (${last.at}::timestamptz, ${after}::uuid)`;
      }
      const found = await tx
        .select({
          id: t.items.id,
          name: t.items.name,
          version: t.items.version,
          categoryId: t.items.categoryId,
          archivedAt: t.items.archivedAt,
        })
        .from(t.items)
        .where(and(archived, older))
        .orderBy(desc(t.items.archivedAt), desc(t.items.id))
        .limit(limit + 1);
      const [counted] = await tx.select({ total: count() }).from(t.items).where(archived);
      const { rows, next } = toPage(found, limit);
      return { items: rows, total: counted?.total ?? 0, next };
    });
    return c.json(page);
  });

  // Categories

  app.post('/categories', mayManage, async (c) => {
    const input = await readJson(c, adding(categoryInput));
    return save(c, 'add_category', input, async ({ tx, session, tell }) => {
      const { tenantId } = session;
      const { id } = input;
      const { name } = input.record;
      const { categories } = await loadMenu(tx, session);
      if (categories.some((x) => nameKey(x.name) === nameKey(name))) refuse('name_taken');
      if (categories.length >= MAX_CATEGORIES) refuse('menu_full', { most: MAX_CATEGORIES });
      await tx
        .insert(t.categories)
        .values({ tenantId, id, name, position: lastCategory(tenantId, 1) });
      await tell('menu.category.changed', [id]);
      return { id, version: 1 };
    });
  });

  app.put('/categories/:id', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, editing(categoryInput));
    return save(c, 'edit_category', input, async ({ tx, session, tell }) => {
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
    });
  });

  app.post('/categories/:id/archive', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, versionOnly);
    return save(c, 'archive_category', input, async ({ tx, session, tell, log }) => {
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
    });
  });

  /** The order people see categories in: all of them, first to last. */
  app.put('/category-order', mayManage, async (c) => {
    const input = await readJson(c, orderInput);
    return save(c, 'order_categories', input, async ({ tx, session, tell }) => {
      const { categoryIds } = input;
      const { categories } = await loadMenu(tx, session);
      // Someone added or archived one meanwhile: its place would be a guess.
      if (
        categories.length !== categoryIds.length ||
        categories.some((x) => !categoryIds.includes(x.id))
      ) {
        refuse('changed_by_someone');
      }
      const moved = categoryIds.filter((id, i) => categories[i]?.id !== id);
      for (const [place, id] of categoryIds.entries()) {
        await tx
          .update(t.categories)
          .set({ position: place + 1 })
          .where(and(eq(t.categories.tenantId, session.tenantId), eq(t.categories.id, id)));
      }
      await tell('menu.category.changed', moved);
      return { categoryIds };
    });
  });

  // Taxes

  app.post('/taxes', mayManage, async (c) => {
    const input = await readJson(c, adding(taxInput));
    return save(c, 'add_tax', input, async ({ tx, session, log }) => {
      const { id, record } = input;
      const { taxes } = await loadMenu(tx, session);
      if (taxes.some((x) => nameKey(x.name) === nameKey(record.name))) refuse('name_taken');
      if (taxes.length >= MAX_TAXES) refuse('menu_full', { most: MAX_TAXES });
      await tx.insert(t.taxes).values({ tenantId: session.tenantId, id, ...record });
      await log('menu.tax_added', { recordId: id, details: { taxClass: record.taxClass } });
      return { id, version: 1 };
    });
  });

  /** A new rate reaches every item with this tax from now on. Orders and bills keep their copy. */
  app.put('/taxes/:id', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, editing(taxInput));
    return save(c, 'edit_tax', input, async ({ tx, session, tell, log }) => {
      const { record } = input;
      const { taxes, items } = await loadMenu(tx, session);
      const { version, taxClass } = current(taxes, id, input.version);
      if (taxes.some((x) => x.id !== id && nameKey(x.name) === nameKey(record.name))) {
        refuse('name_taken');
      }
      await tx
        .update(t.taxes)
        .set({ ...record, version: version + 1, updatedAt: sql`now()` })
        .where(and(eq(t.taxes.tenantId, session.tenantId), eq(t.taxes.id, id)));
      if (taxClass !== record.taxClass) {
        const affected = items.filter((i) => i.taxId === id).map((i) => i.id);
        await log('menu.tax_changed', {
          recordId: id,
          details: { was: taxClass, now: record.taxClass, items: affected.length },
        });
        await tell('menu.item.changed', affected);
      }
      return { id, version: version + 1 };
    });
  });

  app.post('/taxes/:id/archive', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, versionOnly);
    return save(c, 'archive_tax', input, async ({ tx, session, log }) => {
      const menu = await loadMenu(tx, session);
      const { version } = current(menu.taxes, id, input.version);
      const used = menu.items.filter((i) => i.taxId === id).length;
      if (used > 0) refuse('tax_in_use', { items: used });
      await tx
        .update(t.taxes)
        .set({ archivedAt: sql`now()`, version: version + 1, updatedAt: sql`now()` })
        .where(and(eq(t.taxes.tenantId, session.tenantId), eq(t.taxes.id, id)));
      await log('menu.tax_archived', { recordId: id });
      return { id, version: version + 1 };
    });
  });

  // Items and combos

  app.post('/items', mayManage, async (c) => {
    const input = await readJson(c, adding(itemInput));
    return save(c, 'add_item', input, async (change) => {
      const { tx, session } = change;
      const draft = { ...input.record, id: input.id };
      await requireNewItem(tx, session, draft.id);
      await requirePhoto(tx, session, draft.photoId);
      checkItem(await loadMenu(tx, session), draft);
      await store(change, [], [draft]);
      return { id: draft.id, version: 1 };
    });
  });

  app.put('/items/:id', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, editing(itemInput));
    return save(c, 'edit_item', input, async (change) => {
      const { tx, session } = change;
      const menu = await loadMenu(tx, session);
      const { version } = current(menu.items, id, input.version);
      const draft = { ...input.record, id };
      await requirePhoto(tx, session, draft.photoId);
      checkItem(menu, draft);
      await store(change, menu.items, [draft]);
      return { id, version: version + 1 };
    });
  });

  app.post('/items/:id/archive', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, versionOnly);
    return save(c, 'archive_item', input, async (change) => {
      const menu = await loadMenu(change.tx, change.session);
      const item = current(menu.items, id, input.version);
      const comboIds = combosWith(menu, id);
      if (comboIds.length > 0) refuse('used_in_combo', { itemId: id, comboIds });
      await archiveItems(change, [item]);
      return { id, version: item.version + 1 };
    });
  });

  /** Back on the menu as it was. Another category or tax can be given if its own is gone. */
  app.post('/items/:id/restore', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, restoreInput);
    return save(c, 'restore_item', input, async (change) => {
      const { tx, session } = change;
      const menu = await loadMenu(tx, session, { archivedId: id });
      const item = current(menu.items, id, input.version);
      if (!item.archived) throw new AppError('NOT_FOUND');
      const draft = {
        ...toDraft(item),
        categoryId: input.categoryId ?? item.categoryId,
        taxId: input.taxId ?? item.taxId,
      };
      checkItem(menu, draft);
      await store(change, menu.items, [draft]);
      return { id, version: item.version + 1 };
    });
  });

  // Photos

  app.post('/photos', mayManage, async (c) => {
    if (c.req.header('content-type')?.trim().toLowerCase() !== 'image/jpeg') {
      throw new AppError('UNSUPPORTED_MEDIA_TYPE');
    }
    const sent = c.get('rawBody') ?? new Uint8Array(0);
    if (sent.byteLength > MAX_PHOTO_BYTES) throw new AppError('PAYLOAD_TOO_LARGE');
    const jpeg = cleanJpeg(sent);
    if (jpeg === undefined) throw new AppError('VALIDATION_FAILED');
    return save(c, 'add_photo', jpeg.toString('base64'), async ({ tx, session, changeId }) => {
      const { tenantId } = session;
      await tx.delete(t.photos).where(
        and(
          eq(t.photos.tenantId, tenantId),
          lt(t.photos.createdAt, sql`now() - make_interval(hours => ${UNUSED_PHOTO_HOURS})`),
          notExists(
            tx
              .select({ id: t.items.id })
              .from(t.items)
              .where(and(eq(t.items.tenantId, tenantId), eq(t.items.photoId, t.photos.id))),
          ),
        ),
      );
      const [used] = await tx
        .select({ bytes: sql<number>`coalesce(sum(octet_length(${t.photos.jpeg})), 0)::int` })
        .from(t.photos)
        .where(eq(t.photos.tenantId, tenantId));
      if ((used?.bytes ?? 0) + jpeg.byteLength > MAX_PHOTOS_BYTES) refuse('no_room_for_photos');
      await tx.insert(t.photos).values({ tenantId, id: changeId, jpeg });
      return { id: changeId };
    });
  });

  app.get('/photos/:id', async (c) => {
    const id = idParam(c);
    const session = deps.getSession(c);
    const [photo] = await deps.dataDb.withTenant(session, (tx) =>
      tx
        .select({ jpeg: t.photos.jpeg })
        .from(t.photos)
        .where(and(eq(t.photos.tenantId, session.tenantId), eq(t.photos.id, id))),
    );
    if (photo === undefined) throw new AppError('NOT_FOUND');
    return c.body(new Uint8Array(photo.jpeg), 200, {
      'Content-Type': 'image/jpeg',
      // A photo never changes: a new one gets a new id.
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    });
  });

  // Timed menus

  app.post('/timed-menus', mayManage, async (c) => {
    const input = await readJson(c, adding(timedMenuInput));
    return save(c, 'add_timed_menu', input, async ({ tx, session, tell }) => {
      const { id } = input;
      const { itemIds, ...record } = input.record;
      const { timedMenus, items } = await loadMenu(tx, session);
      if (timedMenus.some((m) => nameKey(m.name) === nameKey(record.name))) refuse('name_taken');
      if (timedMenus.length >= MAX_TIMED_MENUS) refuse('menu_full', { most: MAX_TIMED_MENUS });
      requireItems(items, itemIds);
      await tx.insert(t.timedMenus).values({ tenantId: session.tenantId, id, ...record });
      await setTimedItems(tx, session, id, itemIds);
      await tell('menu.item.changed', itemIds);
      return { id, version: 1 };
    });
  });

  app.put('/timed-menus/:id', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, editing(timedMenuInput));
    return save(c, 'edit_timed_menu', input, async ({ tx, session, tell }) => {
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
    });
  });

  /** Its items are then on at all hours, unless another timed menu has them. */
  app.post('/timed-menus/:id/archive', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, versionOnly);
    return save(c, 'archive_timed_menu', input, async ({ tx, session, tell, log }) => {
      const was = current((await loadMenu(tx, session)).timedMenus, id, input.version);
      await tx
        .update(t.timedMenus)
        .set({ archivedAt: sql`now()`, version: was.version + 1, updatedAt: sql`now()` })
        .where(and(eq(t.timedMenus.tenantId, session.tenantId), eq(t.timedMenus.id, id)));
      await log('menu.timed_menu_archived', { recordId: id });
      await tell('menu.item.changed', was.itemIds);
      return { id, version: was.version + 1 };
    });
  });

  // Sold out

  app.post('/sold-out', requirePermission('stock.mark'), async (c) => {
    const input = await readJson(c, soldOutInput);
    return save(c, 'mark_sold_out', input, async ({ tx, session, principal, changeId }) => {
      const staffId = principal.kind === 'staff' ? principal.staffId : null;
      const mark = { ...input, id: changeId, markedAt: new Date(input.markedAt), staffId };
      const answer = await markSoldOut(tx, session, mark, now());
      if (answer === 'not_found') throw new AppError('NOT_FOUND');
      if (answer === 'id_used') return refuse('id_used');
      return answer;
    });
  });

  // A menu from a file

  /** Turns the person's own file into rows of text. It saves nothing and keeps nothing. */
  app.post(
    '/import/read',
    asRead(mayManage, async (c) => {
      const sent = c.get('rawBody') ?? new Uint8Array(await c.req.arrayBuffer());
      if (sent.byteLength > MAX_FILE_BYTES) throw new AppError('PAYLOAD_TOO_LARGE');
      try {
        return c.json({ rows: readMenuFile(Buffer.from(sent)) });
      } catch (err) {
        if (!(err instanceof MenuFileError)) throw err;
        return c.json({ refusal: { reason: 'bad_file', message: err.message } }, 409);
      }
    }),
  );

  /** Shows what a file would change. It saves nothing. */
  app.post(
    '/import/preview',
    asRead(mayManage, async (c) => {
      const session = deps.getSession(c);
      const input = await readJson(c, importPreviewInput, MAX_IMPORT_BYTES);
      const menu = await deps.dataDb.withTenant(session, (tx) => loadMenu(tx, session));
      const plan = planImport(menu, input, input.leftOut);
      return c.json({
        revision: menu.revision,
        problems: plan.problems,
        newCategories: plan.newCategories,
        newTaxes: plan.newTaxes,
        added: plan.added,
        changed: plan.changed,
        replaced: plan.replaced,
        addons: plan.addons,
        unchanged: plan.unchanged,
        notInFile: plan.notInFile,
      });
    }),
  );

  /** Saves every row or none, and only if the menu is still the one the preview was made from. */
  app.post('/import', mayManage, async (c) => {
    const input = await readJson(c, importInput, MAX_IMPORT_BYTES);
    return save(c, 'import', input, async (change) => {
      const { tx, session, tell, log } = change;
      const { tenantId } = session;
      const menu = await loadMenu(tx, session);
      if (menu.revision !== input.revision) refuse('changed_by_someone');
      const plan = planImport(menu, input);
      if (plan.problems.length > 0) refuse('rows_refused', { problems: plan.problems });
      if (menu.categories.length + plan.newCategories.length > MAX_CATEGORIES) {
        refuse('menu_full', { most: MAX_CATEGORIES });
      }
      if (menu.taxes.length + plan.newTaxes.length > MAX_TAXES) {
        refuse('menu_full', { most: MAX_TAXES });
      }

      const drafts = new Map(plan.drafts.map((d) => [d.id, d]));
      const gone: Item[] = [];
      const owners = new Map(
        menu.items.flatMap((i) => [i, ...i.variants].map(({ id }) => [id, i] as const)),
      );
      const archive = new Set(input.archive);
      const missing = new Set(plan.notInFile.map((x) => x.variantId ?? x.itemId));
      for (const id of archive) {
        const item = owners.get(id);
        if (item === undefined || item.parts.length > 0) refuse('not_on_menu', { id });
        if (item.id !== id) {
          // Saving the item without this size would bring the item back.
          if (archive.has(item.id)) refuse('item_archived_too', { id });
          if (!missing.has(id) && !missing.has(item.id)) refuse('in_file', { id });
          const draft = drafts.get(item.id) ?? toDraft(item);
          drafts.set(item.id, { ...draft, variants: draft.variants.filter((v) => v.id !== id) });
          continue;
        }
        if (!missing.has(id)) refuse('in_file', { id });
        const comboIds = combosWith(menu, id);
        if (comboIds.length > 0) refuse('used_in_combo', { itemId: id, comboIds });
        gone.push(item);
      }
      for (const { id, prices, variants } of drafts.values()) {
        if (prices === null && variants.length === 0) refuse('no_size_left', { itemId: id });
      }

      if (plan.newCategories.length > 0) {
        await tx.insert(t.categories).values(
          plan.newCategories.map((x, i) => ({
            tenantId,
            ...x,
            position: lastCategory(tenantId, i + 1),
          })),
        );
      }
      for (const { id, taxClass } of plan.newTaxes) {
        const percent = /\d+/.exec(taxClass)?.[0] ?? '';
        const taken = menu.taxes.some((x) => nameKey(x.name) === `gst ${percent}%`);
        const name = taken ? `GST ${percent}% (file)` : `GST ${percent}%`;
        await tx.insert(t.taxes).values({ tenantId, id, taxClass, name });
        await log('menu.tax_added', { recordId: id, details: { taxClass } });
      }
      await archiveItems(change, gone);
      await store(change, menu.items, [...drafts.values()]);
      await tell(
        'menu.category.changed',
        plan.newCategories.map((x) => x.id),
      );
      const answer = {
        categories: new Set(input.rows.map((r) => nameKey(r.category))).size,
        items: new Set(input.rows.map((r) => `${nameKey(r.category)}\n${nameKey(r.item)}`)).size,
        added: plan.added.length,
        changed: plan.changed.length,
        archived: input.archive.length,
      };
      await log('menu.imported', { details: answer });
      return answer;
    });
  });
}

/** Behind every category there is, by this many places. */
const lastCategory = (tenantId: string, places: number) =>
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

export function createMenuDock(options: { readonly now?: () => Date } = {}) {
  const now = options.now ?? (() => new Date());
  return defineDock({
    manifest: menuManifest,
    registerRoutes(app, deps) {
      registerRoutes(app, deps, now);
      registerMenuCodeRoutes(app, deps);
    },
    registerPublicRoutes: (app, deps) => registerMenuPublicRoutes(app, deps, now),
    setup: {
      routes: SETUP_ROUTES,
      async steps({ tx, session }) {
        const inUse = and(eq(t.items.tenantId, session.tenantId), isNull(t.items.archivedAt));
        const items = await tx.$count(t.items, inUse);
        return [
          {
            screen: 'items',
            title: 'Add your menu',
            detail:
              items === 0
                ? 'Upload a file, or type it in'
                : `${items} ${items === 1 ? 'item' : 'items'}`,
            done: items > 0,
          },
        ];
      },
    },
    offers: answerCalls(menuCalls)({
      readMenu: {
        staff: 'any_role',
        answer: ({ tx, session }, input) => readMenu(tx, session, input, now()),
      },
      priceItems: {
        staff: 'any_role',
        answer: ({ tx, session }, input) => priceItems(tx, session, input, now()),
      },
      markSoldOut: {
        staff: 'stock.mark',
        answer: async ({ tx, session, caller }, input) => {
          const staffId =
            caller.kind === 'staff' && caller.principal.kind === 'staff'
              ? caller.principal.staffId
              : null;
          const mark = {
            id: input.changeId,
            targetId: input.targetId,
            soldOut: input.soldOut,
            markedAt: new Date(input.markedAt),
            staffId,
          };
          const value = await markSoldOut(tx, session, mark, now());
          return typeof value === 'string'
            ? { ok: false, refusal: { reason: value } }
            : { ok: true, value };
        },
      },
    }),
    // Nothing on a menu is left half done when it is turned off.
    openItems: async () => [],
    largerBodies: [
      { path: '/import', maxBytes: MAX_IMPORT_BYTES },
      { path: '/import/preview', maxBytes: MAX_IMPORT_BYTES },
      { path: '/import/read', maxBytes: MAX_FILE_BYTES },
    ],
  });
}
export const menuDock = createMenuDock();
