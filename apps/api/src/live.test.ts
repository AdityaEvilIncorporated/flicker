import { randomUUID } from 'node:crypto';
import { connect, type AddressInfo } from 'node:net';
import { testDatabases, withClient } from '@flicker/db/testing';
import { defineDock, type DockManifest } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import { createTestEmailAdapter } from '@flicker/station/auth';
import { defineEventConsumer, sendEvent } from '@flicker/station/events';
import {
  createLiveHub,
  tellPublic,
  tellScreens,
  tellVisit,
  tellVisits,
  type LiveNotice,
} from '@flicker/station/live';
import { connectLive, type LiveConnection } from '@flicker/station/live/client';
import { codesForPlaces, endVisits, replaceCode, retireCode } from '@flicker/station/public';
import { getPrincipal } from '@flicker/station/staff';
import { readSettings } from '@flicker/station/settings';
import { serve } from '@hono/node-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { startApi, type RunningApi, type StartOptions } from './start';

const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const OUTLET = randomUUID();
const PIN = '4829';

const base: Omit<DockManifest, 'id' | 'number' | 'name' | 'events'> = {
  screens: ['notes_list'],
  tables: [],
  capabilities: { provides: [], requires: [] },
  requiresDocks: [],
  settings: {},
  setupQuestions: [],
  offline: { mode: 'none', qrSupported: false },
  behaviour: { alone: 'Works alone.', whenOff: 'Refuses changes.' },
};
const notes = {
  ...base,
  id: 'test-notes',
  number: 901,
  name: 'Test Notes',
  events: { sends: ['test-notes.changed', 'test-notes.visit-ping'], consumes: [] },
  settings: { loud: { label: 'Loud', type: 'boolean', default: false } },
} as const satisfies DockManifest;
const echo = {
  ...base,
  id: 'test-echo',
  number: 902,
  name: 'Test Echo',
  events: { sends: [], consumes: ['test-notes.changed', 'test-notes.visit-ping'] },
  settings: {
    showName: { label: 'Show name', type: 'boolean', default: true },
    greeting: { label: 'Greeting', type: 'string', default: 'Welcome' },
    tables: { label: 'Tables', type: 'number', default: 1 },
    old_one: { label: 'Old one', type: 'boolean', default: true },
  },
} as const satisfies DockManifest;
const hidden = {
  ...base,
  id: 'test-hidden',
  number: 903,
  name: 'Not Approved',
  events: { sends: [], consumes: [] },
  settings: { any: { label: 'Any', type: 'number', default: 1 } },
} as const satisfies DockManifest;

const docks = [
  defineDock({
    manifest: notes,
    registerLockedRoutes: (app) => app.get('/', (c) => c.json({})),
    registerRoutes(app, deps) {
      app.post('/change', async (c) => {
        const session = deps.getSession(c);
        const id = c.get('recordId') ?? '';
        await deps.dataDb.withTenant(session, async (tx) => {
          await sendEvent(tx, session, notes, {
            type: 'test-notes.changed',
            recordId: id,
            changeId: id,
          });
          tellScreens(session, notes, id);
        });
        return c.json({ ok: true }, 201);
      });
      app.post('/places/:placeId/code', async (c) => {
        const session = deps.getSession(c);
        const placeId = c.req.param('placeId');
        const [made] = await deps.dataDb.withTenant(session, (tx) =>
          codesForPlaces(tx, session, [placeId]),
        );
        return c.json(made, 201);
      });
      app.post('/places/:placeId/replace', async (c) => {
        const principal = getPrincipal(c);
        if (principal === undefined) throw new Error('missing principal');
        const body = (await c.req.json()) as { codeId: string };
        const made = await deps.dataDb.withTenant(principal, (tx) =>
          replaceCode(tx, principal, { placeId: c.req.param('placeId'), codeId: body.codeId }),
        );
        return c.json(made);
      });
      app.post('/places/:placeId/retire', async (c) => {
        const principal = getPrincipal(c);
        if (principal === undefined) throw new Error('missing principal');
        await deps.dataDb.withTenant(principal, (tx) =>
          retireCode(tx, principal, c.req.param('placeId')),
        );
        return c.json({ ok: true });
      });
      app.post('/visits/tell', async (c) => {
        const session = deps.getSession(c);
        const body = (await c.req.json()) as { recordId: string; visitIds: string[] };
        tellVisits(session, notes, body.recordId, body.visitIds);
        return c.json({ ok: true });
      });
      app.post('/public/tell', async (c) => {
        const { recordId } = (await c.req.json()) as { recordId: string };
        tellPublic(deps.getSession(c), notes, recordId);
        return c.json({ ok: true });
      });
      app.post('/visits/tell-event', async (c) => {
        const session = deps.getSession(c);
        const body = (await c.req.json()) as { visitId: string; recordId: string };
        await deps.dataDb.withTenant(session, (tx) =>
          sendEvent(tx, session, notes, {
            type: 'test-notes.visit-ping',
            recordId: body.visitId,
            changeId: body.recordId,
          }),
        );
        return c.json({ ok: true }, 201);
      });
      app.post('/visits/end', async (c) => {
        const session = deps.getSession(c);
        const body = (await c.req.json()) as { placeId?: string; visitIds?: string[] };
        const which =
          body.placeId !== undefined
            ? { placeId: body.placeId }
            : { visitIds: body.visitIds ?? [] };
        const ended = await deps.dataDb.withTenant(session, (tx) => endVisits(tx, session, which));
        return c.json({ ended });
      });
      app.get('/loud', async (c) => {
        const session = deps.getSession(c);
        const { loud } = await deps.dataDb.withTenant(session, (tx) =>
          readSettings(tx, session, notes),
        );
        return c.json({ loud });
      });
      app.post('/broken', () => {
        throw new Error('Asha +919000012345');
      });
    },
    registerDinerRoutes(app, deps) {
      app.post('/ping', async (c) => {
        const visit = deps.getVisit(c);
        const recordId = c.get('recordId') ?? randomUUID();
        tellVisit(visit, notes, recordId);
        return c.json({ ok: true, recordId }, 201);
      });
    },
    openItems: async () => [],
  }),
  ...[echo, hidden].map((manifest) =>
    defineDock({ manifest, registerRoutes: () => undefined, openItems: async () => [] }),
  ),
];
const echoes = defineEventConsumer(echo, {
  'test-notes.changed': async ({ session, event }) => {
    tellScreens(session, echo, event.recordId);
  },
  'test-notes.visit-ping': async ({ session, event }) => {
    tellVisit({ tenantId: session.tenantId, visitId: event.recordId }, echo, event.recordId);
  },
});

