import { randomUUID } from 'node:crypto';
import { data, discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { mountDocks } from '@flicker/dock-sdk';
import type { ChosenItem } from '@flicker/schemas';
import { recordActivity } from '@flicker/station/activity';
import { mountExport } from '@flicker/station/export';
import { SyncHold } from '@flicker/station/offline/server';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect } from 'vitest';
import { createMenuDock, menuSyncKinds } from '../api/index';
import type { ItemInput } from '../api/input';
import type { Menu } from '../api/store';

/** A Monday, 12 noon in India. */
export const NOON = new Date('2026-12-28T06:30:00Z');

/** Restaurants with the menu switched on and people signed in, on the real routes and database. */
export function menuWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const dock = createMenuDock({ now: () => clock.now });
  let world: ReturnType<typeof createTestRestaurants>;
  beforeAll(() => {
    world = createTestRestaurants(cluster, {
      largerBodies: (dock.largerBodies ?? []).map((b) => ({
        ...b,
        path: `/api/docks/menu${b.path}`,
      })),
    });
    const diners = createDinerService({
      databases: world.databases,
      secret: 'unit-test-placeholder-only-value-not-real',
    });
    diners.mount(world.app, { openDocks: async () => ['menu'] });
    mountDocks(world.app, [dock], {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
      diners,
    });
    mountExport(world.app, world);
  });
  afterAll(async () => {
    await world.close();
  });

  const superuser = <T extends object>(text: string, values: unknown[] = []) =>
    withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
    );
  const setSwitch = (tenantId: string, flags: { approved: boolean; enabled: boolean }) =>
    withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, 'menu', $2, $3)
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $2, enabled = $3`,
        [tenantId, flags.approved, flags.enabled],
      ),
    );

  type Sender = Awaited<
    ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>
  >['owner'];

  /** What one person does with the menu. */
  function as(person: Sender) {
    async function call(method: string, path: string, body?: unknown, recordId?: string) {
      const res = await person.send(method, `/api/docks/menu${path}`, body, recordId);
      const type = res.headers.get('content-type') ?? '';
      const json = type.includes('json') ? await res.json() : undefined;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, headers: res.headers, body: json as any };
    }
    const ok = async (method: string, path: string, body?: unknown) => {
      const res = await call(method, path, body);
      expect(res.body, `${method} ${path}`).not.toHaveProperty('error');
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    const add = async (path: string, record: object, id: string = randomUUID()) => {
      await ok('POST', path, { id, record });
      return id;
    };
    const menu = async (): Promise<Menu> => (await ok('GET', '')).menu;
    const item = async (id: string) => {
      const found = (await menu()).items.find((i) => i.id === id);
      if (found === undefined) throw new Error('Not on the menu');
      return found;
    };
    const price = async (items: ChosenItem[], more: object = {}) =>
      ok('POST', '/price', { channel: 'dine_in', items, agreed: [], ...more });
    const mark = (targetId: string, soldOut: boolean, markedAt: Date = clock.now, id?: string) =>
      call('POST', '/sold-out', { targetId, soldOut, markedAt: markedAt.toISOString() }, id);
    return { call, ok, add, menu, item, price, mark };
  }

  async function restaurant() {
    const place = await world.restaurant();
    await setSwitch(place.tenantId, { approved: true, enabled: true });
    const owner = as(place.owner);
    const categoryId = await owner.add('/categories', { name: 'Mains' });
    const taxId = await owner.add('/taxes', { name: 'GST 5%', taxClass: 'gst_5' });
    /** A plain item with whatever is different about this one. */
    const input = (changes: Partial<ItemInput> = {}): ItemInput => ({
      categoryId,
      taxId,
      photoId: null,
      name: `Item ${randomUUID().slice(0, 8)}`,
      description: null,
      diet: 'veg',
      soldBy: 'piece',
      channels: ['dine_in', 'parcel', 'delivery'],
      prices: { pricePaise: 10_000, parcelPaise: null, deliveryPaise: null },
      variants: [],
      groups: [],
      parts: [],
      ...changes,
    });
    const addItem = (changes: Partial<ItemInput> = {}) => owner.add('/items', input(changes));
    let offlineTill: Promise<string> | undefined;
    /** Hands over a record that somebody's device saved without internet, as the base does. */
    const sync = async (
      what: string,
      body: object,
      {
        id = randomUUID(),
        accepted = false,
        madeAt = clock.now,
        by = place.people.manager,
      }: { id?: string; accepted?: boolean; madeAt?: Date; by?: string } = {},
    ) => {
      const deviceId = await (offlineTill ??= place
        .till('manager', 'Offline')
        .then((device) => device.id));
      const kind = menuSyncKinds.find((k) => k.kind === `menu.${what}`);
      if (kind === undefined) throw new Error(`No such kind: ${what}`);
      const session = { tenantId: place.tenantId };
      const device = {
        ...{ tenantId: place.tenantId, id: deviceId, outletId: place.tenantId },
        ...{ name: 'Offline', billSeries: 'A', idleLockMinutes: 5, kitchenScreen: false },
      };
      const maker = {
        ...({ kind: 'staff', role: 'manager', name: 'Somebody', staffId: by, device } as const),
        ...{ tenantId: place.tenantId, sessionId: randomUUID() },
      };
      const parsed = kind.body.parse(body);
      const row = data.syncRecords;
      const isRecord = and(eq(row.tenantId, place.tenantId), eq(row.id, id));
      // As the base does it: the record is kept, and only its work is undone when it is held.
      const problem = await world.dataDb.withTenant(session, async (tx) => {
        await tx
          .insert(row)
          .values({
            ...{ tenantId: place.tenantId, id, kind: kind.kind, deviceId, staffId: by, madeAt },
            ...{ receivedAt: clock.now, status: 'held', reason: 'failed', fingerprint: 'test' },
            body: JSON.stringify(body),
          })
          .onConflictDoNothing();
        try {
          await tx.transaction((inner) =>
            kind.save(
              {
                tx: inner,
                session,
                record: { id, madeAt, deviceId },
                staffId: by,
                accepted,
                mayBegin: true,
                docks: { menu: true },
                allowedBy: async () => undefined,
                log: (activity) => recordActivity(inner, maker, activity),
                callDock: () => {
                  throw new Error('Menu asks nobody');
                },
              },
              parsed,
            ),
          );
        } catch (err) {
          if (!(err instanceof SyncHold)) throw err;
          await tx
            .update(row)
            .set({ status: 'held', reason: err.reason, body: JSON.stringify(body) })
            .where(isRecord);
          return err;
        }
        await tx.update(row).set({ status: 'saved', reason: null, body: null }).where(isRecord);
        return undefined;
      });
      if (problem !== undefined) throw problem;
      return 'saved';
    };
    return { ...place, menu: owner, as, categoryId, taxId, input, addItem, sync };
  }

  return { cluster, clock, dock, restaurant, superuser, setSwitch, get: () => world };
}

/** One piece of an item, or what is different about this line. */
export const line = (itemId: string, changes: Partial<ChosenItem> = {}): ChosenItem => ({
  lineId: randomUUID(),
  itemId,
  variantId: null,
  choices: [],
  amount: { unit: 'piece', count: 1 },
  note: null,
  ...changes,
});

export const rupees = (pricePaise: number) => ({
  pricePaise,
  parcelPaise: null,
  deliveryPaise: null,
});
