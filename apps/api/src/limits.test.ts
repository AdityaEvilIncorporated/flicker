import { randomUUID } from 'node:crypto';
import { data, openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createLogger } from '@flicker/station';
import { AUTH_COOKIE_NAMES, type AuthService, type AuthSessionInfo } from '@flicker/station/auth';
import { createStaffService } from '@flicker/station/staff';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createApp } from './app';

// Thousands of requests each, which takes longer while the other tests run.
vi.setConfig({ testTimeout: 30_000 });

const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const ADDRESS = '203.0.113.20';
const PIN = '4829';

let controlDb: Database;
let dataDb: Database;

beforeAll(() => {
  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'));
});

afterAll(async () => {
  await Promise.allSettled([controlDb.close(), dataDb.close()]);
});

/** One restaurant behind one internet address, on a clock that stands still unless moved. */
async function restaurant() {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const outletId = randomUUID();
  const staffId = randomUUID();
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe', 'active')`, [tenantId]),
  );
  await dataDb.withTenant({ tenantId }, async (tx) => {
    await tx.insert(data.outlets).values({ tenantId, id: outletId, name: 'Main' });
  });

  // Email sign-ins, stood in for by a map. Only a cookie it knows is a sign-in.
  const sessions = new Map<string, AuthSessionInfo>();
  const cookieOf = (header: string | undefined) =>
    new RegExp(`${AUTH_COOKIE_NAMES.sessionToken}=([^;]*)`).exec(header ?? '')?.[1] ?? '';
  let lookups = 0;
  const auth = {
    readSession: async (c) => {
      lookups += 1;
      return sessions.get(cookieOf(c.req.header('cookie'))) ?? null;
    },
    endSession: async (c) => void sessions.delete(cookieOf(c.req.header('cookie'))),
    mount: (app) => app.post('/api/auth/email-otp/send', (c) => c.json({ ok: true })),
  } as Pick<AuthService, 'readSession' | 'endSession' | 'mount'> as AuthService;

  let clock = 1_000;
  const databases = { control: controlDb, data: dataDb };
  const staff = createStaffService({
    databases,
    auth,
    secret: 'unit-test-placeholder-only-value-not-real',
    now: () => clock,
  });
  const app = createApp({
    databases,
    auth,
    staff,
    allowedOrigins: [ORIGIN],
    logger: createLogger({ write: () => undefined }),
    rateLimit: { now: () => clock },
  });

  function browser(cookies: Record<string, string> = {}) {
    const jar = new Map(Object.entries(cookies));
    const send = async (method: string, path: string, body?: { id?: string }) => {
      const res = await app.request(path, {
        method,
        headers: {
          origin: ORIGIN,
          'cf-connecting-ip': ADDRESS,
          cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
          'x-record-id': body?.id ?? randomUUID(),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      for (const header of res.headers.getSetCookie()) {
        const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
        if (value === '') jar.delete(name);
        else jar.set(name, value);
      }
      return res.status;
    };
    return { send, jar };
  }

  function byEmail() {
    const token = randomUUID();
    sessions.set(token, {
      sessionId: randomUUID(),
      userId,
      accountKind: 'owner',
      twoFactorEnabled: false,
      twoFactorVerified: true,
      activeTenantId: tenantId,
      createdAt: new Date(),
      sharedDevice: false,
    });
    return browser({ [AUTH_COOKIE_NAMES.sessionToken]: token });
  }

  const owner = byEmail();
  expect(
    await owner.send('POST', '/api/staff', {
      id: staffId,
      name: 'A waiter',
      role: 'waiter',
      pin: PIN,
    } as never),
  ).toBe(201);

  // A device can be set up only once the owner has a PIN.
  expect(
    await owner.send('POST', '/api/staff', {
      id: randomUUID(),
      name: 'The owner',
      role: 'owner',
      pin: '2580',
    } as never),
  ).toBe(201);

  /** A set-up device with someone signed in by PIN. */
  async function till(name: string, id: string = randomUUID()) {
    const device = byEmail();
    expect(await device.send('POST', '/api/devices', { id, name, outletId } as never)).toBe(201);
    const signIn = () => device.send('POST', '/api/staff-session', { staffId, pin: PIN } as never);
    expect(await signIn()).toBe(201);
    return { ...device, id, signIn };
  }

  const times = async (n: number, work: () => Promise<number>) => {
    const statuses: number[] = [];
    for (let i = 0; i < n; i++) statuses.push(await work());
    return statuses;
  };
  return {
    app,
    owner,
    browser,
    byEmail,
    till,
    times,
    lookups: () => lookups,
    later: (ms: number) => (clock += ms),
  };
}

const count = (statuses: readonly number[], status: number) =>
  statuses.filter((s) => s === status).length;

describe('request limits in a busy restaurant', () => {
  test('15 devices behind one address work, while a flood without a sign-in is refused', async () => {
    const { till, browser, times } = await restaurant();
    const tills = [];
    for (let i = 0; i < 15; i++) tills.push(await till(`Till ${i}`));

    const flood = await times(400, () => browser().send('GET', '/api/staff-session'));
    expect(count(flood, 401)).toBe(120);
    expect(count(flood, 429)).toBe(280);

    // Two requests a second from each device, all at once.
    const busy = await Promise.all(
      tills.map((t) => times(120, () => t.send('GET', '/api/staff-session'))),
    );
    expect(count(busy.flat(), 200)).toBe(15 * 120);
  });

  test('one device has a limit of its own, and signing in again does not renew it', async () => {
    const { till, times, later } = await restaurant();
    const one = await till('Till');
    const other = await till('Phone');
    const first = await times(300, () => one.send('GET', '/api/staff-session'));
    // Its PIN sign-in while being set up counted too.
    expect(count(first, 429)).toBeGreaterThan(0);
    expect(await one.signIn()).toBe(429);
    expect(await other.send('GET', '/api/staff-session')).toBe(200);
    later(60_000);
    expect(await one.send('GET', '/api/staff-session')).toBe(200);
  });

  test('made-up, ended and removed sign-ins are counted by address', async () => {
    const { owner, till, browser, times, lookups, later } = await restaurant();
    const lost = await till('Lost');
    const kept = await till('Kept');
    expect(await owner.send('POST', `/api/devices/${lost.id}/remove`, {})).toBe(200);
    // Past the moment for which a sign-in is remembered.
    later(60_000);
    // Its device cookie alone: the email sign-in ended when the device was set up.
    lost.jar.delete(AUTH_COOKIE_NAMES.sessionToken);
    const removed = browser(Object.fromEntries(lost.jar));
    const madeUpDevice = browser({
      '__Host-flicker.device': `${randomUUID()}.${randomUUID()}.made.up`,
    });
    const madeUpSession = browser({ [AUTH_COOKIE_NAMES.sessionToken]: 'made-up' });

    const before = lookups();
    await times(40, () => madeUpDevice.send('GET', '/api/nothing'));
    await times(40, () => madeUpSession.send('GET', '/api/nothing'));
    await times(40, () => removed.send('GET', '/api/nothing'));
    // The same made-up sign-in again and again is looked up only once.
    expect(lookups() - before).toBe(1);
    // All three used up the one count of the address.
    expect(await browser().send('GET', '/api/nothing')).toBe(429);
    expect(await madeUpSession.send('GET', '/api/nothing')).toBe(429);
    expect(await kept.send('GET', '/api/staff-session')).toBe(200);
  });

  test('two restaurants whose devices have the same id do not share a count', async () => {
    const id = randomUUID();
    const one = await restaurant();
    const two = await restaurant();
    const till = await one.till('Till', id);
    const twin = await two.till('Till', id);
    // Both apps trust the same secret, so one app can stand for the one server.
    const flood = one.browser(Object.fromEntries(twin.jar));
    const statuses = await one.times(310, () => flood.send('GET', '/api/staff-session'));
    expect(count(statuses, 429)).toBeGreaterThan(0);
    expect(await till.send('GET', '/api/staff-session')).toBe(200);
  });

  test('a guest on the same network cannot stop PIN sign-in', async () => {
    const { till, browser, times } = await restaurant();
    const one = await till('Till');
    const guest = browser();
    const tries = { staffId: randomUUID(), pin: '1111' } as never;
    await times(130, () => guest.send('POST', '/api/staff-session', tries));
    expect(await one.signIn()).toBe(201);
  });

  test('a session cookie sent twice is counted by address and looked up by nobody', async () => {
    const { app, owner, browser, times, lookups } = await restaurant();
    await times(120, () => browser().send('GET', '/api/nothing'));
    const real = owner.jar.get(AUTH_COOKIE_NAMES.sessionToken) ?? '';
    const name = AUTH_COOKIE_NAMES.sessionToken;
    const before = lookups();
    const res = await app.request('/api/nothing', {
      headers: { 'cf-connecting-ip': ADDRESS, cookie: `${name}="${real}x; ${name}=junk` },
    });
    expect(res.status).toBe(429);
    expect(lookups()).toBe(before);
  });

  test('PIN tries from many devices are still limited by address', async () => {
    const { till, times } = await restaurant();
    const tills = [await till('One'), await till('Two')];
    const tries = [];
    for (const t of tills) tries.push(...(await times(70, t.signIn)));
    // Two sign-ins were already made while setting up.
    expect(count(tries, 201)).toBe(118);
    expect(count(tries, 429)).toBe(22);
  });

  test('sign-in by email is counted by address, whoever sends it', async () => {
    const { owner, browser, times } = await restaurant();
    await times(120, () => browser().send('GET', '/api/nothing'));
    const send = { email: 'someone@example.com' } as never;
    expect(await owner.send('POST', '/api/auth/email-otp/send', send)).toBe(429);
    expect(await owner.send('GET', '/api/nothing')).toBe(404);
  });
});