const emailAdapter = createTestEmailAdapter();
const logs: string[] = [];
let api: RunningApi | undefined;
let port = 0;

async function start(more: Partial<StartOptions> = {}): Promise<void> {
  api = await startApi({
    urls: {
      control: cluster.url('flicker_app', 'control'),
      data: cluster.url('flicker_app', 'data'),
      auth: cluster.url('flicker_auth', 'control'),
      jobs: cluster.url('flicker_jobs', 'control'),
    },
    secret: 'unit-test-placeholder-only-value-not-real',
    baseUrl: ORIGIN,
    allowedOrigins: [ORIGIN],
    emailAdapter,
    logger: createLogger({ write: (line) => logs.push(line) }),
    port: 0,
    docks,
    eventConsumers: [echoes],
    eventTiming: { sweepMs: 60_000 },
    ...more,
  });
  port = api.port;
}

/** One browser with its own cookies. */
class Browser {
  readonly jar = new Map<string, string>();
  cookie = () => [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');

  async send(method: string, path: string, body?: object, id: string = randomUUID()) {
    const res = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie: this.cookie(),
        ...(method !== 'GET' ? { 'x-record-id': id } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      if (value === '' || /max-age=0/i.test(header)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }
  async ok(method: string, path: string, body?: object, id?: string) {
    const res = await this.send(method, path, body, id);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  }
}

async function owner(tenantId: string, email: string): Promise<Browser> {
  const browser = new Browser();
  await browser.ok('POST', 'auth/email-otp/send', { email });
  const otp = await vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined) throw new Error('No code yet');
    return code;
  });
  await browser.ok('POST', 'auth/email-otp/verify', { email, otp });
  await browser.ok('POST', 'auth/select-tenant', { tenantId });
  return browser;
}

/** An open page of this browser, as the apps will use it. */
const connections: LiveConnection[] = [];
function page(browser: Browser, path = 'live') {
  const seen = { reloads: 0, notices: [] as LiveNotice[], signedOut: false, requests: 0 };
  connections.push(
    connectLive({
      url: `http://127.0.0.1:${port}/api/${path}`,
      onReload: () => seen.reloads++,
      onChange: (notices) => seen.notices.push(...notices),
      onSignedOut: () => {
        seen.signedOut = true;
      },
      firstRetryMs: 50,
      fetch: (_, init) => {
        seen.requests++;
        return fetch(`http://127.0.0.1:${port}/api/${path}`, {
          ...init,
          headers: { ...(init?.headers as Record<string, string>), cookie: browser.cookie() },
        });
      },
    }),
  );
  return seen;
}
const soon = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 10 });
const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

let ownerA: Browser;
let ownerB: Browser;
let till: Browser;
const waiter = randomUUID();
const tillId = randomUUID();

