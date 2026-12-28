import { randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createLogger, createStationApp } from '@flicker/station';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mountDocks } from './host';
import { defineDock, type DockOpenItem } from './manifest';
import { requestDisableDock } from './switches';

const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const TENANT_A = randomUUID();
const TENANT_B = randomUUID();

let controlDb: Database;
let dataDb: Database;

async function setDockControl(dockId: string, emergencyStopped: boolean) {
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(
      `INSERT INTO dock_controls (dock_id, emergency_stopped, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (dock_id)
       DO UPDATE SET emergency_stopped = EXCLUDED.emergency_stopped, updated_at = now()`,
      [dockId, emergencyStopped],
    ),
  );
}

async function setTenantDock(
  tenantId: string,
  dockId: string,
  flags: { approved: boolean; enabled: boolean },
) {
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled, updated_at)
       VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (tenant_id, dock_id)
       DO UPDATE SET approved = EXCLUDED.approved, enabled = EXCLUDED.enabled, updated_at = now()`,
      [tenantId, dockId, flags.approved, flags.enabled],
    ),
  );
}

function makeDock(
  id: string,
  number: number,
  options: {
    requiresDocks?: string[];
    openItems?: () => Promise<readonly DockOpenItem[]>;
  } = {},
) {
  return defineDock({
    manifest: {
      id,
      number,
      name: `Dock ${id}`,
      screens: [],
      tables: [],
      capabilities: { provides: [], requires: [] },
      requiresDocks: options.requiresDocks ?? [],
      events: { sends: [], consumes: [] },
      settings: {},
      setupQuestions: [],
      offline: { mode: 'none', qrSupported: false },
      behaviour: { alone: 'Runs alone.', whenOff: 'Reads remain open.' },
    },
    registerRoutes(app) {
      app.get('/items', (c) => c.json({ items: ['old'] }));
      app.post('/items', (c) => c.json({ ok: true }, 201));
      app.put('/items', (c) => c.json({ ok: true }));
      app.delete('/items', (c) => c.json({ ok: true }));
      app.on('OPTIONS', '/items', (c) => c.body(null, 204));
    },
    openItems: options.openItems ?? (async () => []),
  });
}

beforeAll(async () => {
  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'));
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(
      `INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe A', 'active'), ($2, 'Cafe B', 'active')`,
      [TENANT_A, TENANT_B],
    ),
  );
});

afterAll(async () => {
  await Promise.allSettled([controlDb.close(), dataDb.close()]);
});

