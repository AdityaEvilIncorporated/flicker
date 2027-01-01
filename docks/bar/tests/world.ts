import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createDockCalls, defineDock, mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { barCalls } from '@flicker/schemas';
import { mountExport } from '@flicker/station/export';
import { createOfflineService } from '@flicker/station/offline/server';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect } from 'vitest';
import { barSyncKinds, createBarDock } from '../api/index';

/** A Monday evening in India, 20:00. */
export const EVENING = new Date('2026-12-28T14:30:00Z');
export const MONTH = '2026-12';
type Role = 'owner' | 'manager' | 'cashier' | 'waiter';
export const ALL_DAY = Array(7).fill({ from: 0, to: 1439 });
export const RULES = {
  ...{ legalAge: 21, hours: Array(7).fill({ from: 660, to: 1410 }), taxInside: false },
  licence: 'FL-3/1042',
};

/** Restaurants with Bar on and nothing else, on the real routes and database. */
export function barWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: EVENING };
  const dock = createBarDock({ now: () => clock.now });
  const caller = standInDock({ id: 'caller', number: 90, contract: {}, calls: {} });
  const asker = defineDock({ ...caller, manifest: { ...caller.manifest, usesDocks: ['bar'] } });
  const linked = createDockCalls([dock, asker]);

  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    mountDocks(world.app, [dock], {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountExport(world.app, world);
    createOfflineService({
      databases: { control: world.databases.control, data: db },
      auth: { readSession: async () => null, endSession: async () => undefined },
      secret: 'unit-test-placeholder-only-value-not-real',
      kinds: barSyncKinds,
      dockStates: async () => ({ bar: true }),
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
  const control = (text: string, values: unknown[]) =>
    withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
  const setSwitch = async (
    tenantId: string,
    dockId: string,
    flags: { approved: boolean; enabled: boolean },
  ) => {
    await control(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
      [tenantId, dockId, flags.approved, flags.enabled],
    );
  };

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const to = path.startsWith('/api/') ? path : `/api/docks/bar${path}`;
      const res = await person.send(method, to, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, body: (await res.json()) as any };
    };
    const ok = async (path: string, body: object = {}, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    const refused = async (path: string, body: object = {}, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal.reason as string;
    };
    const get = async (path: string) => {
      const res = await call('GET', path);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    const tab = async (id: string) =>
      (await get('/now')).tabs.find((one: { id: string }) => one.id === id);
    return { send: person.send, call, ok, refused, get, tab };
  }

  /** An owner who typed the rules, with rum by the peg and lager by the bottle on the list. */
  async function restaurant() {
    const place = await world.restaurant();
    const { tenantId } = place;
    await setSwitch(tenantId, 'bar', { approved: true, enabled: true });
    await control(
      `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
       VALUES ($1, $2, 'Made Up Foods', '1 Test Road, Jaipur 302001', NULL, '12345678901234')`,
      [tenantId, randomUUID()],
    );
    const boss = as(place.owner);
    await boss.ok('/rules', RULES);
    const [rum, peg, large, lager, pint] = Array.from({ length: 5 }, () => randomUUID()) as [
      ...[string, string, string, string, string],
    ];
    const rumInput = {
      ...{ name: 'Old rum', kind: 'spirit', taxBp: 2_000, bottleMl: 750 },
      sizes: [
        { id: peg, name: 'Peg', ml: 30, pricePaise: 18_000 },
        { id: large, name: 'Large', ml: 60, pricePaise: 34_000 },
      ],
    };
    await boss.ok(`/drinks/${rum}`, rumInput);
    await boss.ok(`/drinks/${lager}`, {
      ...{ name: 'Lager', kind: 'beer', taxBp: 1_250, bottleMl: 650 },
      sizes: [{ id: pint, name: 'Bottle', ml: 650, pricePaise: 32_000 }],
    });
    const openSecond = async () => {
      const there = await place.openOutlet();
      return { boss: as(there.owner), manager: as(there.manager) };
    };
    const cashier = { staffId: randomUUID(), pin: '8264' };
    const hired = { id: cashier.staffId, name: 'The cashier', role: 'cashier', pin: cashier.pin };
    expect((await place.owner.send('POST', '/api/staff', hired)).status).toBe(201);
    const till = async (role: Role) => {
      const device = await place.till(
        role === 'cashier' ? 'waiter' : role,
        `Phone ${randomUUID().slice(0, 8)}`,
      );
      if (role !== 'cashier') return { ...as(device), staffId: place.people[role] as string };
      expect((await device.send('POST', '/api/staff-session', cashier)).status).toBe(201);
      return { ...as(device), staffId: cashier.staffId };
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
    const states = { bar: 'on', caller: 'on' } as const;
    return {
      ...{ ...place, boss, till, offline, openSecond },
      ...{ rum, peg, large, lager, pint, rumInput },
      ask: linked.from('caller', { session, states, caller: { kind: 'event' }, db })(
        'bar',
        barCalls,
      ),
    };
  }
  return { cluster, clock, dock, restaurant, superuser, setSwitch, get: () => world };
}

const PRICES: Record<string, number> = { peg: 18_000, large: 34_000, pint: 32_000 };
type Shop = { readonly peg: string; readonly large: string; readonly pint: string };
/** A round of so many of each size. It opens the tab unless told not to. */
export const round = (
  shop: Shop,
  tabId: string,
  what: Partial<Record<keyof Shop, number>>,
  opens: object | null = { label: 'Window seat', tableName: null, ageConfirmed: true },
) => ({
  ...{ tabId, opens },
  lines: Object.entries(what).map(([size, count]) => ({
    ...{ id: randomUUID(), sizeId: shop[size as keyof Shop], count },
    unitPaise: PRICES[size] ?? 0,
  })),
});