beforeAll(async () => {
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    for (const [tenant, email] of [
      [TENANT_A, 'owner-a@example.com'],
      [TENANT_B, 'owner-b@example.com'],
    ]) {
      await c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe', 'active')`, [
        tenant,
      ]);
      await c.query(
        `WITH u AS (INSERT INTO auth_users (id, email, email_verified, name)
                    VALUES (gen_random_uuid(), $2, true, 'Owner') RETURNING id)
         INSERT INTO tenant_members (tenant_id, user_id) SELECT $1, id FROM u`,
        [tenant, email],
      );
      for (const dock of [notes.id, echo.id]) {
        await c.query(
          `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, true, true)`,
          [tenant, dock],
        );
      }
    }
  });
  await withClient(cluster.url('postgres', 'data'), (c) =>
    c.query(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Main')`, [
      TENANT_A,
      OUTLET,
    ]),
  );
  await start();
  ownerA = await owner(TENANT_A, 'owner-a@example.com');
  ownerB = await owner(TENANT_B, 'owner-b@example.com');
  const ownerStaff = randomUUID();
  await ownerA.ok(
    'POST',
    'staff',
    { id: ownerStaff, name: 'O', role: 'owner', pin: PIN },
    ownerStaff,
  );
  await ownerA.ok('POST', 'staff', { id: waiter, name: 'W', role: 'waiter', pin: PIN }, waiter);
  // The till is a second browser of the same owner, until it becomes a shared device.
  till = new Browser();
  for (const [k, v] of (await owner(TENANT_A, 'owner-a@example.com')).jar) till.jar.set(k, v);
  await till.ok('POST', 'devices', { id: tillId, name: 'Till', outletId: OUTLET }, tillId);
  await api?.stop();
}, 60_000);

beforeEach(async () => {
  logs.length = 0;
  await start();
});
afterEach(async () => {
  for (const connection of connections.splice(0)) connection.close();
  await api?.stop();
});
afterAll(async () => api?.stop());

