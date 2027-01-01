import { randomUUID } from 'node:crypto';
import { data, openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { defineDock } from '@flicker/dock-sdk';
import { outletInput } from '@flicker/schemas';
import { createLogger, insertIdempotent, readJson } from '@flicker/station';
import {
  assertHostSetCookieHeader,
  computeTotpStep,
  createAuthService,
  createTestEmailAdapter,
  decodeBase32,
  generateTotpCode,
} from '@flicker/station/auth';
import { createStaffService } from '@flicker/station/staff';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createApp } from './app';

// PIN checks are slow on purpose.
vi.setConfig({ testTimeout: 20_000 });

const cluster = testDatabases();
const ALLOWED_ORIGIN = 'https://app.flicker.example.com';
const ALLOWED = [ALLOWED_ORIGIN];
const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const OUTLET_ID = '33333333-3333-4333-8333-333333333333';
const MARKER = 'FLICKER_MARKER_99182';
const SAMPLE_PHONE = '+919000012345';

let controlDb: Database;
let dataDb: Database;

beforeAll(async () => {
  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'));
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe A', 'active')`, [
      TENANT_A,
    ]);
    await c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe B', 'active')`, [
      TENANT_B,
    ]);
  });
});

afterAll(async () => {
  await Promise.allSettled([controlDb.close(), dataDb.close()]);
});

function makeApp(databases = { control: controlDb, data: dataDb }, logs: string[] = []) {
  return createApp({
    databases,
    allowedOrigins: ALLOWED,
    logger: createLogger({ write: (line) => logs.push(line) }),
    healthTimeoutMs: 500,
  });
}

