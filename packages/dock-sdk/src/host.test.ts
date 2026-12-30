import { randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { AppError, createLogger, createStationApp } from '@flicker/station';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mountDocks } from './host';
import { defineDock, type DockDefinition, type DockOpenItems } from './manifest';
import { asRead, requestDisableDock } from './switches';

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
    openItems?: () => Promise<DockOpenItems>;
    requiresCapabilities?: string[];
    provides?: string[];
  } = {},
) {
  return defineDock({
    manifest: {
      id,
      number,
      name: `Dock ${id}`,
      screens: [],
      tables: [],
      capabilities: {
        provides: options.provides ?? [],
        requires: options.requiresCapabilities ?? [],
      },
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

  test('says when ordering in the app is off here or everywhere, and to no other restaurant', async () => {
    const at = (tenantId: string) => async () => {
      const app = createStationApp({
        allowedOrigins: [ORIGIN],
        logger: createLogger({ write: () => undefined }),
      });
      mountDocks(app, [makeDock('alpha', 1)], {
        controlDb,
        dataDb,
        resolveSession: async () => ({ tenantId }),
      });
      const { orderingStoppedAt } = (await (await app.request('/api/docks/switches')).json()) as {
        orderingStoppedAt: string | null;
      };
      return orderingStoppedAt;
    };
    const [a, b] = [at(TENANT_A), at(TENANT_B)];
    const set = (text: string, values: unknown[]) =>
      withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
    const [first, second] = ['2026-12-30T03:00:00.000Z', '2026-12-30T04:00:00.000Z'];
    expect([await a(), await b()]).toEqual([null, null]);
    await set('UPDATE tenants SET ordering_stopped_at = $1 WHERE id = $2', [second, TENANT_A]);
    expect([await a(), await b()]).toEqual([second, null]);
    await set('UPDATE ordering_control SET stopped_at = $1', [first]);
    expect([await a(), await b()]).toEqual([first, first]);
    await set('UPDATE tenants SET ordering_stopped_at = NULL WHERE id = $1', [TENANT_A]);
    expect(await a()).toBe(first);
    await set('UPDATE ordering_control SET stopped_at = NULL', []);
    expect(await a()).toBe(null);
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

    // Unapproved or stopped dependency refuses enable and changes nothing.
    await setTenantDock(TENANT_A, 'child-dep', { approved: true, enabled: false });
    await setTenantDock(TENANT_A, 'base-dep', { approved: false, enabled: false });
    const unapprovedDepEnable = await app.request('/api/docks/child-dep/enable', {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
    });
    expect(unapprovedDepEnable.status).toBe(403);
    expect(unapprovedDepEnable.headers.get('x-dock-state')).toBe('missing_dependency');

    await setTenantDock(TENANT_A, 'base-dep', { approved: true, enabled: false });
    await setDockControl('base-dep', true);
    const stoppedDepEnable = await app.request('/api/docks/child-dep/enable', {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
    });
    expect(stoppedDepEnable.status).toBe(403);
    expect(stoppedDepEnable.headers.get('x-dock-state')).toBe('missing_dependency');

    // Approved, unstopped dependency is switched on together with the dock (D-013).
    await setDockControl('base-dep', false);
    const enableRes = await app.request('/api/docks/child-dep/enable', {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
    });
    expect(enableRes.status).toBe(200);
    expect(enableRes.headers.get('x-dock-state')).toBe('on');
    expect(await enableRes.json()).toEqual({
      enabled: true,
      state: 'on',
      dockId: 'child-dep',
      enabledDocks: ['base-dep'],
    });
    expect((await app.request('/api/docks/base-dep/items')).headers.get('x-dock-state')).toBe('on');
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
        return { items: [{ kind: 'order', id: 'late-1', label: 'Late order' }], total: 1 };
      },
    });
    await setDockControl('race', false);
    await setTenantDock(TENANT_A, 'race', { approved: true, enabled: true });

    const result = await requestDisableDock(
      { controlDb, dataDb, docks: [dock] },
      { tenantId: TENANT_A },
      dock,
    );
    expect(result).toEqual({
      disabled: true,
      state: 'off',
      affectedDocks: [],
      openItems: [],
      openItemsTotal: 1,
      newlyOpenedItems: [{ kind: 'order', id: 'late-1', label: 'Late order' }],
    });
  });

  test('an old item that moves up into a cut-off list is not reported as new', async () => {
    const item = (id: string) => ({ kind: 'order', id, label: id });
    const lists = [
      { items: [item('d'), item('c'), item('b')], total: 4 },
      { items: [item('e'), item('d'), item('b'), item('a')], total: 4 },
    ];
    const dock = makeDock('cut-off', 43, { openItems: async () => lists.shift() ?? [] });
    await setDockControl('cut-off', false);
    await setTenantDock(TENANT_A, 'cut-off', { approved: true, enabled: true });
    const result = await requestDisableDock(
      { controlDb, dataDb, docks: [dock] },
      { tenantId: TENANT_A },
      dock,
      { confirm: true },
    );
    expect(result.newlyOpenedItems).toEqual([item('e')]);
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

    const result = await requestDisableDock(
      { controlDb, dataDb, docks: [dock] },
      { tenantId: TENANT_A },
      dock,
    );
    expect(result).toEqual({
      disabled: true,
      state: 'off',
      affectedDocks: [],
      openItems: [],
      openItemsTotal: 0,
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
    const deps = { controlDb, dataDb, docks: [dock] };
    const session = { tenantId: TENANT_A };
    await setDockControl('broken', false);
    await setTenantDock(TENANT_A, 'broken', { approved: true, enabled: true });

    const lists = {
      affectedDocks: [],
      openItems: [],
      openItemsTotal: null,
      newlyOpenedItems: [],
      openItemsUnreadable: true,
    };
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

  test('turning a dock off names the docks that need it, and asks first', async () => {
    // needs-cap needs `menu`, which menu-dock provides; needs-both needs needs-cap.
    const menu = makeDock('menu-dock', 50, { provides: ['menu.items'] });
    const direct = makeDock('needs-cap', 51, { requiresCapabilities: ['menu.items'] });
    const indirect = makeDock('needs-both', 52, { requiresDocks: ['needs-cap'] });
    const off = makeDock('already-off', 53, { requiresDocks: ['menu-dock'] });
    const alone = makeDock('stands-alone', 54);
    const docks = [menu, direct, indirect, off, alone];
    for (const { manifest } of docks) {
      await setDockControl(manifest.id, false);
      await setTenantDock(TENANT_A, manifest.id, {
        approved: true,
        enabled: manifest.id !== 'already-off',
      });
    }
    const app = createStationApp({
      allowedOrigins: [ORIGIN],
      logger: createLogger({ write: () => undefined }),
    });
    mountDocks(app, docks, {
      controlDb,
      dataDb,
      resolveSession: async () => ({ tenantId: TENANT_A }),
    });
    const disable = async (id: string, body: object) => {
      const res = await app.request(`/api/docks/${id}/disable`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          'x-record-id': randomUUID(),
        },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() };
    };
    const affectedDocks = [
      { dockId: 'needs-cap', name: 'Dock needs-cap' },
      { dockId: 'needs-both', name: 'Dock needs-both' },
    ];
    const lists = { openItems: [], openItemsTotal: 0, newlyOpenedItems: [] };

    expect(await disable('menu-dock', {})).toEqual({
      status: 409,
      body: { disabled: false, affectedDocks, ...lists },
    });
    expect((await app.request('/api/docks/menu-dock/items')).headers.get('x-dock-state')).toBe(
      'on',
    );
    expect(await disable('menu-dock', { confirm: true })).toEqual({
      status: 200,
      body: { disabled: true, affectedDocks, ...lists },
    });
    expect((await app.request('/api/docks/needs-both/items')).headers.get('x-dock-state')).toBe(
      'missing_dependency',
    );
    // Nothing that works depends on these, so there is nothing to ask.
    for (const id of ['needs-cap', 'stands-alone']) {
      expect(await disable(id, {})).toEqual({
        status: 200,
        body: { disabled: true, affectedDocks: [], ...lists },
      });
    }
  });

  test('a dock that needs this one and is turned on in between is not cut off unannounced', async () => {
    const late = makeDock('late-need', 61, { requiresDocks: ['needed'] });
    const needed = makeDock('needed', 60, {
      openItems: async () => {
        await setTenantDock(TENANT_A, 'late-need', { approved: true, enabled: true });
        return [];
      },
    });
    for (const id of ['needed', 'late-need']) await setDockControl(id, false);
    await setTenantDock(TENANT_A, 'needed', { approved: true, enabled: true });
    await setTenantDock(TENANT_A, 'late-need', { approved: true, enabled: false });

    const result = await requestDisableDock(
      { controlDb, dataDb, docks: [needed, late] },
      { tenantId: TENANT_A },
      needed,
    );
    expect(result).toMatchObject({
      disabled: false,
      state: 'on',
      affectedDocks: [{ dockId: 'late-need', name: 'Dock late-need' }],
    });
  });

  test('only a POST marked as a read works while the dock is off, and never when unapproved', async () => {
    const base = makeDock('reads', 70);
    const dock = defineDock({
      manifest: base.manifest,
      openItems: base.openItems,
      registerRoutes(app) {
        const ok = (c: { json: (body: object) => Response }) => c.json({ ok: true });
        // Middleware for the whole dock must not count as a route.
        app.use('*', async (_c, next) => next());
        app.post(
          '/search',
          asRead(async (_c, next) => next(), ok),
        );
        app.post('/late-mark', async (_c, next) => next(), asRead(ok));
        app.post('/plain', ok);
        app.put('/search', asRead(ok));
        app.post('/things/:id', ok);
        app.post('/things/search', asRead(ok));
        app.all('/any/clear', ok);
        app.post('/any/:name', asRead(ok));
        app.post(
          '/twice',
          asRead(async (_c, next) => next()),
        );
        app.post('/twice', ok);
        app.post(
          '/refused',
          asRead(() => {
            throw new AppError('APPROVAL_REQUIRED');
          }, ok),
        );
      },
    });
    await setDockControl('reads', false);
    const app = createStationApp({
      allowedOrigins: [ORIGIN],
      logger: createLogger({ write: () => undefined }),
    });
    mountDocks(app, [dock], {
      controlDb,
      dataDb,
      resolveSession: async () => ({ tenantId: TENANT_A }),
    });
    const send = async (method: string, path: string) =>
      (
        await app.request(`/api/docks/reads${path}`, {
          method,
          headers: { origin: ORIGIN, 'x-record-id': randomUUID() },
        })
      ).status;
    const all = [
      ['POST', '/search'],
      ['POST', '/late-mark'],
      ['POST', '/plain'],
      ['PUT', '/search'],
      // `/things/:id` is not a read and is the one that would run.
      ['POST', '/things/search'],
      // An `all` route and a second route on the same address may write.
      ['POST', '/any/clear'],
      ['POST', '/twice'],
      ['POST', '/any/read'],
      ['POST', '/missing'],
    ] as const;
    const statuses = () => Promise.all(all.map(([method, path]) => send(method, path)));

    await setTenantDock(TENANT_A, 'reads', { approved: true, enabled: true });
    expect(await statuses()).toEqual([200, 200, 200, 200, 200, 200, 404, 200, 404]);
    await setTenantDock(TENANT_A, 'reads', { approved: true, enabled: false });
    expect(await send('POST', '/refused')).toBe(403);
    expect(await statuses()).toEqual([200, 403, 403, 403, 403, 403, 403, 200, 403]);
    await setTenantDock(TENANT_A, 'reads', { approved: true, enabled: true });
    await setDockControl('reads', true);
    expect(await statuses()).toEqual([200, 403, 403, 403, 403, 403, 403, 200, 403]);
    await setDockControl('reads', false);
    await setTenantDock(TENANT_A, 'reads', { approved: false, enabled: true });
    expect(await statuses()).toEqual([403, 403, 403, 403, 403, 403, 403, 403, 403]);
  });
});

describe('the details that a bill needs', () => {
  test('only of its own restaurant, the newest, and none before it is approved', async () => {
    const [mine, theirs] = [randomUUID(), randomUUID()];
    const control = (text: string, values: unknown[]) =>
      withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
    await control(
      `INSERT INTO tenants (id, name, status) VALUES ($1, 'Mine', 'pending'), ($2, 'Theirs', 'active')`,
      [mine, theirs],
    );
    const give = (tenantId: string, legalName: string) =>
      control(
        `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
         VALUES ($1, $2, $3, '1 Test Road', NULL, '12345678901234')`,
        [tenantId, randomUUID(), legalName],
      );
    const dock = {
      ...makeDock('payer', 77),
      registerRoutes: ((app, deps) => {
        app.get('/business', async (c) => c.json({ business: await deps.readBusiness(c) }));
      }) satisfies DockDefinition['registerRoutes'],
    };
    for (const id of [mine, theirs]) {
      await setTenantDock(id, 'payer', { approved: true, enabled: true });
    }
    const app = createStationApp({
      allowedOrigins: [ORIGIN],
      logger: createLogger({ write: () => undefined }),
    });
    mountDocks(app, [dock], {
      controlDb,
      dataDb,
      resolveSession: async (c) => ({ tenantId: c.req.header('x-tenant') ?? '' }),
    });
    const read = async (tenantId: string) => {
      const res = await app.request('/api/docks/payer/business', {
        headers: { 'x-tenant': tenantId },
      });
      return ((await res.json()) as { business: unknown }).business;
    };
    await give(mine, 'Old Name');
    expect(await read(mine)).toBeNull();
    expect(await read(theirs)).toBeNull();
    await control(`UPDATE tenants SET status = 'active' WHERE id = $1`, [mine]);
    await give(mine, 'New Name');
    expect(await read(mine)).toMatchObject({ name: 'Mine', legalName: 'New Name', gstin: null });
    expect(await read(theirs)).toBeNull();
  });
});