describe('live updates on the running server', () => {
  test('a change, and what another dock made of it, reach that restaurant only', async () => {
    const a = page(ownerA);
    const b = page(ownerB);
    await soon(() => expect([a.reloads, b.reloads]).toEqual([1, 1]));
    const id = randomUUID();
    await ownerA.ok('POST', 'docks/test-notes/change', undefined, id);
    await soon(() =>
      expect(a.notices).toEqual([
        { kind: 'record', dockId: 'test-notes', recordId: id },
        { kind: 'record', dockId: 'test-echo', recordId: id },
      ]),
    );
    await settle();
    expect(b.notices).toEqual([]);
    expect([a.requests, b.requests]).toEqual([1, 1]);
  });

  test('refuses a browser that is not signed in', async () => {
    const res = await new Browser().send('GET', 'live');
    expect(res.status).toBe(401);
    const seen = page(new Browser());
    await soon(() => expect(seen.signedOut).toBe(true));
    expect(seen.requests).toBe(1);
  });

  test('a switch reaches open pages at once', async () => {
    const a = page(ownerA);
    const b = page(ownerB);
    await soon(() => expect([a.reloads, b.reloads]).toEqual([1, 1]));
    await ownerA.ok('POST', 'docks/test-echo/disable', { confirm: true });
    await soon(() => expect(a.notices).toEqual([{ kind: 'switches' }]));
    await ownerA.ok('POST', 'docks/test-echo/enable');
    await soon(() => expect(a.notices).toHaveLength(2));
    expect(b.notices).toEqual([]);
  });

  test('the server stops in spite of open screens, and they catch up after it is back', async () => {
    const a = page(ownerA);
    await soon(() => expect(a.reloads).toBe(1));
    const before = performance.now();
    expect(await api?.stop()).toBe(true);
    expect(performance.now() - before).toBeLessThan(5_000);
    await start();
    await soon(() => expect(a.reloads).toBe(2));
    await ownerA.ok('POST', 'docks/test-notes/change');
    await soon(() => expect(a.notices.length).toBeGreaterThan(0));
  });

  test('a changed role connects again and loads everything', async () => {
    await till.ok('POST', 'staff-session', { staffId: waiter, pin: PIN });
    const seen = page(till);
    await soon(() => expect(seen.reloads).toBe(1));
    await ownerA.ok('PATCH', `staff/${waiter}`, { role: 'kitchen' });
    await soon(() => expect(seen.reloads).toBe(2));
    expect(seen.signedOut).toBe(false);
    await ownerA.ok('PATCH', `staff/${waiter}`, { role: 'waiter' });
  });

  test('a removed person, a locked device and a sign-out end the connection at once', async () => {
    const signIn = () => till.ok('POST', 'staff-session', { staffId: waiter, pin: PIN });
    const other = page(ownerA);
    await signIn();
    const locked = page(till);
    await soon(() => expect([other.reloads, locked.reloads]).toEqual([1, 1]));
    await till.ok('POST', 'staff-session/lock');
    await soon(() => expect(locked.signedOut).toBe(true));

    await signIn();
    const left = page(till);
    await soon(() => expect(left.reloads).toBe(1));
    await ownerA.ok('PATCH', `staff/${waiter}`, { active: false });
    await soon(() => expect(left.signedOut).toBe(true));
    await ownerA.ok('PATCH', `staff/${waiter}`, { active: true });

    const second = await owner(TENANT_A, 'owner-a@example.com');
    const out = page(second);
    await soon(() => expect(out.reloads).toBe(1));
    await second.ok('POST', 'auth/sign-out');
    await soon(() => expect(out.signedOut).toBe(true));
    expect([other.signedOut, other.requests]).toEqual([false, 1]);
  });

  test('a locked kitchen screen hears of its own dock until its right to look ends', async () => {
    const locked = `locked/live/${notes.id}`;
    const signIn = () => till.ok('POST', 'staff-session', { staffId: waiter, pin: PIN });
    await ownerA.ok('PATCH', `devices/${tillId}`, { kitchenScreen: true });
    await signIn();
    const board = page(till, locked);
    await soon(() => expect(board.reloads).toBe(1));
    await till.ok('POST', 'staff-session/lock');
    await settle();
    expect([board.signedOut, board.requests]).toEqual([false, 1]);
    const id = randomUUID();
    await ownerA.ok('POST', 'docks/test-notes/change', undefined, id);
    await soon(() => expect(board.notices).toHaveLength(1));
    await settle();
    // The other dock made something of it too, which is not for this screen.
    expect(board.notices).toEqual([{ kind: 'record', dockId: notes.id, recordId: id }]);
    for (const path of [`locked/live/${echo.id}`, 'locked/live/customers']) {
      expect((await till.send('GET', path)).status).toBe(404);
    }

    await ownerA.ok('PATCH', `staff/${waiter}`, { active: false });
    await soon(() => expect(board.signedOut).toBe(true));
    await ownerA.ok('PATCH', `staff/${waiter}`, { active: true });
    const again = page(till, locked);
    await soon(() => expect(again.reloads).toBe(1));
    await ownerA.ok('PATCH', `devices/${tillId}`, { kitchenScreen: false });
    await soon(() => expect(again.signedOut).toBe(true));
  });

  test('an open screen does not keep a device unlocked', async () => {
    await api?.stop();
    await start({ live: { beatMs: 50 } });
    await till.ok('POST', 'staff-session', { staffId: waiter, pin: PIN });
    const seen = page(till);
    await soon(() => expect(seen.reloads).toBe(1));
    await withClient(cluster.url('postgres', 'data'), (c) =>
      c.query(`UPDATE staff_sessions SET last_seen_at = now() - interval '6 minutes'
               WHERE ended_at IS NULL`),
    );
    await soon(() => expect(seen.signedOut).toBe(true));
  });
});

test('a screen that has stopped reading does not hold up the stop', async () => {
  const errors: unknown[] = [];
  const note = (err: unknown) => errors.push(err);
  process.on('unhandledRejection', note);
  const hub = createLiveHub();
  let stuck: ReadableStream | undefined;
  const server = serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => {
      stuck = hub.open({
        tenantId: TENANT_A,
        signIn: 'x',
        after: undefined,
        cookies: new Set(),
        stillAllowed: async () => true,
      });
      return new Response(stuck);
    },
  });
  await new Promise((resolve) => server.once('listening', resolve));
  const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
  try {
    socket.on('error', () => undefined);
    socket.pause();
    socket.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
    await soon(() => expect(stuck).toBeDefined());
    // Far more than the network inside this machine holds back, a little at a time.
    for (let sent = 0; sent < 60_000; sent++) {
      hub.publish(TENANT_A, { kind: 'settings', dockId: 'd'.repeat(60) });
      if (sent % 100 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    hub.stop();
    const before = performance.now();
    await new Promise((resolve) => server.close(resolve));
    expect(performance.now() - before).toBeLessThan(1_000);
    await settle();
    expect(errors).toEqual([]);
  } finally {
    process.off('unhandledRejection', note);
    socket.destroy();
  }
});