describe('api base integration', () => {
  test('health proves both databases answer', async () => {
    const res = await makeApp().request('/api/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, checks: { control: 'ok', data: 'ok' } });
  });

  test('says which release runs, and nothing when it is not a release', async () => {
    const options = {
      databases: { control: controlDb, data: dataDb },
      allowedOrigins: ALLOWED,
      logger: createLogger({ write: () => undefined }),
    };
    const release = createApp({ ...options, version: '20300101T000000Z-0123456789ab' });
    const res = await release.request('/api/version');
    expect(await res.json()).toEqual({ version: '20300101T000000Z-0123456789ab' });
    expect((await createApp(options).request('/api/version')).status).toBe(404);
  });

  test('unknown address is a safe 404', async () => {
    const res = await makeApp().request(`/api/nothing?q=${MARKER}`);
    expect(res.status).toBe(404);
    const body = await res.text();
    expect(body).not.toContain(MARKER);
    expect((JSON.parse(body) as { error: { code: string } }).error.code).toBe('NOT_FOUND');
  });

  test('real Postgres/Drizzle errors never leak marker values', async () => {
    const logs: string[] = [];
    const app = makeApp({ control: controlDb, data: dataDb }, logs);

    app.post('/api/test/dup', async (c) => {
      const id = c.get('recordId');
      if (id === undefined) throw new Error('missing recordId');
      await dataDb.withTenant({ tenantId: TENANT_A }, async (tx) => {
        await tx.insert(data.outlets).values({ tenantId: TENANT_A, id, name: MARKER });
        await tx.insert(data.outlets).values({ tenantId: TENANT_A, id, name: SAMPLE_PHONE });
      });
      return c.json({ ok: true }, 201);
    });

    app.post('/api/test/check', async (c) => {
      const id = c.get('recordId');
      if (id === undefined) throw new Error('missing recordId');
      await dataDb.withTenant({ tenantId: TENANT_A }, async (tx) => {
        // Exceeds CHECK length <= 120 with marker embedded.
        await tx
          .insert(data.outlets)
          .values({ tenantId: TENANT_A, id, name: `${MARKER}_${'x'.repeat(130)}` });
      });
      return c.json({ ok: true }, 201);
    });

    app.post('/api/test/rls', async (c) => {
      const id = c.get('recordId');
      if (id === undefined) throw new Error('missing recordId');
      await dataDb.withTenant({ tenantId: TENANT_A }, async (tx) => {
        await tx.insert(data.outlets).values({ tenantId: TENANT_B, id, name: SAMPLE_PHONE });
      });
      return c.json({ ok: true }, 201);
    });

    const headers = (id: string) => ({
      origin: ALLOWED_ORIGIN,
      'x-record-id': id,
    });

    const dup = await app.request('/api/test/dup', {
      method: 'POST',
      headers: headers('aaaaaaaa-1111-4111-8111-111111111111'),
    });
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as { error: { code: string } }).error.code).toBe('CONFLICT');

    const chk = await app.request('/api/test/check', {
      method: 'POST',
      headers: headers('bbbbbbbb-1111-4111-8111-111111111111'),
    });
    expect(chk.status).toBe(400);
    expect(((await chk.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_FAILED',
    );

    const rls = await app.request('/api/test/rls', {
      method: 'POST',
      headers: headers('cccccccc-1111-4111-8111-111111111111'),
    });
    expect(rls.status).toBe(403);
    expect(((await rls.json()) as { error: { code: string } }).error.code).toBe('FORBIDDEN');

    for (const line of logs) {
      expect(line).not.toContain(MARKER);
      expect(line).not.toContain(SAMPLE_PHONE);
    }
    expect(logs.some((l) => l.includes('"pgCode":"23505"'))).toBe(true);
    expect(logs.some((l) => l.includes('"pgCode":"23514"'))).toBe(true);
    expect(logs.some((l) => l.includes('"pgCode":"42501"'))).toBe(true);
  });

  test('sending a changing request twice across fresh app instances changes nothing', async () => {
    const mountOutlets = () => {
      const app = makeApp();
      app.post('/api/outlets', async (c) => {
        const input = await readJson(c, outletInput);
        const { record, replay } = await dataDb.withTenant({ tenantId: TENANT_A }, (tx) =>
          insertIdempotent({
            insert: () =>
              tx
                .insert(data.outlets)
                .values({ tenantId: TENANT_A, id: input.id, name: input.name })
                .onConflictDoNothing()
                .returning(),
            find: async () => {
              const rows = await tx
                .select()
                .from(data.outlets)
                .where(and(eq(data.outlets.tenantId, TENANT_A), eq(data.outlets.id, input.id)));
              return rows[0];
            },
          }),
        );
        if (replay) c.header('X-Idempotent-Replay', 'true');
        return c.json({ id: record.id, name: record.name }, replay ? 200 : 201);
      });
      return app;
    };

    const headers = {
      origin: ALLOWED_ORIGIN,
      'content-type': 'application/json',
      'x-record-id': OUTLET_ID,
    };

    // App instance 1 creates the outlet.
    const first = await mountOutlets().request('/api/outlets', {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: OUTLET_ID, name: 'Indiranagar' }),
    });
    expect(first.status).toBe(201);
    expect(first.headers.get('x-idempotent-replay')).toBeNull();
    expect(await first.json()).toEqual({ id: OUTLET_ID, name: 'Indiranagar' });

    // Fresh app instance 2 (simulates restart) receives same record id with a different name.
    const second = await mountOutlets().request('/api/outlets', {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: OUTLET_ID, name: 'Changed Name' }),
    });
    expect(second.status).toBe(200);
    expect(second.headers.get('x-idempotent-replay')).toBe('true');
    expect(await second.json()).toEqual({ id: OUTLET_ID, name: 'Indiranagar' });

    await withClient(cluster.url('postgres', 'data'), async (c) => {
      const { rows } = await c.query<{ id: string; name: string }>(
        `SELECT id, name FROM outlets WHERE tenant_id = $1`,
        [TENANT_A],
      );
      expect(rows).toEqual([{ id: OUTLET_ID, name: 'Indiranagar' }]);
    });
  });

  test('health returns 503 with safe logs when a database is unreachable', async () => {
    const closedData = openDatabase(cluster.url('flicker_app', 'data'));
    await closedData.close();
    const logs: string[] = [];
    const app = makeApp({ control: controlDb, data: closedData }, logs);
    const res = await app.request('/api/health');
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({ ok: false, checks: { control: 'ok', data: 'error' } });
    expect(logs.some((l) => l.includes('"event":"health.db_failed"') && l.includes('"data"'))).toBe(
      true,
    );
    for (const line of logs) {
      expect(line).not.toContain('postgres://');
      expect(line).not.toContain('/tmp/');
    }
  });

  test('a full queue for the database answers 503 with a time to wait, and nothing is saved', async () => {
    const small = openDatabase(cluster.url('flicker_app', 'data'), { max: 1 });
    const logs: string[] = [];
    const app = makeApp({ control: controlDb, data: small }, logs);
    const id = randomUUID();
    app.post('/api/test/outlets', (c) =>
      small.withTenant({ tenantId: TENANT_A }, async (tx) => {
        await tx.insert(data.outlets).values({ tenantId: TENANT_A, id, name: 'Late' });
        return c.json({ ok: true }, 201);
      }),
    );
    const save = () =>
      app.request('/api/test/outlets', {
        method: 'POST',
        headers: { origin: ALLOWED_ORIGIN, 'x-record-id': id },
      });
    // Somebody holds the only connection for longer than anyone waits for one.
    let letGo = () => {};
    const held = small.withTenant(
      { tenantId: TENANT_A },
      () => new Promise<void>((resolve) => (letGo = resolve)),
    );
    const refused = await save();
    expect(refused.status).toBe(503);
    expect(refused.headers.get('Retry-After')).toBe('2');
    expect(await refused.json()).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } });
    letGo();
    await held;
    // The same record again: it was not saved before, so it is new.
    expect((await save()).status).toBe(201);
    await small.close();
  });

  test('exhausting global local rate limit does not block GET /api/health', async () => {
    const app = createApp({
      databases: { control: controlDb, data: dataDb },
      allowedOrigins: ALLOWED,
      logger: createLogger({ write: () => undefined }),
      rateLimit: { limit: 1, windowMs: 60_000 },
    });
    expect((await app.request('/api/nothing')).status).toBe(404);
    expect((await app.request('/api/nothing')).status).toBe(429);
    expect((await app.request('/api/health')).status).toBe(200);
  });

  test('concurrent health checks coalesce per database', async () => {
    let calls = 0;
    const countingControl: Database = {
      ...controlDb,
      withoutTenant: async (work) => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return controlDb.withoutTenant(work);
      },
    };
    const app = makeApp({ control: countingControl, data: dataDb });
    const [r1, r2, r3] = await Promise.all([
      app.request('/api/health'),
      app.request('/api/health'),
      app.request('/api/health'),
    ]);
    expect([r1.status, r2.status, r3.status]).toEqual([200, 200, 200]);
    expect(calls).toBe(1);
  });

  test('mounts auth routes without X-Record-Id while enforcing Origin and allowlist', async () => {
    const ownerId = '44444444-4444-4444-8444-444444444444';
    const ownerEmail = 'api-owner@example.com';
    await withClient(cluster.url('postgres', 'control'), async (c) => {
      await c.query(
        `INSERT INTO auth_users (id, email, email_verified, name, account_kind, two_factor_enabled)
         VALUES ($1, $2, true, 'API Owner', 'owner', false)`,
        [ownerId, ownerEmail],
      );
      await c.query(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [
        TENANT_A,
        ownerId,
      ]);
    });

    const emailAdapter = createTestEmailAdapter();
    const auth = createAuthService({
      authDatabaseUrl: cluster.url('flicker_auth', 'control'),
      secret: 'unit-test-placeholder-only-value-not-real',
      baseUrl: ALLOWED_ORIGIN,
      trustedOrigins: ALLOWED,
      emailAdapter,
    });
    try {
      const app = createApp({
        databases: { control: controlDb, data: dataDb },
        auth,
        allowedOrigins: ALLOWED,
        logger: createLogger({ write: () => undefined }),
      });

      const noOrigin = await app.request('/api/auth/email-otp/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: ownerEmail }),
      });
      expect(noOrigin.status).toBe(403);

      const unallowlistedNoId = await app.request('/api/auth/sign-up/email', {
        method: 'POST',
        headers: { origin: ALLOWED_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: ownerEmail }),
      });
      expect(unallowlistedNoId.status).toBe(400);

      const unallowlistedWithId = await app.request('/api/auth/sign-up/email', {
        method: 'POST',
        headers: {
          origin: ALLOWED_ORIGIN,
          'content-type': 'application/json',
          'x-record-id': '55555555-5555-4555-8555-555555555555',
        },
        body: JSON.stringify({ email: ownerEmail }),
      });
      expect(unallowlistedWithId.status).toBe(404);

      const sendRes = await app.request('/api/auth/email-otp/send', {
        method: 'POST',
        headers: { origin: ALLOWED_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: ownerEmail }),
      });
      expect(sendRes.status).toBe(200);
      expect(await sendRes.json()).toEqual({ ok: true });
      await auth.flushBackgroundTasks();

      const otpMatch = /\b(\d{6})\b/.exec(emailAdapter.lastFor(ownerEmail)?.text ?? '');
      const otp = otpMatch?.[1] ?? '';
      const verifyRes = await app.request('/api/auth/email-otp/verify', {
        method: 'POST',
        headers: { origin: ALLOWED_ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: ownerEmail, otp }),
      });
      expect(verifyRes.status).toBe(200);
      for (const header of verifyRes.headers.getSetCookie()) {
        assertHostSetCookieHeader(header);
      }
      expect(await verifyRes.json()).toEqual({
        status: 'signed_in',
        twoFactorEnabled: false,
        twoFactorOffered: true,
        user: { id: ownerId, accountKind: 'owner' },
        tenants: [{ id: TENANT_A, name: 'Cafe A', status: 'active' }],
      });

      // A real email sign-in is counted on its own once the address has used up its requests.
      const cookie = verifyRes.headers
        .getSetCookie()
        .map((header) => header.split(';')[0])
        .join('; ');
      for (let i = 0; i < 120; i++) await app.request('/api/nothing');
      expect((await app.request('/api/nothing')).status).toBe(429);
      expect((await app.request('/api/nothing', { headers: { cookie } })).status).toBe(404);
      const forged = cookie.replace(/session_token=[^.]+/, 'session_token=made-up');
      expect((await app.request('/api/nothing', { headers: { cookie: forged } })).status).toBe(429);
      const twice = `${cookie.replace('=', '="')}x; ${forged}`;
      expect((await app.request('/api/nothing', { headers: { cookie: twice } })).status).toBe(429);
    } finally {
      await auth.close();
    }
  });

  test('an owner sets up a till with the real sign-in, and staff then use only their PINs', async () => {
    const ownerEmail = 'till-owner@example.com';
    const outletId = '77777777-7777-4777-8777-777777777777';
    await withClient(cluster.url('postgres', 'control'), async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `INSERT INTO auth_users (id, email, email_verified, name)
         VALUES (gen_random_uuid(), $1, true, 'Till Owner') RETURNING id`,
        [ownerEmail],
      );
      await c.query(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [
        TENANT_B,
        rows[0]?.id,
      ]);
    });
    await withClient(cluster.url('postgres', 'data'), (c) =>
      c.query(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Main')`, [
        TENANT_B,
        outletId,
      ]),
    );

    const emailAdapter = createTestEmailAdapter();
    const secret = 'unit-test-placeholder-only-value-not-real';
    const auth = createAuthService({
      authDatabaseUrl: cluster.url('flicker_auth', 'control'),
      secret,
      baseUrl: ALLOWED_ORIGIN,
      trustedOrigins: ALLOWED,
      emailAdapter,
      // This owner signs in more often than the limits allow.
      rateLimits: {
        otpSendIp: { limit: 50, windowMs: 60_000 },
        otpSendEmail: { limit: 50 },
        otpVerifyEmail: { limit: 50 },
        otpVerifyIp: { limit: 50, windowMs: 60_000 },
      },
    });
    try {
      const databases = { control: controlDb, data: dataDb };
      const dock = defineDock({
        manifest: {
          id: 'sample',
          number: 900,
          name: 'Sample',
          screens: [],
          tables: [],
          capabilities: { provides: [], requires: [] },
          requiresDocks: [],
          events: { sends: [], consumes: [] },
          settings: {},
          setupQuestions: [],
          offline: { mode: 'none', qrSupported: false },
          behaviour: { alone: 'Works', whenOff: 'Stops' },
        },
        registerRoutes(dockApp, deps) {
          dockApp.get('/who', (c) => c.json({ tenantId: deps.getSession(c).tenantId }));
        },
        openItems: async () => [],
        largerBodies: [{ path: '/import', maxBytes: 100_000 }],
      });
      await withClient(cluster.url('postgres', 'control'), (c) =>
        c.query(
          `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
           VALUES ($1, 'sample', true, true)`,
          [TENANT_B],
        ),
      );
      const app = createApp({
        databases,
        auth,
        staff: createStaffService({ databases, auth, secret }),
        docks: [dock],
        allowedOrigins: ALLOWED,
        logger: createLogger({ write: () => undefined }),
      });
      const jar = new Map<string, string>();
      const call = async (method: string, path: string, body?: Record<string, unknown>) => {
        const res = await app.request(path, {
          method,
          headers: {
            origin: ALLOWED_ORIGIN,
            cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
            'x-record-id': String(body?.['id'] ?? crypto.randomUUID()),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        for (const header of res.headers.getSetCookie()) {
          assertHostSetCookieHeader(header);
          const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
          if (value === '') jar.delete(name);
          else jar.set(name, value);
        }
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      };

      expect((await call('GET', '/api/staff')).status).toBe(401);
      const emailSignIn = async () => {
        await call('POST', '/api/auth/email-otp/send', { email: ownerEmail });
        await auth.flushBackgroundTasks();
        const otp = /\b(\d{6})\b/.exec(emailAdapter.lastFor(ownerEmail)?.text ?? '')?.[1];
        const res = await call('POST', '/api/auth/email-otp/verify', { email: ownerEmail, otp });
        expect(res.status).toBe(200);
      };
      const chooseTenant = async () =>
        (await call('POST', '/api/auth/select-tenant', { tenantId: TENANT_B })).status;
      await emailSignIn();
      // Signed in, but no restaurant chosen yet.
      expect((await call('GET', '/api/staff')).status).toBe(401);
      expect(await chooseTenant()).toBe(200);

      const owner = { id: crypto.randomUUID(), name: 'Owner', role: 'owner', pin: '2580' };
      const waiter = { id: crypto.randomUUID(), name: 'Asha', role: 'waiter', pin: '6174' };
      expect((await call('POST', '/api/staff', owner)).status).toBe(201);
      expect((await call('POST', '/api/staff', waiter)).status).toBe(201);
      const till = { id: crypto.randomUUID(), name: 'Till', outletId };
      const beforeTill = new Map(jar);
      const made = await call('POST', '/api/devices', till);
      expect([made.status, made.body['billSeries']]).toEqual([201, 'A']);

      // The email sign-in is over on the server, not only in this browser.
      expect((await call('GET', '/api/auth/session')).status).toBe(401);
      const tillCookies = new Map(jar);
      jar.clear();
      for (const [k, v] of beforeTill) jar.set(k, v);
      expect((await call('GET', '/api/staff')).status).toBe(401);
      jar.clear();
      for (const [k, v] of tillCookies) jar.set(k, v);

      expect((await call('GET', '/api/staff')).status).toBe(401);
      const signIn = (person: { id: string; pin: string }) =>
        call('POST', '/api/staff-session', { staffId: person.id, pin: person.pin });
      expect((await signIn(waiter)).status).toBe(201);
      expect((await call('GET', '/api/staff')).status).toBe(403);
      // A dock knows the restaurant, and a waiter cannot switch it off or on.
      expect((await call('GET', '/api/docks/sample/who')).body).toEqual({ tenantId: TENANT_B });
      expect((await call('GET', '/api/docks/switches')).status).toBe(200);
      // Only the address that the dock listed takes more than 64 KB. The sample has no such route.
      const large = { text: 'x'.repeat(70_000) };
      expect((await call('POST', '/api/docks/sample/import', large)).status).toBe(404);
      expect((await call('POST', '/api/docks/sample/other', large)).status).toBe(413);
      expect((await call('POST', '/api/docks/sample/disable')).status).toBe(403);
      expect((await call('POST', '/api/docks/sample/enable')).status).toBe(403);
      expect((await signIn(owner)).status).toBe(201);
      expect((await call('GET', '/api/staff')).status).toBe(200);
      expect((await call('POST', '/api/docks/sample/disable')).status).toBe(200);
      expect((await call('POST', '/api/docks/sample/enable')).status).toBe(200);

      // Both switches are in the log, and the refused tries by the waiter are not.
      const log = (await call('GET', '/api/activity')).body['entries'] as Record<string, unknown>[];
      const switches = log.filter((e) => String(e['action']).startsWith('dock.'));
      expect(switches.map((e) => [e['action'], e['details']])).toEqual([
        ['dock.switched', { dock: 'sample', on: true }],
        ['dock.switch_asked', { dock: 'sample', on: true }],
        ['dock.switched', { dock: 'sample', on: false }],
        ['dock.switch_asked', { dock: 'sample', on: false }],
      ]);
      const zip = await app.request('/api/export', {
        method: 'POST',
        headers: {
          origin: ALLOWED_ORIGIN,
          cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
          'x-record-id': crypto.randomUUID(),
        },
      });
      expect([zip.status, zip.headers.get('content-type')]).toEqual([200, 'application/zip']);
      expect(new TextDecoder().decode((await zip.arrayBuffer()).slice(0, 2))).toBe('PK');

      // A new address that changes something must be logged, or be added here with a reason.
      const changing = app.routes
        .filter((r) => !['GET', 'ALL'].includes(r.method))
        .map((r) => `${r.method} ${r.path}`)
        // Email sign-in belongs to a person and not to one restaurant.
        .filter((r) => !r.includes(' /api/auth/'));
      expect([...new Set(changing)].sort()).toEqual([
        'PATCH /api/customers/:id',
        'PATCH /api/devices/:id',
        'PATCH /api/settings/:dockId',
        'PATCH /api/staff/:id',
        'POST /api/approvals',
        'POST /api/customers',
        'POST /api/customers/:id/consent',
        'POST /api/customers/:id/delete',
        'POST /api/customers/:id/phone',
        // Changes nothing: what is typed must stay out of the address (L-151).
        'POST /api/customers/search',
        // Only shows a code. The device it adds is logged.
        'POST /api/device-codes',
        'POST /api/devices',
        'POST /api/devices/:id/remove',
        'POST /api/devices/join',
        'POST /api/docks/:dockId/disable',
        'POST /api/docks/:dockId/enable',
        'POST /api/enquiries',
        'POST /api/export',
        'POST /api/staff',
        // Sign-ins are kept in staff_sessions.
        'POST /api/staff-session',
        'POST /api/staff-session/lock',
        'POST /api/staff-session/pin',
        'POST /api/staff-session/touch',
        'POST /api/staff/owner-pin',
        'PUT /api/legal',
      ]);

      // An owner who forgot their PIN signs in by email on the till and sets a new one.
      const setOwnerPin = async (pin: string) =>
        (await call('POST', '/api/staff/owner-pin', { staffId: owner.id, pin })).status;
      await emailSignIn();
      expect(await chooseTenant()).toBe(200);
      expect(await setOwnerPin('3690')).toBe(200);
      expect((await call('GET', '/api/auth/session')).status).toBe(401);

      // Left on the till, that email sign-in gives no rights, also when the till's cookie is
      // deleted, whether it was there from the start or passed the second step later.
      const DEVICE = '__Host-flicker.device';
      const deviceCookie = jar.get(DEVICE) ?? '';
      expect(deviceCookie).not.toBe('');
      const withoutDevice = async (path: string) => {
        jar.delete(DEVICE);
        const { status } = await call('GET', path);
        jar.set(DEVICE, deviceCookie);
        return status;
      };
      await emailSignIn();
      expect(await chooseTenant()).toBe(200);
      expect(await withoutDevice('/api/docks/sample/who')).toBe(401);
      expect((await call('GET', '/api/auth/session')).status).toBe(401);

      // Signed in just before the till's cookie arrived: the next request there marks it.
      jar.delete(DEVICE);
      await emailSignIn();
      expect(await chooseTenant()).toBe(200);
      expect((await call('GET', '/api/staff')).status).toBe(200);
      jar.set(DEVICE, deviceCookie);
      expect((await call('GET', '/api/auth/session')).status).toBe(200);
      expect(await withoutDevice('/api/staff')).toBe(401);

      // An old sign-in cannot, and nor can it add an authenticator that locks the owner out.
      await emailSignIn();
      await withClient(cluster.url('postgres', 'control'), (c) =>
        c.query(
          `UPDATE auth_sessions SET created_at = created_at - interval '2 hours'
            WHERE user_id = (SELECT id FROM auth_users WHERE email = $1)`,
          [ownerEmail],
        ),
      );
      expect(await chooseTenant()).toBe(200);
      expect(await setOwnerPin('8520')).toBe(401);
      expect((await call('POST', '/api/auth/two-factor/setup', {})).status).toBe(403);

      // Nor can a new sign-in on the till, where the next person could add their own authenticator.
      await call('POST', '/api/auth/sign-out', {});
      await emailSignIn();
      const twoStep = async (step: string, body = {}) =>
        (await call('POST', `/api/auth/two-factor/${step}`, body)).status;
      expect((await call('GET', '/api/auth/session')).body['twoFactorOffered']).toBe(false);
      expect(await twoStep('setup')).toBe(403);
      expect(await twoStep('confirm', { code: '123456' })).toBe(403);
      jar.delete(DEVICE);
      expect(await twoStep('setup')).toBe(403);
      expect(await twoStep('confirm', { code: '123456' })).toBe(403);
      jar.set(DEVICE, deviceCookie);

      // Passing the second step does not make an old sign-in new either.
      await call('POST', '/api/auth/sign-out', {});
      jar.delete(DEVICE);
      await emailSignIn();
      const setup = await call('POST', '/api/auth/two-factor/setup', {});
      const key = new URL(String(setup.body['totpURI'])).searchParams.get('secret') ?? '';
      const step = computeTotpStep(Date.now(), 30);
      const code = generateTotpCode(decodeBase32(key), step);
      const nextCode = generateTotpCode(decodeBase32(key), step + 1n);
      expect((await call('POST', '/api/auth/two-factor/confirm', { code })).status).toBe(200);
      jar.set(DEVICE, deviceCookie);
      await withClient(cluster.url('postgres', 'control'), (c) =>
        c.query(
          `UPDATE auth_sessions SET created_at = created_at - interval '2 hours'
            WHERE user_id = (SELECT id FROM auth_users WHERE email = $1)`,
          [ownerEmail],
        ),
      );
      const verified = await call('POST', '/api/auth/two-factor/verify-totp', { code: nextCode });
      expect(verified.status).toBe(200);
      expect(await chooseTenant()).toBe(200);
      expect(await setOwnerPin('8520')).toBe(401);
      expect(await withoutDevice('/api/staff')).toBe(401);

      expect((await signIn({ ...owner, pin: '3690' })).status).toBe(201);
      expect((await call('POST', `/api/devices/${till.id}/remove`)).status).toBe(200);
      expect((await call('GET', '/api/staff')).status).toBe(401);
    } finally {
      await auth.close();
    }
  });
});
