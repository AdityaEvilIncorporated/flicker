import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createDockCalls, defineDock, mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { staffCalls } from '@flicker/schemas';
import { mountExport } from '@flicker/station/export';
import { createOfflineService } from '@flicker/station/offline/server';
import { mountSettings } from '@flicker/station/settings';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect } from 'vitest';
import { createStaffDock, staffSyncKinds } from '../api/index';

/** Noon in India, on a Monday. */
export const NOON = new Date('2026-12-28T06:30:00Z');
export const DAY = '2026-12-28';
export type Role = 'owner' | 'manager' | 'waiter';

/** Restaurants with Staff on, on the real routes and database. */
export function staffWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const dock = createStaffDock({ now: () => clock.now });
  const caller = standInDock({ id: 'caller', number: 90, contract: {}, calls: {} });
  const asker = defineDock({ ...caller, manifest: { ...caller.manifest, usesDocks: ['staff'] } });
  const linked = createDockCalls([dock, asker]);
  const ON = { caller: 'on', staff: 'on' } as const;

  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    mountDocks(world.app, [dock], {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
      resolveLockedDevice: world.staff.requireLockedDevice,
    });
    mountSettings(world.app, {
      ...{ dataDb: world.dataDb, staff: world.staff, manifests: [dock.manifest] },
      approvedDocks: async () => new Set(['staff']),
      onChange: () => undefined,
    });
    mountExport(world.app, world);
    createOfflineService({
      databases: { control: world.databases.control, data: db },
      auth: { readSession: async () => null, endSession: async () => undefined },
      secret: 'unit-test-placeholder-only-value-not-real',
      kinds: staffSyncKinds,
      dockStates: async () => ({ staff: true }),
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
      const to = path.startsWith('/api/') ? path : `/api/docks/staff${path}`;
      const res = await person.send(method, to, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, headers: res.headers, body: (await res.json()) as any };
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
    await setSwitch(tenantId, 'staff', { approved: true, enabled: true });
    const owner = as(place.owner);
    /** One more person on the staff list. */
    const hire = async (name: string) => {
      const id = randomUUID();
      const body = { id, name, role: 'waiter', pin: '4826' };
      const res = await owner.call('POST', '/api/staff', body, id);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return id;
    };
    const till = async (role: Role = 'waiter') => {
      const device = await place.till(role, `Phone ${randomUUID().slice(0, 8)}`);
      return { ...as(device), deviceId: device.id, staffId: place.people[role] };
    };
    /** A tablet that stands in the restaurant. */
    const counter = async (role: Role = 'waiter') => {
      const at = await till(role);
      await owner.ok(`/points/${at.deviceId}`, { isOn: true });
      return at;
    };
    const codeOn = async (at: Sender): Promise<string> => {
      const res = await at.send('GET', '/api/locked/device/staff/code');
      expect(res.status).toBe(200);
      return ((await res.json()) as { code: string }).code;
    };
    const offline = async (at: Sender) => {
      const { pass } = (await (await at.send('POST', '/api/offline/start', {})).json()) as {
        pass: string;
      };
      return async (body: object, id: string = randomUUID(), madeAt = new Date()) => {
        const record = { id, kind: 'staff.check', pass, madeAt: madeAt.toISOString() };
        const res = await at.send('POST', '/api/sync', {
          tenantId,
          records: [{ ...record, body: JSON.stringify(body) }],
        });
        const { results } = (await res.json()) as {
          results: { status: string; reason?: string }[];
        };
        const { status, reason } = results[0] ?? {};
        return reason === undefined ? status : `${status}: ${reason}`;
      };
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
    return {
      second,
      ...{ ...place, boss: owner, hire, till, counter, codeOn, offline },
      ask: linked.from('caller', {
        ...{ session: { tenantId }, states: ON, caller: { kind: 'event' }, db },
      })('staff', staffCalls),
      turn: (enabled: boolean) => setSwitch(tenantId, 'staff', { approved: true, enabled }),
    };
  }
  return { cluster, clock, dock, restaurant, superuser, setSwitch, get: () => world };
}