describe('settings on the running server', () => {
  test('a manager sees approved docks only, and a change reaches the dock and the pages', async () => {
    const a = page(ownerA);
    const b = page(ownerB);
    await soon(() => expect([a.reloads, b.reloads]).toEqual([1, 1]));
    const loud = { key: 'loud', label: 'Loud', type: 'boolean', value: false, default: false };
    const shown = { dockId: 'test-notes', name: 'Test Notes', settings: [loud] };
    const list = async (from: Browser) =>
      (await from.ok('GET', 'settings'))['docks'] as { dockId: string }[];
    expect((await list(ownerA)).map((d) => d.dockId)).toEqual(['test-notes', 'test-echo']);
    expect((await list(ownerA))[0]).toEqual(shown);

    expect(await ownerA.ok('PATCH', 'settings/test-notes', { loud: true })).toEqual({
      ...shown,
      settings: [{ ...loud, value: true }],
    });
    await soon(() => expect(a.notices).toEqual([{ kind: 'settings', dockId: 'test-notes' }]));
    expect(b.notices).toEqual([]);
    expect(await ownerA.ok('GET', 'docks/test-notes/loud')).toEqual({ loud: true });
    expect(await ownerB.ok('GET', 'docks/test-notes/loud')).toEqual({ loud: false });
    expect((await list(ownerB))[0]).toEqual(shown);

    expect((await ownerA.send('PATCH', 'settings/test-hidden', { any: 2 })).status).toBe(404);
    expect((await ownerA.send('PATCH', 'settings/nothing', { any: 2 })).status).toBe(404);
    expect((await ownerA.send('PATCH', 'settings/test-notes', { loud: 'x' })).status).toBe(400);
    expect((await ownerA.send('PATCH', 'settings/test-notes', {})).status).toBe(400);
    const tooMany = Object.fromEntries(Array.from({ length: 26 }, (_, i) => [`s${i}`, true]));
    expect((await ownerA.send('PATCH', 'settings/test-notes', tooMany)).status).toBe(400);
  });

  test('a change is in the activity log, without what a person typed', async () => {
    const change = { showName: false, greeting: 'Asha', tables: 9000012345, old_one: null };
    await ownerB.ok('PATCH', 'settings/test-echo', change);
    expect((await ownerB.send('PATCH', 'settings/test-echo', { tables: 'x' })).status).toBe(400);
    const { entries } = (await ownerB.ok('GET', 'activity')) as { entries: object[] };
    expect(entries.filter((e) => 'action' in e && e.action === 'settings.changed')).toEqual([
      expect.objectContaining({
        details: {
          dock: 'test-echo',
          settings: ['show-name:false', 'greeting:changed', 'tables:changed', 'old_one:default'],
        },
      }),
    ]);
  });

  test('a waiter may not see or change them', async () => {
    await till.ok('POST', 'staff-session', { staffId: waiter, pin: PIN });
    expect((await till.send('GET', 'settings')).status).toBe(403);
    expect((await till.send('PATCH', 'settings/test-notes', { loud: true })).status).toBe(403);
  });
});

describe('health on the running server', () => {
  const report = (body: object, from = ownerA) => from.send('POST', 'health/screens', body);

  test('a screen can report a fault, but no text', async () => {
    const fault = { kind: 'crash', dockId: 'test-notes', screen: 'notes_list' };
    expect((await report(fault)).status).toBe(200);
    expect((await report(fault)).status).toBe(200);
    const lines = logs.filter((l) => l.includes('health.screen_fault'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      eventType: 'crash',
      dockId: 'test-notes',
      screen: 'notes_list',
    });
    logs.length = 0;
    for (const odd of [
      { kind: 'Asha' },
      { kind: 'crash', message: 'Asha' },
      { kind: 'crash', dockId: 'asha' },
      { kind: 'crash', dockId: 'test-notes', screen: 'asha' },
      { kind: 'crash', screen: 'asha' },
    ]) {
      expect((await report(odd)).status).toBe(400);
    }
    expect(logs.join('\n').toLowerCase()).not.toContain('asha');
    expect((await report({ kind: 'crash' }, new Browser())).status).toBe(401);
  });

  test('the outside alarm goes off after repeated faults, not after refused requests', async () => {
    const alarm = () => new Browser().send('GET', 'health/faults');
    for (let i = 0; i < 12; i++) await new Browser().send('GET', 'settings');
    expect(await alarm()).toEqual({ status: 200, body: { ok: true } });
    for (let i = 0; i < 10; i++) await ownerA.send('POST', 'docks/test-notes/broken');
    expect(await alarm()).toEqual({ status: 503, body: { ok: false } });
    expect(logs.join('\n')).not.toMatch(/Asha|9000012345/);
  });
});