describe('dock host HTTP switch enforcement', () => {
  test('returns 401 when resolveSession returns undefined', async () => {
    const dock = makeDock('alpha', 1);
    const app = createStationApp({
      allowedOrigins: [ORIGIN],
      logger: createLogger({ write: () => undefined }),
    });
    mountDocks(app, [dock], {
      controlDb,
      dataDb,
      resolveSession: async () => undefined,
    });

    const headers = { origin: ORIGIN, 'x-record-id': randomUUID() };
    expect((await app.request('/api/docks/switches')).status).toBe(401);
    expect((await app.request('/api/docks/alpha/items')).status).toBe(401);
    expect((await app.request('/api/docks/alpha/enable', { method: 'POST', headers })).status).toBe(
      401,
    );
    expect(
      (await app.request('/api/docks/alpha/disable', { method: 'POST', headers })).status,
    ).toBe(401);
  });

  test('missing_dependency allows GET 200 and blocks writes and enable with 403', async () => {
    const baseDock = makeDock('base-dep', 10);
    const childDock = makeDock('child-dep', 11, { requiresDocks: ['base-dep'] });
    await setDockControl('base-dep', false);
    await setDockControl('child-dep', false);
    await setTenantDock(TENANT_A, 'base-dep', { approved: true, enabled: false });
    await setTenantDock(TENANT_A, 'child-dep', { approved: true, enabled: true });

    const app = createStationApp({
      allowedOrigins: [ORIGIN],
      logger: createLogger({ write: () => undefined }),
    });
    mountDocks(app, [baseDock, childDock], {
      controlDb,
      dataDb,
      resolveSession: async () => ({ tenantId: TENANT_A }),
    });

    const read = await app.request('/api/docks/child-dep/items');
    expect(read.status).toBe(200);
    expect(read.headers.get('x-dock-state')).toBe('missing_dependency');

    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS'] as const) {
      const res = await app.request('/api/docks/child-dep/items', {
        method,
        headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
      });
      expect(res.status).toBe(403);
      expect(res.headers.get('x-dock-state')).toBe('missing_dependency');
    }

    await setTenantDock(TENANT_A, 'child-dep', { approved: true, enabled: false });
    const enableRes = await app.request('/api/docks/child-dep/enable', {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
    });
    expect(enableRes.status).toBe(403);
    expect(enableRes.headers.get('x-dock-state')).toBe('missing_dependency');
  });

  test('blocks OPTIONS, PUT, and DELETE when off or emergency stopped', async () => {
    const dock = makeDock('methods', 20);
    await setTenantDock(TENANT_A, 'methods', { approved: true, enabled: false });
    await setDockControl('methods', false);

    const app = createStationApp({
      allowedOrigins: [ORIGIN],
      logger: createLogger({ write: () => undefined }),
    });
    mountDocks(app, [dock], {
      controlDb,
      dataDb,
      resolveSession: async () => ({ tenantId: TENANT_A }),
    });

    for (const expectedState of ['off', 'stopped'] as const) {
      if (expectedState === 'stopped') {
        await setTenantDock(TENANT_A, 'methods', { approved: true, enabled: true });
        await setDockControl('methods', true);
      }
      for (const method of ['OPTIONS', 'PUT', 'DELETE'] as const) {
        const res = await app.request('/api/docks/methods/items', {
          method,
          headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
        });
        expect(res.status).toBe(403);
        expect(res.headers.get('x-dock-state')).toBe(expectedState);
      }
    }
  });

  test('disable refuses unapproved or missing tenant row without calling openItems', async () => {
    let openItemsCalls = 0;
    const dock = makeDock('guarded', 30, {
      openItems: async () => {
        openItemsCalls += 1;
        return [];
      },
    });
    await setDockControl('guarded', false);
    await setTenantDock(TENANT_A, 'guarded', { approved: false, enabled: true });

    const makeApp = (tenantId: string) => {
      const app = createStationApp({
        allowedOrigins: [ORIGIN],
        logger: createLogger({ write: () => undefined }),
      });
      mountDocks(app, [dock], {
        controlDb,
        dataDb,
        resolveSession: async () => ({ tenantId }),
      });
      return app;
    };

    const unapprovedRes = await makeApp(TENANT_A).request('/api/docks/guarded/disable', {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
    });
    expect(unapprovedRes.status).toBe(403);
    expect(unapprovedRes.headers.get('x-dock-state')).toBe('unapproved');

    // Tenant B has no tenant_docks row at all.
    const missingRowRes = await makeApp(TENANT_B).request('/api/docks/guarded/disable', {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
    });
    expect(missingRowRes.status).toBe(403);
    expect(missingRowRes.headers.get('x-dock-state')).toBe('unapproved');
    expect(openItemsCalls).toBe(0);
  });

  test('requestDisableDock reports newlyOpenedItems when work arrives during disable window', async () => {
    let calls = 0;
    const dock = makeDock('race', 40, {
      openItems: async () => {
        calls += 1;
        if (calls === 1) return [];
        return [{ kind: 'order', id: 'late-1', label: 'Late order' }];
      },
    });
    await setDockControl('race', false);
    await setTenantDock(TENANT_A, 'race', { approved: true, enabled: true });

    const result = await requestDisableDock({ controlDb, dataDb }, { tenantId: TENANT_A }, dock);
    expect(result).toEqual({
      disabled: true,
      state: 'off',
      openItems: [],
      newlyOpenedItems: [{ kind: 'order', id: 'late-1', label: 'Late order' }],
    });
  });

  test('requestDisableDock tolerates post-disable openItems error after commit', async () => {
    let calls = 0;
    const dock = makeDock('post-err', 41, {
      openItems: async () => {
        calls += 1;
        if (calls === 1) return [];
        throw new Error('transient data db error');
      },
    });
    await setDockControl('post-err', false);
    await setTenantDock(TENANT_A, 'post-err', { approved: true, enabled: true });

    const result = await requestDisableDock({ controlDb, dataDb }, { tenantId: TENANT_A }, dock);
    expect(result).toEqual({
      disabled: true,
      state: 'off',
      openItems: [],
      newlyOpenedItems: [],
      openItemsUnreadable: true,
    });
  });

  test('a dock that cannot list its open items can still be turned off, knowingly', async () => {
    const dock = makeDock('broken', 42, {
      openItems: async () => {
        throw new Error('broken list');
      },
    });
    const deps = { controlDb, dataDb };
    const session = { tenantId: TENANT_A };
    await setDockControl('broken', false);
    await setTenantDock(TENANT_A, 'broken', { approved: true, enabled: true });

    const lists = { openItems: [], newlyOpenedItems: [], openItemsUnreadable: true };
    expect(await requestDisableDock(deps, session, dock)).toEqual({
      disabled: false,
      state: 'on',
      ...lists,
    });
    expect(await requestDisableDock(deps, session, dock, { confirm: true })).toEqual({
      disabled: true,
      state: 'off',
      ...lists,
    });
  });
});
