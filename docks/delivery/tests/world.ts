import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createDockCalls, mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { billingCalls, ordersCalls, type Channel, type OrderLine } from '@flicker/schemas';
import { fakeBilling, fakeOrders, sample } from '@flicker/schemas/testing';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { createOfflineService } from '@flicker/station/offline/server';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect } from 'vitest';
import { createDeliveryConsumer, createDeliveryDock, deliverySyncKinds } from '../api/index';

/** Noon in India. */
export const NOON = new Date('2026-12-28T06:30:00Z');
export const DAY = '2026-12-28';
type Role = 'owner' | 'manager' | 'waiter';

/** Restaurants with Delivery on, on the real routes and database, and a pretend Orders. */
export function deliveryWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const now = () => clock.now;
  const dock = createDeliveryDock({ now });
  const consumer = createDeliveryConsumer(now);
  const orders = fakeOrders();
  const billing = fakeBilling();
  const others = [
    standInDock({ id: 'orders', number: 2, contract: ordersCalls, calls: orders.calls }),
    standInDock({ id: 'billing', number: 3, contract: billingCalls, calls: billing.calls }),
  ];
  const linked = createDockCalls([dock, ...others]);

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
    mountCustomers(world.app, world);
    mountExport(world.app, world);
    createOfflineService({
      databases: { control: world.databases.control, data: db },
      auth: { readSession: async () => null, endSession: async () => undefined },
      secret: 'unit-test-placeholder-only-value-not-real',
      kinds: deliverySyncKinds,
      dockStates: async () => ({ delivery: true }),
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
      const to = path.startsWith('/api/') ? path : `/api/docks/delivery${path}`;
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
    return { send: person.send, call, ok, refused, get };
  }

  async function restaurant() {
    const place = await world.restaurant();
    const { tenantId } = place;
    for (const id of ['delivery', 'orders', 'billing']) {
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
    const states = { delivery: 'on', orders: 'on', billing: 'on' } as const;
    /** Orders says that something happened to an order. */
    const hear = (
      recordId: string,
      {
        eventId = randomUUID() as string,
        mayBegin = true,
        type = 'orders.order.accepted' as string,
      } = {},
    ) =>
      db.withTenant(session, async (tx) => {
        const handler = consumer.handlers.get(type);
        if (handler === undefined) throw new Error('Nobody listens');
        await handler({
          ...{ tx, session, mayBegin },
          event: { id: eventId, type, recordId, sentAt: clock.now },
          callDock: linked.from('delivery', { session, states, caller: { kind: 'event' }, tx }),
        });
      });
    /** An order that somebody took in Orders. */
    const order = async (
      lines: OrderLine[],
      channel: Channel = 'delivery',
      orderId: string = randomUUID(),
    ) => {
      await orders.calls.takeOrder({
        ...{ changeId: randomUUID(), orderId, channel, place: null, note: null, lines },
      });
      await hear(orderId);
      return orderId;
    };
    /** Another outlet: its owner there, and a manager who belongs to it. */
    const second = async () => {
      const { outletId, owner: there, manager } = await place.openOutlet();
      return {
        outletId,
        boss: as(there),
        manager: { ...as(manager), staffId: manager.staffId, deviceId: manager.id },
      };
    };
    return { ...place, second, boss: as(place.owner), till, cook, offline, hear, order };
  }
  return {
    cluster,
    clock,
    dock,
    orders,
    billing,
    restaurant,
    superuser,
    setSwitch,
    get: () => world,
  };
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
