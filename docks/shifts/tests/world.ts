import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createDockCalls, defineDock, mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import {
  barCalls,
  billingCalls,
  ordersCalls,
  paymentsCalls,
  shiftsCalls,
  tablesCalls,
  type OrderLine,
} from '@flicker/schemas';
import {
  fakeBar,
  fakeBilling,
  fakeOrders,
  fakePayments,
  fakeTables,
} from '@flicker/schemas/testing';
import { mountExport } from '@flicker/station/export';
import { createOfflineService } from '@flicker/station/offline/server';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect } from 'vitest';
import { createShiftsDock, shiftsSyncKinds, type ShiftView } from '../api/index';

/** Noon in India. */
export const NOON = new Date('2026-12-28T06:30:00Z');
export type Role = 'owner' | 'manager' | 'waiter' | 'cashier' | 'kitchen';
const OTHERS = ['payments', 'billing', 'tables', 'orders', 'bar'] as const;

/** Restaurants with Shifts on, on the real routes and database, beside pretend other docks. */
export function shiftsWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const dock = createShiftsDock({ now: () => clock.now });
  const fakes = {
    ...{ payments: fakePayments(), billing: fakeBilling() },
    ...{ tables: fakeTables(), orders: fakeOrders(), bar: fakeBar() },
  };
  const docks = [
    dock,
    standInDock({
      id: 'payments',
      number: 4,
      contract: paymentsCalls,
      calls: fakes.payments.calls,
    }),
    standInDock({ id: 'billing', number: 3, contract: billingCalls, calls: fakes.billing.calls }),
    standInDock({ id: 'tables', number: 5, contract: tablesCalls, calls: fakes.tables.calls }),
    standInDock({ id: 'bar', number: 20, contract: barCalls, calls: fakes.bar.calls }),
    standInDock({ id: 'orders', number: 2, contract: ordersCalls, calls: fakes.orders.calls }),
  ];
  const caller = standInDock({ id: 'caller', number: 90, contract: {}, calls: {} });
  const asker = defineDock({ ...caller, manifest: { ...caller.manifest, usesDocks: ['shifts'] } });
  const linked = createDockCalls([...docks, asker]);
  const ON: Readonly<Record<string, 'on'>> = {
    ...{
      caller: 'on',
      shifts: 'on',
      payments: 'on',
      billing: 'on',
      tables: 'on',
      orders: 'on',
      bar: 'on',
    },
  };

  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    mountDocks(world.app, docks, {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountExport(world.app, world);
    createOfflineService({
      databases: { control: world.databases.control, data: db },
      auth: { readSession: async () => null, endSession: async () => undefined },
      secret: 'unit-test-placeholder-only-value-not-real',
      kinds: shiftsSyncKinds,
      dockStates: async () => Object.fromEntries(Object.keys(ON).map((id) => [id, true])),
      callsFor: (dockId, session, tx, { maker }) =>
        linked.from(dockId, {
          ...{ session, db, tx, states: ON },
          caller: { kind: 'staff', principal: maker },
        }),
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
      const res = await person.send(method, `/api/docks/shifts${path}`, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, headers: res.headers, body: (await res.json()) as any };
    };
    const ok = async (path: string, body: object, recordId?: string): Promise<ShiftView> => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.shift;
    };
    const refused = async (path: string, body: object, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal;
    };
    const get = async (path: string) => {
      const res = await call('GET', path);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    return {
      ...{ send: person.send, call, ok, refused, get },
      open: (openingPaise = 500_000, id?: string) => ok('/shifts', { openingPaise }, id),
      close: (
        shiftId: string,
        countedPaise: number,
        salesPaise: number | null = null,
        id?: string,
      ) => ok(`/shifts/${shiftId}/close`, { countedPaise, salesPaise }, id),
      read: async (shiftId: string): Promise<ShiftView> => (await get(`/shifts/${shiftId}`)).shift,
    };
  }

  async function restaurant() {
    const place = await world.restaurant();
    const { tenantId } = place;
    // The pretend docks know one restaurant at a time.
    fakes.payments.moves.length = 0;
    fakes.bar.moves.length = 0;
    for (const id of ['shifts', ...OTHERS]) {
      await setSwitch(tenantId, id, { approved: true, enabled: true });
    }
    const pins = {
      cashier: { id: randomUUID(), pin: '8264' },
      kitchen: { id: randomUUID(), pin: '9357' },
    };
    for (const role of ['cashier', 'kitchen'] as const) {
      const { id, pin } = pins[role];
      const body = { id, name: `The ${role}`, role, pin };
      expect((await place.owner.send('POST', '/api/staff', body)).ok).toBe(true);
    }
    const till = async (role: Role = 'cashier') => {
      const extra = role === 'cashier' || role === 'kitchen';
      const device = await place.till(extra ? 'waiter' : role, `Till ${randomUUID()}`);
      if (extra) {
        const { id: staffId, pin } = pins[role];
        const res = await device.send('POST', '/api/staff-session', { staffId, pin });
        expect(res.status).toBeLessThan(300);
      }
      const staffId = extra ? pins[role].id : place.people[role];
      const deviceId = device.id;
      /** Cash that this person takes here. */
      const takes = (amountPaise: number, at = clock.now, moveId = randomUUID()) =>
        fakes.payments.move({ moveId, staffId, deviceId, amountPaise, at: at.toISOString() })
          .moveId;
      /** Cash for alcohol that this person takes here, or gives back. */
      const bar = (
        amountPaise: number,
        { at = clock.now, kind = 'taken' as 'taken' | 'returned', savedAt = new Date() } = {},
      ) =>
        fakes.bar.moves.push({
          ...{ moveId: randomUUID(), staffId, deviceId, amountPaise, kind },
          ...{ at: at.toISOString(), savedAt: savedAt.toISOString() },
        });
      return { ...as(device), deviceId, staffId, takes, bar };
    };
    const approve = async (at: Sender, recordId: string, amountPaise: number) => {
      const id = randomUUID();
      const res = await at.send('POST', '/api/approvals', {
        ...{ id, recordId, amountPaise, action: 'cash.adjust' },
        ...{ staffId: place.people.manager, pin: world.pins.manager },
      });
      expect(res.status).toBe(201);
      return id;
    };
    /** Without internet: whoever is signed in on this device now makes records with this. */
    const offline = async (at: Sender) => {
      const { pass } = (await (await at.send('POST', '/api/offline/start', {})).json()) as {
        pass: string;
      };
      return async (kind: string, body: object, id: string = randomUUID(), madeAt = new Date()) => {
        const record = { id, kind, pass, madeAt: madeAt.toISOString(), body: JSON.stringify(body) };
        const res = await at.send('POST', '/api/sync', { tenantId, records: [record] });
        const { results } = (await res.json()) as {
          results: { status: string; reason?: string }[];
        };
        expect(res.status, JSON.stringify(results)).toBe(200);
        const { status, reason } = results[0] ?? {};
        return reason === undefined ? status : `${status}: ${reason}`;
      };
    };
    return {
      ...{ ...place, till, approve, offline },
      money: as(place.owner),
      ask: linked.from('caller', {
        ...{ session: { tenantId }, states: ON, caller: { kind: 'event' }, db },
      })('shifts', shiftsCalls),
      turn: (dockId: string, enabled: boolean) =>
        setSwitch(tenantId, dockId, { approved: true, enabled }),
    };
  }
  return { cluster, clock, fakes, restaurant, superuser, setSwitch, get: () => world };
}

export const orderLine = (linePaise: number): OrderLine => ({
  ...{ lineId: randomUUID(), itemId: null, categoryId: null, name: 'Thali', variantName: null },
  ...{ choices: [], parts: [], amount: { unit: 'piece', count: 1 }, unitPaise: linePaise },
  ...{ linePaise, taxClass: 'gst_5', note: null, course: null, hold: false },
});