describe('diner visit live updates on the running server', () => {
  const dinerPage = (browser: Browser, visitId: string, query = '') => {
    const seen = {
      reloads: 0,
      notices: [] as LiveNotice[],
      ended: false,
      requests: 0,
      raw: '',
    };
    const url = `http://127.0.0.1:${port}/api/visits/${visitId}/live${query}`;
    connections.push(
      connectLive({
        url,
        onReload: () => seen.reloads++,
        onChange: (notices) => seen.notices.push(...notices),
        onSignedOut: () => {
          seen.ended = true;
        },
        firstRetryMs: 40,
        fetch: async (_, init) => {
          seen.requests++;
          const res = await fetch(`http://127.0.0.1:${port}/api/visits/${visitId}/live${query}`, {
            ...init,
            headers: { ...(init?.headers as Record<string, string>), cookie: browser.cookie() },
          });
          if (!res.body) return res;
          const [tap, pass] = res.body.tee();
          void (async () => {
            const reader = tap.getReader();
            const decoder = new TextDecoder();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              seen.raw += decoder.decode(value, { stream: true });
            }
          })().catch(() => undefined);
          return new Response(pass, { status: res.status, headers: res.headers });
        },
      }),
    );
    return seen;
  };

  async function openCode(ownerBrowser: Browser, placeId: string) {
    const made = await ownerBrowser.ok('POST', `docks/test-notes/places/${placeId}/code`);
    return { codeId: made['id'] as string, code: made['code'] as string };
  }

  async function startVisit(code: string) {
    const phone = new Browser();
    const res = await phone.ok('POST', 'visits', { code });
    return { phone, visitId: res['visitId'] as string };
  }

  test('a public page hears of its own restaurant, until its code is replaced', async () => {
    await start({ live: { beatMs: 200 } });
    const table = randomUUID();
    const { code, codeId } = await openCode(ownerA, table);
    const other = await openCode(ownerB, randomUUID());
    const { phone, visitId } = await startVisit(code);
    const look = async (with_: string) => {
      const stop = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/public/${with_}/live`, {
        signal: stop.signal,
      });
      const seen = { res, text: '', stop: () => stop.abort() };
      void (async () => {
        const decoder = new TextDecoder();
        for await (const part of res.body ?? [])
          seen.text += decoder.decode(part, { stream: true });
      })().catch(() => undefined);
      return seen;
    };
    expect((await new Browser().send('GET', 'public/nosuchcode/live')).status).toBe(404);
    const [a, b] = [await look(code), await look(other.code)];
    expect(a.res.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(a.res.headers.get('content-type')).toContain('text/event-stream');
    const seated = dinerPage(phone, visitId);
    await soon(() => expect([a.text, b.text].every((t) => t.includes('reload'))).toBe(true));
    await soon(() => expect(seated.reloads).toBe(1));

    const recordId = randomUUID();
    await ownerA.ok('POST', 'docks/test-notes/public/tell', { recordId });
    await soon(() => expect(a.text).toContain(recordId));
    await ownerA.ok('POST', 'docks/test-notes/change');
    expect(b.text).not.toContain(recordId);
    expect(seated.notices).toEqual([]);
    expect(a.text.match(/event: change/g)).toHaveLength(1);

    await ownerA.ok('POST', `docks/test-notes/places/${table}/replace`, { codeId });
    expect((await new Browser().send('GET', `public/${code}/live`)).status).toBe(404);
    await soon(() => expect(a.text).toContain('event: visit_ended'));
    a.stop();
    b.stop();
  });

  test('refuses missing, foreign, forged, or mismatched visit cookies', async () => {
    const table = randomUUID();
    const { code } = await openCode(ownerA, table);
    const { phone: a1, visitId: v1 } = await startVisit(code);
    const { visitId: v2 } = await startVisit(code);

    expect((await new Browser().send('GET', `visits/${v1}/live`)).status).toBe(401);
    expect((await a1.send('GET', `visits/${v2}/live`)).status).toBe(401);
    expect((await a1.send('GET', `visits/${randomUUID()}/live`)).status).toBe(401);
    expect((await a1.send('GET', 'visits/not-a-uuid/live')).status).toBe(401);

    const forged = new Browser();
    forged.jar.set(
      `__Host-flicker.visit.${v1}`,
      `${TENANT_A}.${v1}.${table}.${Date.now() + 99_999}.bad.sig`,
    );
    expect((await forged.send('GET', `visits/${v1}/live`)).status).toBe(401);
  });

  test('isolates phones across same table, different tables, different restaurants, and staff', async () => {
    const tableA1 = randomUUID();
    const tableA2 = randomUUID();
    const tableB1 = randomUUID();
    const codeA1 = await openCode(ownerA, tableA1);
    const codeA2 = await openCode(ownerA, tableA2);
    const codeB1 = await openCode(ownerB, tableB1);

    const a1 = await startVisit(codeA1.code);
    const a2 = await startVisit(codeA1.code);
    const a3 = await startVisit(codeA2.code);
    const b1 = await startVisit(codeB1.code);

    const staffA = page(ownerA);
    const staffB = page(ownerB);
    const pA1 = dinerPage(a1.phone, a1.visitId, `?tenantId=${TENANT_B}&visitId=${b1.visitId}`);
    const pA2 = dinerPage(a2.phone, a2.visitId);
    const pA3 = dinerPage(a3.phone, a3.visitId);
    const pB1 = dinerPage(b1.phone, b1.visitId);

    await soon(() =>
      expect([
        staffA.reloads,
        staffB.reloads,
        pA1.reloads,
        pA2.reloads,
        pA3.reloads,
        pB1.reloads,
      ]).toEqual([1, 1, 1, 1, 1, 1]),
    );

    const soloId = randomUUID();
    const sharedId = randomUUID();
    const table2Id = randomUUID();
    const eventId = randomUUID();
    const staffId = randomUUID();

    // Diner A1 triggers a notice for its own visit only (even passing tempting secret-like fields ignored).
    await a1.phone.ok('POST', `visits/${a1.visitId}/docks/test-notes/ping`, {}, soloId);
    // Staff updates shared table-1 cart for A1 & A2 only (not A3 at table 2, not B1).
    await ownerA.ok('POST', 'docks/test-notes/visits/tell', {
      recordId: sharedId,
      visitIds: [a1.visitId, a2.visitId],
    });
    // Table 2 update for A3 only.
    await ownerA.ok('POST', 'docks/test-notes/visits/tell', {
      recordId: table2Id,
      visitIds: [a3.visitId],
    });
    // Async event handler dispatches a visit-only notice to B1.
    await ownerB.ok('POST', 'docks/test-notes/visits/tell-event', {
      visitId: b1.visitId,
      recordId: eventId,
    });
    // Staff-only changes and switch changes never reach any diner phone.
    await ownerA.ok('POST', 'docks/test-notes/change', undefined, staffId);
    await ownerA.ok('POST', 'docks/test-echo/disable', { confirm: true });
    await ownerA.ok('PATCH', 'settings/test-notes', { loud: true });

    await soon(() => {
      expect(pA1.notices).toEqual([
        { kind: 'record', dockId: 'test-notes', recordId: soloId },
        { kind: 'record', dockId: 'test-notes', recordId: sharedId },
      ]);
      expect(pA2.notices).toEqual([{ kind: 'record', dockId: 'test-notes', recordId: sharedId }]);
      expect(pA3.notices).toEqual([{ kind: 'record', dockId: 'test-notes', recordId: table2Id }]);
      expect(pB1.notices).toEqual([{ kind: 'record', dockId: 'test-echo', recordId: b1.visitId }]);
      expect(staffA.notices.some((n) => n.kind === 'switches')).toBe(true);
    });
    await settle();

    // No cross-talk whatsoever.
    expect(pA1.notices.map((n) => (n.kind === 'record' ? n.recordId : n.kind))).not.toContain(
      table2Id,
    );
    expect(pA2.notices.map((n) => (n.kind === 'record' ? n.recordId : n.kind))).not.toContain(
      soloId,
    );
    expect(pA3.notices).toHaveLength(1);
    expect(pB1.notices).toHaveLength(1);
    expect(staffB.notices).toEqual([]);
    expect(pA1.raw).not.toMatch(/switches|settings|Cafe|Asha|9000012345|"price"|"note"|"name"/i);
    expect(pA1.raw).not.toContain(staffId);
    expect(pA1.raw).not.toContain(b1.visitId);
    expect(pA1.raw).not.toContain(table2Id);
    expect([pA1.requests, pA2.requests, pA3.requests, pB1.requests]).toEqual([1, 1, 1, 1]);

    await ownerA.ok('POST', 'docks/test-echo/enable');
    await ownerA.ok('PATCH', 'settings/test-notes', { loud: false });
  });

  test('ends diner connections immediately on endVisits, replaceCode, retireCode, expiry, and closed tenant', async () => {
    const t1 = randomUUID();
    const t2 = randomUUID();
    const t3 = randomUUID();
    const c1 = await openCode(ownerA, t1);
    const c2 = await openCode(ownerA, t2);
    const c3 = await openCode(ownerA, t3);

    const v1 = await startVisit(c1.code);
    const v2 = await startVisit(c1.code);
    const v3 = await startVisit(c2.code);
    const v4 = await startVisit(c3.code);

    const p1 = dinerPage(v1.phone, v1.visitId);
    const p2 = dinerPage(v2.phone, v2.visitId);
    const p3 = dinerPage(v3.phone, v3.visitId);
    const p4 = dinerPage(v4.phone, v4.visitId);
    await soon(() =>
      expect([p1.reloads, p2.reloads, p3.reloads, p4.reloads]).toEqual([1, 1, 1, 1]),
    );

    // End single visit v1 only.
    await ownerA.ok('POST', 'docks/test-notes/visits/end', { visitIds: [v1.visitId] });
    await soon(() => expect(p1.ended).toBe(true));
    expect(p1.requests).toBe(1);
    expect(p2.ended).toBe(false);

    // Replace code for t1 -> ends remaining visit v2.
    await ownerA.ok('POST', `docks/test-notes/places/${t1}/replace`, { codeId: c1.codeId });
    await soon(() => expect(p2.ended).toBe(true));
    expect(p2.requests).toBe(1);
    expect(p3.ended).toBe(false);

    // Retire code for t2 -> ends v3.
    await ownerA.ok('POST', `docks/test-notes/places/${t2}/retire`);
    await soon(() => expect(p3.ended).toBe(true));
    expect(p3.requests).toBe(1);
    expect(p4.ended).toBe(false);

    // Verify v4 still receives live updates.
    const aliveId = randomUUID();
    await ownerA.ok('POST', 'docks/test-notes/visits/tell', {
      recordId: aliveId,
      visitIds: [v4.visitId],
    });
    await soon(() =>
      expect(p4.notices).toEqual([{ kind: 'record', dockId: 'test-notes', recordId: aliveId }]),
    );

    // Fast heartbeat proves DB expiry ends open visit without consuming rate limits.
    await api?.stop();
    await start({ live: { beatMs: 40 } });
    const v5 = await startVisit(c3.code);
    const p5 = dinerPage(v5.phone, v5.visitId);
    await soon(() => expect(p5.reloads).toBe(1));
    await withClient(cluster.url('postgres', 'data'), (c) =>
      c.query(
        `UPDATE diner_visits
         SET started_at = now() - interval '13 hours', expires_at = now() - interval '1 second'
         WHERE id = $1`,
        [v5.visitId],
      ),
    );
    await soon(() => expect(p5.ended).toBe(true));

    // Closing restaurant ends open visit on next heartbeat check.
    const cB = await openCode(ownerB, randomUUID());
    const vB = await startVisit(cB.code);
    const pB = dinerPage(vB.phone, vB.visitId);
    await soon(() => expect(pB.reloads).toBe(1));
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(`UPDATE tenants SET status = 'closed' WHERE id = $1`, [TENANT_B]),
    );
    try {
      await soon(() => expect(pB.ended).toBe(true));
    } finally {
      await withClient(cluster.url('postgres', 'control'), (c) =>
        c.query(`UPDATE tenants SET status = 'active' WHERE id = $1`, [TENANT_B]),
      );
    }
  });

  test('one person with a leaked code cannot shut another table out', async () => {
    const leaked = await openCode(ownerA, randomUUID());
    const other = await openCode(ownerA, randomUUID());
    const abort = new AbortController();
    // An answer nobody holds is cleaned up by fetch, which closes its line and frees the place.
    const held: Response[] = [];
    const connect = async ({ phone, visitId }: { phone: Browser; visitId: string }, ip: string) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/visits/${visitId}/live`, {
        headers: { cookie: phone.cookie(), 'cf-connecting-ip': ip },
        signal: abort.signal,
      });
      held.push(res);
      if (!res.ok) await res.body?.cancel();
      return res.status;
    };
    try {
      const answers: number[] = [];
      // As many as the whole restaurant may have, were they not all from one address.
      for (let i = 0; i < 10; i++) {
        const visits = await Promise.all(Array.from({ length: 10 }, () => startVisit(leaked.code)));
        const lines = visits.flatMap((visit) => Array.from({ length: 5 }, () => visit));
        answers.push(...(await Promise.all(lines.map((visit) => connect(visit, '203.0.113.9')))));
      }
      expect(answers.filter((status) => status === 200)).toHaveLength(250);
      expect(answers.filter((status) => status === 429)).toHaveLength(250);
      expect(await connect(await startVisit(other.code), '198.51.100.7')).toBe(200);
      expect(held).toHaveLength(501);
    } finally {
      abort.abort();
    }
  }, 30_000);

  test('diner phone reloads after a server restart gap', async () => {
    const table = randomUUID();
    const { code } = await openCode(ownerA, table);
    const { phone, visitId } = await startVisit(code);
    const seen = dinerPage(phone, visitId);
    await soon(() => expect(seen.reloads).toBe(1));
    await api?.stop();
    await start();
    await soon(() => expect(seen.reloads).toBe(2));
    const rec = randomUUID();
    await ownerA.ok('POST', 'docks/test-notes/visits/tell', {
      recordId: rec,
      visitIds: [visitId],
    });
    await soon(() =>
      expect(seen.notices).toEqual([{ kind: 'record', dockId: 'test-notes', recordId: rec }]),
    );
  });
});
