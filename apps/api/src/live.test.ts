import { randomUUID } from 'node:crypto';
import { connect, type AddressInfo } from 'node:net';
import { testDatabases, withClient } from '@flicker/db/testing';
import { defineDock, type DockManifest } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import { createTestEmailAdapter } from '@flicker/station/auth';
import { defineEventConsumer, sendEvent } from '@flicker/station/events';
import { createLiveHub, tellScreens, type LiveNotice } from '@flicker/station/live';
import { connectLive, type LiveConnection } from '@flicker/station/live/client';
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
  events: { sends: ['test-notes.changed'], consumes: [] },
  settings: { loud: { label: 'Loud', type: 'boolean', default: false } },
} as const satisfies DockManifest;
const echo = {
  ...base,
  id: 'test-echo',
  number: 902,
  name: 'Test Echo',
  events: { sends: [], consumes: ['test-notes.changed'] },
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
function page(browser: Browser) {
  const seen = { reloads: 0, notices: [] as LiveNotice[], signedOut: false, requests: 0 };
  connections.push(
    connectLive({
      url: `http://127.0.0.1:${port}/api/live`,
      onReload: () => seen.reloads++,
      onChange: (notices) => seen.notices.push(...notices),
      onSignedOut: () => {
        seen.signedOut = true;
      },
      firstRetryMs: 50,
      fetch: (_, init) => {
        seen.requests++;
        return fetch(`http://127.0.0.1:${port}/api/live`, {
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
