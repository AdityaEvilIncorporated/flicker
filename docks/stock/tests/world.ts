import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createDockCalls, defineDock, mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { menuCalls, ordersCalls, stockCalls, type OrderLine } from '@flicker/schemas';
import { fakeMenu, fakeOrders, sample } from '@flicker/schemas/testing';
import { mountExport } from '@flicker/station/export';
import { createOfflineService } from '@flicker/station/offline/server';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect } from 'vitest';
import { createStockConsumer, createStockDock, stockSyncKinds } from '../api/index';

/** Noon in India. */
export const NOON = new Date('2026-12-28T06:30:00Z');
export const DAY = '2026-12-28';
type Role = 'owner' | 'manager' | 'waiter';
export const KG = 1_000_000;
export const G = 1_000;

/** Restaurants with Stock on, on the real routes and database, and a pretend Menu and Orders. */
export function stockWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const now = () => clock.now;
  const dock = createStockDock({ now });
  const consumer = createStockConsumer(now);
  const [menu, orders] = [fakeMenu(), fakeOrders()];
  const others = [
    standInDock({ id: 'menu', number: 1, contract: menuCalls, calls: menu.calls }),
    standInDock({ id: 'orders', number: 2, contract: ordersCalls, calls: orders.calls }),
  ];
  const caller = standInDock({ id: 'caller', number: 90, contract: {}, calls: {} });
  const asker = defineDock({ ...caller, manifest: { ...caller.manifest, usesDocks: ['stock'] } });
  const linked = createDockCalls([dock, ...others, asker]);

  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    mountDocks(world.app, [dock, ...others], {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountExport(world.app, world);
    createOfflineService({
      databases: { control: world.databases.control, data: db },
      auth: { readSession: async () => null, endSession: async () => undefined },
      secret: 'unit-test-placeholder-only-value-not-real',
      kinds: stockSyncKinds,
      dockStates: async () => ({ stock: true }),
    }).mount(world.app);
  });
  afterAll(async () => {
    await world.close();
  });

  const superuser = <T extends object>(text: string, values: unknown[] = []) =>
    withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
    );
  const setSwitch = (
    tenantId: string,
    dockId: string,
    flags: { approved: boolean; enabled: boolean },
  ) =>
    withClient(cluster.url('postgres', 'control'), async (c) => {
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
        [tenantId, dockId, flags.approved, flags.enabled],
      );
    });

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const to = path.startsWith('/api/') ? path : `/api/docks/stock${path}`;
      const res = await person.send(method, to, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, body: (await res.json()) as any };
    };
    const ok = async (path: string, body: object, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    const refused = async (path: string, body: object, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal.reason as string;
    };
    const get = async (path: string) => {
      const res = await call('GET', path);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    /** A new item, with what is there of it. */
    const item = async (name: string, amount: number | null = null, more: object = {}) => {
      const id = randomUUID();
      await ok('/items', { name, unit: 'kg', low: null, amount, ...more }, id);
      return id;
    };
    const left = async (id: string): Promise<number> => (await get(`/items/${id}`)).item.amount;
    return { send: person.send, call, ok, refused, get, item, left };
  }

  async function restaurant() {
    const place = await world.restaurant();
    const { tenantId } = place;
    for (const id of ['stock', 'menu', 'orders']) {
      await setSwitch(tenantId, id, { approved: true, enabled: true });
    }
    const till = async (role: Role) => {
      const device = await place.till(role, `Phone ${randomUUID().slice(0, 8)}`);
      return { ...as(device), staffId: place.people[role] };
    };
    const cook = async () => {
      const device = await place.till('waiter', 'Kitchen');
      const person = { staffId: randomUUID(), pin: '9143' };
      const hired = { id: person.staffId, name: 'The cook', role: 'kitchen', pin: person.pin };
      expect((await place.owner.send('POST', '/api/staff', hired)).status).toBe(201);
      expect((await device.send('POST', '/api/staff-session', person)).status).toBe(201);
      return { ...as(device), staffId: person.staffId };
    };
    const offline = async (at: Sender) => {
      const { pass } = (await (await at.send('POST', '/api/offline/start', {})).json()) as {
        pass: string;
      };
      return async (kind: string, body: object, madeAt: Date, id: string = randomUUID()) => {
        const record = { id, kind, pass, madeAt: madeAt.toISOString(), body: JSON.stringify(body) };
        const res = await at.send('POST', '/api/sync', { tenantId, records: [record] });
        const { results } = (await res.json()) as {
          results: { status: string; reason?: string }[];
        };
        const { status, reason } = results[0] ?? {};
        return reason === undefined ? status : `${status}: ${reason}`;
      };
    };
    const session = { tenantId };
    const states = { stock: 'on', menu: 'on', orders: 'on', caller: 'on' } as const;
    /** Orders says that something happened to an order. */
    const hear = (
      orderId: string,
      { type = 'orders.order.accepted', changeId = randomUUID() as string, mayBegin = true } = {},
    ) =>
      db.withTenant(session, async (tx) => {
        const handler = consumer.handlers.get(type);
        if (handler === undefined) throw new Error('Nobody listens');
        await handler({
          ...{ tx, session, mayBegin },
          event: { id: randomUUID(), type, recordId: orderId, changeId, sentAt: clock.now },
          callDock: linked.from('stock', { session, states, caller: { kind: 'event' }, tx }),
        });
      });
    return {
      ...{ ...place, boss: as(place.owner), till, cook, offline, hear },
      ask: linked.from('caller', { session, states, caller: { kind: 'event' }, db })(
        'stock',
        stockCalls,
      ),
    };
  }
  return { cluster, clock, dock, menu, orders, restaurant, superuser, setSwitch, get: () => world };
}

/** A line of an order, as Menu priced it. */
export const line = (changes: Partial<OrderLine> = {}): OrderLine => ({
  lineId: randomUUID(),
  itemId: sample.dosa,
  categoryId: randomUUID(),
  name: 'Masala Dosa',
  variantName: null,
  choices: [],
  parts: [],
  amount: { unit: 'piece', count: 1 },
  unitPaise: 0,
  linePaise: 0,
  taxClass: 'gst_5',
  note: null,
  course: null,
  hold: false,
  ...changes,
});
