import { randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { AuthSessionInfo } from '../auth';
import { assertHostSetCookieHeader } from '../auth';
import { createStationApp } from '../src/app';
import { createLogger } from '../src/logger';
import { getPrincipal, requirePermission } from './access';
import { useApproval } from './approvals';
import { APPROVABLE, ROLE_PERMISSIONS, STAFF_ROLES, type StaffRole } from './roles';
import { MOST_STAFF } from './routes';
import { createStaffService } from './service';

// Every PIN check is slow on purpose, and GitHub's machines are several times slower than ours.
vi.setConfig({ testTimeout: 15_000 });

const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const SECRET = 'unit-test-placeholder-only-value-not-real';
const MINUTE = 60_000;
const START = Date.parse('2026-12-28T10:00:00Z');
const PINS: Record<StaffRole, string> = {
  owner: '2580',
  manager: '7391',
  cashier: '4826',
  waiter: '6174',
  kitchen: '9053',
};
const WRONG = '1379';

let controlDb: Database;
let dataDb: Database;
let clock = START;

beforeAll(() => {
  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'), { max: 10 });
});
afterAll(async () => {
  await Promise.allSettled([controlDb.close(), dataDb.close()]);
});
beforeEach(() => {
  clock = START;
});

const superuser = (sql: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'data'), async (c) => (await c.query(sql, values)).rows);

/** How many transactions are waiting for a lock of this kind. */
const waitingLocks = async (c: Client, kind: 'advisory' | 'transactionid') => {
  const { rows } = await c.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM pg_locks WHERE locktype = $1 AND NOT granted',
    [kind],
  );
  return rows[0]?.n;
};

/** Email sign-ins, stood in for by a header. The real ones are used in apps/api. */
const emailSessions = new Map<string, AuthSessionInfo>();

interface Answer {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  code: string | undefined;
  headers: Headers;
}

function setUp(logs: string[] = [], db: Database = dataDb) {
  const app = createStationApp({
    allowedOrigins: [ORIGIN],
    logger: createLogger({ write: (line) => logs.push(line) }),
    rateLimit: { limit: 100_000 },
  });
  const staff = createStaffService({
    databases: { control: controlDb, data: db },
    auth: {
      readSession: async (c) => emailSessions.get(c.req.header('x-email-session') ?? '') ?? null,
      endSession: async (c) => void emailSessions.delete(c.req.header('x-email-session') ?? ''),
    },
    secret: SECRET,
    now: () => clock,
  });
  staff.mount(app);
  app.get('/api/test-locked', async (c) => c.json(await staff.requireLockedScreen(c)));

  // Stands in for a dock: one address for each right, and one that spends an approval.
  for (const permission of ROLE_PERMISSIONS.owner) {
    app.get(`/api/test/${permission}`, staff.requireStaff(permission), (c) => c.json({ ok: true }));
  }
  app.get('/api/test-dock', async (c, next) => {
    await staff.resolveTenantSession(c);
    await requirePermission('reports.view')(c, next);
  });
  app.get('/api/test-dock', (c) => c.json({ tenantId: getPrincipal(c)?.tenantId }));
  app.post('/api/test-void', staff.requireStaff(), async (c) => {
    const principal = getPrincipal(c);
    if (principal?.kind !== 'staff') throw new Error('staff only');
    const wanted = (await c.req.json()) as Parameters<typeof useApproval>[2];
    const used = await dataDb.withTenant({ tenantId: principal.tenantId }, (tx) =>
      useApproval(tx, principal, wanted, new Date(clock)),
    );
    return c.json(used);
  });

  /** One browser with its own cookies. */
  function browser(emailSession?: string) {
    const jar = new Map<string, string>();
    const call = async (
      method: string,
      path: string,
      body?: unknown,
      extra: Record<string, string> = {},
    ): Promise<Answer> => {
      const id = (body as { id?: string } | undefined)?.id ?? randomUUID();
      const res = await app.request(path, {
        method,
        headers: {
          origin: ORIGIN,
          cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
          ...(method === 'GET' ? {} : { 'x-record-id': id }),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(emailSession !== undefined ? { 'x-email-session': emailSession } : {}),
          ...extra,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      for (const header of res.headers.getSetCookie()) {
        assertHostSetCookieHeader(header);
        const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
        if (value === '') jar.delete(name);
        else jar.set(name, value);
      }
      const answer = (await res.json()) as { error?: { code: string } };
      return { status: res.status, body: answer, code: answer.error?.code, headers: res.headers };
    };
    return {
      jar,
      get: (path: string) => call('GET', path),
      getInBackground: (path: string) => call('GET', path, undefined, { 'x-background': '1' }),
      post: (path: string, body?: unknown) => call('POST', path, body),
      patch: (path: string, body?: unknown) => call('PATCH', path, body),
      /** From a screen that shows this restaurant. */
      showing: (tenantId: string, method: string, path: string, body?: unknown) =>
        call(method, path, body, { 'x-restaurant': tenantId }),
      /** Counted by address, as behind Cloudflare. */
      callFrom: (address: string, method: string, path: string, body?: unknown) =>
        call(method, path, body, { 'cf-connecting-ip': address }),
      signIn: (staffId: string, pin: string) =>
        call('POST', '/api/staff-session', { staffId, pin }),
    };
  }
  return { browser };
}
type Browser = ReturnType<ReturnType<typeof setUp>['browser']>;

/** An email sign-in for this restaurant's owner; returns the browser that has it. */
function emailOwner(
  app: ReturnType<typeof setUp>,
  tenantId: string,
  accountKind: 'owner' | 'admin' = 'owner',
  sharedDevice = false,
) {
  const key = randomUUID();
  emailSessions.set(key, {
    sessionId: key,
    userId: randomUUID(),
    accountKind,
    twoFactorEnabled: false,
    twoFactorVerified: true,
    activeTenantId: tenantId,
    createdAt: new Date(clock),
    sharedDevice,
  });
  return { ...app.browser(key), signedIn: () => emailSessions.has(key) };
}

/** A new restaurant with one person per role and one shared device. */
async function restaurant(app = setUp()) {
  const tenantId = randomUUID();
  const outletId = randomUUID();
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe', 'active')`, [tenantId]),
  );
  await superuser(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Main')`, [
    tenantId,
    outletId,
  ]);
  const owner = emailOwner(app, tenantId);
  const staff = {} as Record<StaffRole, string>;
  await Promise.all(
    STAFF_ROLES.map(async (role) => {
      const id = (staff[role] = randomUUID());
      const made = await owner.post('/api/staff', {
        id,
        name: `The ${role}`,
        role,
        pin: PINS[role],
      });
      expect(made.status).toBe(201);
    }),
  );
  const addDevice = async (name: string) => {
    const till = emailOwner(app, tenantId);
    const id = randomUUID();
    const made = await till.post('/api/devices', { id, name, outletId });
    expect(made.status).toBe(201);
    return { ...till, id, billSeries: made.body.billSeries as string };
  };
  const till = await addDevice('Till');
  const signIn = async (role: StaffRole, on: Browser = till) => {
    const res = await on.signIn(staff[role], PINS[role]);
    expect(res.status).toBe(201);
    return res;
  };
  return { app, tenantId, outletId, owner, staff, till, addDevice, signIn };
}

describe('roles', () => {
  test('each role reaches exactly the addresses its rights allow', async () => {
    const { till, signIn } = await restaurant();
    for (const role of STAFF_ROLES) {
      const signedIn = await signIn(role);
      const rights = ROLE_PERMISSIONS[role];
      expect(signedIn.body.permissions).toEqual([...rights].sort());
      const wanted = [...ROLE_PERMISSIONS.owner].map((p) => [p, rights.has(p) ? 200 : 403]);
      const got = await Promise.all(
        [...ROLE_PERMISSIONS.owner].map(async (p) => [
          p,
          (await till.get(`/api/test/${p}`)).status,
        ]),
      );
      expect(got).toEqual(wanted);
    }
  });

  test('a manager runs the lower roles but cannot touch managers, owners or themselves', async () => {
    const { till, staff, signIn } = await restaurant();
    await signIn('manager');
    const person = (role: StaffRole) => ({ id: randomUUID(), name: 'New', role, pin: '3690' });
    for (const role of STAFF_ROLES) {
      const allowed = role !== 'owner' && role !== 'manager';
      expect((await till.post('/api/staff', person(role))).status).toBe(allowed ? 201 : 403);
      const change = await till.patch(`/api/staff/${staff[role]}`, { pin: '3690' });
      expect(change.status).toBe(allowed ? 200 : 403);
    }
    const promote = await till.patch(`/api/staff/${staff.waiter}`, { role: 'manager' });
    expect(promote.code).toBe('FORBIDDEN');
  });

  test('other roles cannot see or change staff and devices', async () => {
    const { till, staff, signIn } = await restaurant();
    for (const role of ['cashier', 'waiter', 'kitchen'] as const) {
      await signIn(role);
      expect((await till.get('/api/staff')).code).toBe('FORBIDDEN');
      expect((await till.get('/api/devices')).code).toBe('FORBIDDEN');
      expect((await till.patch(`/api/staff/${staff[role]}`, { role: 'owner' })).code).toBe(
        'FORBIDDEN',
      );
      expect((await till.post(`/api/devices/${till.id}/remove`)).code).toBe('FORBIDDEN');
    }
  });

  test('a new role counts at once, without signing in again', async () => {
    const { till, owner, staff, signIn } = await restaurant();
    await signIn('waiter');
    expect((await till.get('/api/test/bills.issue')).status).toBe(403);
    await owner.patch(`/api/staff/${staff.waiter}`, { role: 'cashier' });
    expect((await till.get('/api/test/bills.issue')).status).toBe(200);
  });

  test.each([
    ['demoted', `role = 'waiter'`, 'FORBIDDEN'],
    ['deactivated', 'active = false', 'PIN_REQUIRED'],
  ])('an owner %s while their own request waits changes nothing', async (_, change, code) => {
    const { till, staff, tenantId, addDevice, signIn } = await restaurant();
    const other = await addDevice('Other');
    await signIn('owner');
    const added = randomUUID();
    const requests = [
      () => till.patch(`/api/staff/${staff.owner}`, { role: 'owner', active: true, pin: '3690' }),
      () => till.post('/api/staff', { id: added, name: 'New', role: 'owner', pin: '3690' }),
      () => till.patch(`/api/devices/${other.id}`, { name: 'Mine' }),
      () => till.post(`/api/devices/${other.id}/remove`),
    ];
    // Hold the lock that changes to staff take, so all four pass their first check and then wait.
    const answers = await withClient(cluster.url('postgres', 'data'), async (c) => {
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`staff:${tenantId}`]);
      const waiting = requests.map((send) => send());
      await expect
        .poll(() => waitingLocks(c, 'advisory'), { timeout: 10_000 })
        .toBe(requests.length);
      await c.query(`UPDATE staff SET ${change} WHERE id = $1`, [staff.owner]);
      await c.query('COMMIT');
      return Promise.all(waiting);
    });
    expect(answers.map((r) => r.code)).toEqual(requests.map(() => code));
    const owners = await superuser(
      `SELECT id FROM staff WHERE tenant_id = $1 AND role = 'owner' AND active`,
      [tenantId],
    );
    expect(owners).toEqual([]);
    const [device] = await superuser('SELECT name, revoked_at FROM devices WHERE id = $1', [
      other.id,
    ]);
    expect(device).toEqual({ name: 'Other', revoked_at: null });
  });

  test('the last owner stays, also when two owners remove each other together', async () => {
    const { owner, staff } = await restaurant();
    const alone = await owner.patch(`/api/staff/${staff.owner}`, { active: false });
    expect(alone.code).toBe('LAST_OWNER');
    const second = randomUUID();
    await owner.post('/api/staff', { id: second, name: 'Two', role: 'owner', pin: '3690' });
    const both = await Promise.all([
      owner.patch(`/api/staff/${staff.owner}`, { role: 'manager' }),
      owner.patch(`/api/staff/${second}`, { active: false }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  test('adding the same person twice changes nothing', async () => {
    const { owner, till } = await restaurant();
    const person = { id: randomUUID(), name: 'Asha', role: 'waiter', pin: '3690' };
    expect((await owner.post('/api/staff', person)).status).toBe(201);
    const again = await owner.post('/api/staff', { ...person, name: 'Other', pin: '8520' });
    expect([again.status, again.body.name]).toEqual([200, 'Asha']);
    expect(again.headers.get('x-idempotent-replay')).toBe('true');
    expect((await till.signIn(person.id, '8520')).code).toBe('PIN_INCORRECT');
    expect((await till.signIn(person.id, '3690')).status).toBe(201);
  });
});

describe('how many people', () => {
  test('those who left count too, and whoever is there can still be changed', async () => {
    const { owner, staff, tenantId } = await restaurant();
    await superuser(
      `INSERT INTO staff (tenant_id, id, name, role, pin_hash, active)
       SELECT $1, gen_random_uuid(), 'Left ' || n, 'waiter', 'x', false
         FROM generate_series(1, $2::int - 1
                - (SELECT count(*)::int FROM staff WHERE tenant_id = $1)) n`,
      [tenantId, MOST_STAFF],
    );
    const person = () => ({ id: randomUUID(), name: 'New', role: 'waiter', pin: '3690' });
    const last = person();
    // Two at once for one place: only one gets it.
    const both = await Promise.all([last, person()].map((p) => owner.post('/api/staff', p)));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)?.code).toBe('STAFF_FULL');
    const [count] = await superuser('SELECT count(*)::int AS n FROM staff WHERE tenant_id = $1', [
      tenantId,
    ]);
    expect(count).toEqual({ n: MOST_STAFF });
    const added = both[0]?.status === 201 ? last : undefined;
    if (added) expect((await owner.post('/api/staff', added)).status).toBe(200);
    const change = await owner.patch(`/api/staff/${staff.waiter}`, { active: false });
    expect(change.status).toBe(200);
    expect((await owner.post('/api/staff', person())).code).toBe('STAFF_FULL');
  });
});

describe('PIN lockout', () => {
  test('a busy server after the try was counted does not ask for the PIN to be sent again', async () => {
    let full = false;
    const db: Database = {
      ...dataDb,
      withTenant: (session, work, options) =>
        // The second transaction of a PIN check, which clears the count.
        full && String(work).includes('clearTries')
          ? Promise.reject(new Error('timeout exceeded when trying to connect'))
          : dataDb.withTenant(session, work, options),
    };
    const { till, staff } = await restaurant(setUp([], db));
    full = true;
    const busy = await till.signIn(staff.waiter, PINS.waiter);
    expect([busy.status, busy.code]).toEqual([503, 'SERVICE_UNAVAILABLE']);
    // With a time to wait, pages would send it by themselves and use up the tries.
    expect(busy.headers.get('Retry-After')).toBeNull();
    full = false;
    expect((await till.signIn(staff.waiter, PINS.waiter)).status).toBe(201);
  });

  test('five wrong PINs lock, and then even the right PIN is refused', async () => {
    const { till, staff } = await restaurant();
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await till.signIn(staff.waiter, WRONG)).code);
    expect(codes).toEqual([...Array<string>(4).fill('PIN_INCORRECT'), 'PIN_LOCKED']);
    const locked = await till.signIn(staff.waiter, PINS.waiter);
    expect([locked.status, locked.code]).toEqual([429, 'PIN_LOCKED']);
    expect(locked.headers.get('retry-after')).toBe('300');
    // Nobody else is held up.
    expect((await till.signIn(staff.cashier, PINS.cashier)).status).toBe(201);
    clock += 5 * MINUTE;
    expect((await till.signIn(staff.waiter, PINS.waiter)).status).toBe(201);
  });

  test('each lock in a row is longer, and a right PIN starts again', async () => {
    const { till, staff } = await restaurant();
    const lock = async () => {
      let last;
      for (let i = 0; i < 5; i++) last = await till.signIn(staff.waiter, WRONG);
      const seconds = Number(last?.headers.get('retry-after'));
      clock += seconds * 1000;
      return seconds / 60;
    };
    expect([await lock(), await lock(), await lock(), await lock()]).toEqual([5, 15, 60, 60]);
    expect((await till.signIn(staff.waiter, PINS.waiter)).status).toBe(201);
    expect(await lock()).toBe(5);
  });

  test('tries sent together are counted before any is checked', async () => {
    const { till, staff, tenantId } = await restaurant();
    const all = await Promise.all(
      Array.from({ length: 20 }, () => till.signIn(staff.waiter, WRONG)),
    );
    expect(all.filter((r) => r.code === 'PIN_INCORRECT')).toHaveLength(4);
    expect(all.filter((r) => r.code === 'PIN_LOCKED')).toHaveLength(16);
    const rows = await superuser(`SELECT failed, locks FROM pin_attempts WHERE tenant_id = $1`, [
      tenantId,
    ]);
    expect(rows).toEqual([{ failed: 5, locks: 1 }]);
  });

  test('approvals share the count, sent together or mixed with sign-in', async () => {
    const { till, staff, signIn } = await restaurant();
    await signIn('waiter');
    const approve = (pin: string) =>
      till.post('/api/approvals', {
        id: randomUUID(),
        staffId: staff.manager,
        pin,
        action: 'bills.void',
        recordId: randomUUID(),
      });
    const all = await Promise.all([
      ...Array.from({ length: 10 }, () => approve(WRONG)),
      ...Array.from({ length: 10 }, () => till.signIn(staff.manager, WRONG)),
    ]);
    expect(all.filter((r) => r.code === 'PIN_INCORRECT')).toHaveLength(4);
    expect((await approve(PINS.manager)).code).toBe('PIN_LOCKED');
    expect((await till.signIn(staff.manager, PINS.manager)).code).toBe('PIN_LOCKED');
  });

  test('a waiter’s own PIN does not clear their guesses at the manager’s', async () => {
    const { till, staff, signIn } = await restaurant();
    for (let i = 0; i < 4; i++) await till.signIn(staff.manager, WRONG);
    await signIn('waiter');
    expect((await till.signIn(staff.manager, WRONG)).code).toBe('PIN_LOCKED');
  });

  test('PINs are never stored or logged, and easy ones are refused', async () => {
    const logs: string[] = [];
    const { till, owner, staff, signIn } = await restaurant(setUp(logs));
    await signIn('waiter');
    await till.signIn(staff.waiter, WRONG);
    const easy = await owner.patch(`/api/staff/${staff.waiter}`, { pin: '1234' });
    expect(easy.code).toBe('PIN_TOO_EASY');
    const listed = await owner.get('/api/staff');
    expect(listed.body.staff).toHaveLength(5);
    expect(JSON.stringify(listed.body)).not.toMatch(/pin|hash|v1\$/i);
    const rows = await superuser('SELECT pin_hash FROM staff WHERE id = $1', [staff.waiter]);
    expect(JSON.stringify(rows)).not.toContain(PINS.waiter);
    const written = logs.join('\n');
    expect(written).toContain('staff.pin_incorrect');
    expect(written).not.toMatch(new RegExp(`"(${PINS.waiter}|${WRONG}|1234)"|The waiter`));
  });

  test('a new PIN ends the person’s sign-ins, but not the one that changed it', async () => {
    const { till, addDevice, staff, owner, signIn } = await restaurant();
    const second = await addDevice('Second');
    await signIn('waiter');
    await signIn('waiter', second);
    const wrong = await till.post('/api/staff-session/pin', { currentPin: WRONG, newPin: '3690' });
    expect(wrong.code).toBe('PIN_INCORRECT');
    const body = { currentPin: PINS.waiter, newPin: '3690' };
    expect((await till.post('/api/staff-session/pin', body)).status).toBe(200);
    expect((await till.get('/api/staff-session')).status).toBe(200);
    expect((await second.get('/api/staff-session')).code).toBe('PIN_REQUIRED');
    expect((await second.signIn(staff.waiter, PINS.waiter)).code).toBe('PIN_INCORRECT');
    await owner.patch(`/api/staff/${staff.waiter}`, { pin: '8520' });
    expect((await till.get('/api/staff-session')).code).toBe('PIN_REQUIRED');
  });

  test('a PIN changed while the old one is being checked wins', async () => {
    const { till, staff, tenantId } = await restaurant();
    const answer = await withClient(cluster.url('postgres', 'data'), async (c) => {
      await c.query('BEGIN');
      await c.query(`UPDATE staff SET pin_hash = 'v1$new$new' WHERE id = $1`, [staff.waiter]);
      const waiting = till.signIn(staff.waiter, PINS.waiter);
      await expect.poll(() => waitingLocks(c, 'transactionid'), { timeout: 10_000 }).toBe(1);
      await c.query('COMMIT');
      return waiting;
    });
    expect(answer.code).toBe('PIN_INCORRECT');
    expect(
      await superuser('SELECT 1 FROM staff_sessions WHERE tenant_id = $1', [tenantId]),
    ).toEqual([]);
  });

  test('someone who left is signed out and cannot sign in', async () => {
    const { till, owner, staff, signIn } = await restaurant();
    await signIn('waiter');
    await owner.patch(`/api/staff/${staff.waiter}`, { active: false });
    expect((await till.get('/api/test/orders.take')).code).toBe('PIN_REQUIRED');
    expect((await till.signIn(staff.waiter, PINS.waiter)).code).toBe('PIN_INCORRECT');
    const listed = await till.get('/api/device');
    expect(listed.body.staff.map((s: { id: string }) => s.id)).not.toContain(staff.waiter);
  });
});

describe('manager approval', () => {
  test('is used once, for that action, record and amount, by the person who asked', async () => {
    const { till, staff, signIn } = await restaurant();
    await signIn('waiter');
    const recordId = randomUUID();
    const id = randomUUID();
    const ask = {
      id,
      staffId: staff.manager,
      pin: PINS.manager,
      action: 'bills.void',
      recordId,
      amountPaise: 14_000,
    };
    expect((await till.post('/api/approvals', ask)).status).toBe(201);
    // The same request again needs no new approval, and gives none for anything else.
    expect((await till.post('/api/approvals', ask)).status).toBe(200);
    const other = await till.post('/api/approvals', { ...ask, amountPaise: 99_000 });
    expect(other.code).toBe('CONFLICT');

    const wanted = { approvalId: id, action: 'bills.void', recordId, amountPaise: 14_000 };
    const spend = (change: object) => till.post('/api/test-void', { ...wanted, ...change });
    for (const change of [
      { recordId: randomUUID() },
      { action: 'payments.reverse' },
      { amountPaise: 14_001 },
      { amountPaise: undefined },
      { approvalId: randomUUID() },
    ]) {
      expect((await spend(change)).code).toBe('APPROVAL_REQUIRED');
    }
    await signIn('cashier');
    expect((await spend({})).code).toBe('APPROVAL_REQUIRED');
    await signIn('waiter');
    const twice = await Promise.all([spend({}), spend({})]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(twice.find((r) => r.status === 200)?.body).toEqual({ approvedBy: staff.manager });
  });

  test('sent twice together gives one approval and two good answers', async () => {
    const { till, staff, signIn } = await restaurant();
    await signIn('waiter');
    const ask = {
      id: randomUUID(),
      staffId: staff.manager,
      pin: PINS.manager,
      action: 'bills.void',
      recordId: randomUUID(),
    };
    const both = await Promise.all([
      till.post('/api/approvals', ask),
      till.post('/api/approvals', ask),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(both[0]?.body).toEqual(both[1]?.body);
  });

  test.each([{ active: false }, { role: 'waiter' }])(
    'ends when the approver changes to %o',
    async (change) => {
      const { till, owner, staff, signIn } = await restaurant();
      await signIn('waiter');
      const wanted = { approvalId: randomUUID(), action: 'bills.void', recordId: randomUUID() };
      const given = await till.post('/api/approvals', {
        id: wanted.approvalId,
        staffId: staff.manager,
        pin: PINS.manager,
        action: wanted.action,
        recordId: wanted.recordId,
      });
      expect(given.status).toBe(201);
      await owner.patch(`/api/staff/${staff.manager}`, change);
      expect((await till.post('/api/test-void', wanted)).code).toBe('APPROVAL_REQUIRED');
    },
  );

  test('runs out after five minutes', async () => {
    const { till, staff, signIn } = await restaurant();
    await signIn('waiter');
    const wanted = { approvalId: randomUUID(), action: 'discounts.give', recordId: randomUUID() };
    await till.post('/api/approvals', {
      id: wanted.approvalId,
      staffId: staff.owner,
      pin: PINS.owner,
      action: wanted.action,
      recordId: wanted.recordId,
    });
    clock += 4 * MINUTE;
    await till.post('/api/staff-session/touch');
    clock += MINUTE;
    expect((await till.post('/api/test-void', wanted)).code).toBe('APPROVAL_REQUIRED');
  });

  test('only managers and owners can approve', async () => {
    const { till, staff, signIn } = await restaurant();
    await signIn('waiter');
    for (const role of STAFF_ROLES) {
      for (const action of APPROVABLE) {
        const res = await till.post('/api/approvals', {
          id: randomUUID(),
          staffId: staff[role],
          pin: PINS[role],
          action,
          recordId: randomUUID(),
        });
        expect(res.status).toBe(role === 'owner' || role === 'manager' ? 201 : 403);
      }
    }
  });
});

describe('idle lock', () => {
  test('locks after 5 minutes without use, and use keeps it open', async () => {
    const { till, signIn } = await restaurant();
    await signIn('waiter');
    clock += 5 * MINUTE - 1;
    expect((await till.get('/api/test/orders.take')).status).toBe(200);
    clock += 5 * MINUTE - 1;
    expect((await till.post('/api/staff-session/touch')).status).toBe(200);
    clock += 5 * MINUTE;
    expect((await till.get('/api/test/orders.take')).code).toBe('PIN_REQUIRED');
    // It stays locked: only a PIN opens it.
    expect((await till.post('/api/staff-session/touch')).code).toBe('PIN_REQUIRED');
    await signIn('waiter');
    expect((await till.get('/api/test/orders.take')).status).toBe(200);
  });

  test('a screen asking by itself does not keep it open', async () => {
    const { till, signIn } = await restaurant();
    await signIn('waiter');
    clock += 3 * MINUTE;
    expect((await till.get('/api/staff-session')).status).toBe(200);
    expect((await till.getInBackground('/api/test/orders.take')).status).toBe(200);
    clock += 2 * MINUTE;
    expect((await till.get('/api/staff-session')).code).toBe('PIN_REQUIRED');
  });

  test('the time can be changed for each device and counts at once', async () => {
    const { till, owner, signIn } = await restaurant();
    await signIn('waiter');
    expect((await owner.patch(`/api/devices/${till.id}`, { idleLockMinutes: 30 })).status).toBe(
      200,
    );
    clock += 29 * MINUTE;
    expect((await till.get('/api/staff-session')).body.idleLockMinutes).toBe(30);
    await owner.patch(`/api/devices/${till.id}`, { idleLockMinutes: 1 });
    expect((await till.get('/api/staff-session')).code).toBe('PIN_REQUIRED');
    for (const idleLockMinutes of [0, 721, 1.5]) {
      const res = await owner.patch(`/api/devices/${till.id}`, { idleLockMinutes });
      expect(res.code).toBe('VALIDATION_FAILED');
    }
  });

  test('locking by hand and switching staff both end the sign-in on the server', async () => {
    const { till, signIn } = await restaurant();
    await signIn('manager');
    const managerCookies = new Map(till.jar);
    await signIn('waiter');
    const now = new Map(till.jar);
    for (const [k, v] of managerCookies) till.jar.set(k, v);
    expect((await till.get('/api/staff-session')).code).toBe('PIN_REQUIRED');
    for (const [k, v] of now) till.jar.set(k, v);
    expect((await till.get('/api/staff-session')).status).toBe(200);
    const lock = await till.post('/api/staff-session/lock');
    // Its answer may arrive after the next person's PIN, so it must leave the cookie alone.
    expect(lock.headers.get('set-cookie')).toBeNull();
    for (const [k, v] of now) till.jar.set(k, v);
    expect((await till.get('/api/staff-session')).code).toBe('PIN_REQUIRED');
  });
});

describe('kitchen screens', () => {
  const locked = async (till: Browser) => {
    const res = await till.get('/api/test-locked');
    return res.code ?? res.body.deviceId;
  };

  test('owners and managers mark a device and take the mark away; others cannot', async () => {
    const { till, owner, signIn } = await restaurant();
    const mark = (by: Browser, kitchenScreen: unknown) =>
      by.patch(`/api/devices/${till.id}`, { kitchenScreen });
    expect((await till.get('/api/device')).body.device.kitchenScreen).toBe(false);
    for (const role of ['cashier', 'waiter', 'kitchen'] as const) {
      await signIn(role);
      expect((await mark(till, true)).code).toBe('FORBIDDEN');
    }
    await signIn('manager');
    expect((await mark(till, true)).body.kitchenScreen).toBe(true);
    expect((await till.get('/api/staff-session')).body.kitchenScreen).toBe(true);
    expect((await owner.get('/api/devices')).body.devices[0].kitchenScreen).toBe(true);
    // Other changes leave it alone.
    expect((await owner.patch(`/api/devices/${till.id}`, { name: 'K' })).body.kitchenScreen).toBe(
      true,
    );
    expect((await mark(owner, 'yes')).code).toBe('VALIDATION_FAILED');
    expect((await mark(owner, false)).body.kitchenScreen).toBe(false);
    const logged = await superuser(
      `SELECT details FROM activity_log WHERE record_id = $1 AND action = 'device.changed'
        ORDER BY at`,
      [till.id],
    );
    expect(logged.map((l) => l.details)).toEqual([
      { kitchenScreen: true },
      { nameChanged: true },
      { kitchenScreen: false },
    ]);
  });

  test('a locked one may show its board and has no other right', async () => {
    const { till, owner, signIn } = await restaurant();
    await owner.patch(`/api/devices/${till.id}`, { kitchenScreen: true });
    // Nobody has signed in on it yet.
    expect(await locked(till)).toBe('PIN_REQUIRED');
    expect((await till.get('/api/device')).body.lockedScreen).toBe(false);
    await signIn('owner');
    for (const lock of [
      () => till.post('/api/staff-session/lock'),
      async () => void (clock += 5 * MINUTE),
      async () => void (clock += 30 * 24 * 60 * MINUTE),
    ]) {
      await signIn('owner');
      await lock();
      expect(await locked(till)).toBe(till.id);
      expect((await till.get('/api/device')).body.lockedScreen).toBe(true);
      for (const permission of ROLE_PERMISSIONS.owner) {
        expect((await till.get(`/api/test/${permission}`)).code).toBe('PIN_REQUIRED');
      }
      for (const path of ['/api/staff-session', '/api/staff', '/api/devices', '/api/test-dock']) {
        expect((await till.get(path)).code).toBe('PIN_REQUIRED');
      }
      expect((await till.post('/api/staff-session/touch')).code).toBe('PIN_REQUIRED');
    }
  });

  test('without the mark, or after it is taken away, nothing is shown', async () => {
    const { app, till, owner, signIn } = await restaurant();
    await signIn('kitchen');
    expect(await locked(till)).toBe('PIN_REQUIRED');
    await owner.patch(`/api/devices/${till.id}`, { kitchenScreen: true });
    expect(await locked(till)).toBe(till.id);
    await owner.patch(`/api/devices/${till.id}`, { kitchenScreen: false });
    expect(await locked(till)).toBe('PIN_REQUIRED');
    // A browser that is no device, and an owner on their own computer.
    expect(await locked(app.browser())).toBe('DEVICE_REQUIRED');
    expect(await locked(owner)).toBe('DEVICE_REQUIRED');
  });

  test('stopping whoever signed in last ends it, and so does removing the device', async () => {
    const { till, owner, staff, signIn } = await restaurant();
    await owner.patch(`/api/devices/${till.id}`, { kitchenScreen: true });
    await signIn('waiter');
    clock += MINUTE;
    await signIn('kitchen');
    await till.post('/api/staff-session/lock');
    await owner.patch(`/api/staff/${staff.waiter}`, { active: false });
    expect(await locked(till)).toBe(till.id);
    await owner.patch(`/api/staff/${staff.kitchen}`, { active: false });
    expect(await locked(till)).toBe('PIN_REQUIRED');
    clock += MINUTE;
    await signIn('manager');
    await till.post('/api/staff-session/lock');
    expect(await locked(till)).toBe(till.id);
    await owner.post(`/api/devices/${till.id}/remove`);
    expect(await locked(till)).toBe('DEVICE_REMOVED');
  });

  test('a new device can be marked while it is set up', async () => {
    const { app, tenantId, outletId } = await restaurant();
    const made = await emailOwner(app, tenantId).post('/api/devices', {
      id: randomUUID(),
      name: 'Kitchen',
      outletId,
      kitchenScreen: true,
    });
    expect(made.body.kitchenScreen).toBe(true);
  });
});

describe('devices', () => {
  test('a removed device stops at once, and loses an email sign-in too', async () => {
    const { app, till, owner, signIn, staff, addDevice } = await restaurant();
    const other = await addDevice('Other');
    await signIn('manager');
    await signIn('waiter', other);
    const stolen = new Map(till.jar);
    expect((await owner.post(`/api/devices/${till.id}/remove`)).status).toBe(200);
    expect((await owner.post(`/api/devices/${till.id}/remove`)).status).toBe(200);

    for (const attempt of [
      (b: Browser) => b.get('/api/test/orders.take'),
      (b: Browser) => b.get('/api/device'),
      (b: Browser) => b.signIn(staff.manager, PINS.manager),
      (b: Browser) => b.post('/api/staff-session/lock'),
      (b: Browser) => b.post('/api/staff/owner-pin', { staffId: staff.owner, pin: '3690' }),
    ]) {
      const thief = emailOwner(app, randomUUID());
      for (const [k, v] of stolen) thief.jar.set(k, v);
      expect((await attempt(thief)).code).toBe('DEVICE_REMOVED');
      expect(thief.signedIn()).toBe(false);
      expect(thief.jar.size).toBe(0);
    }
    expect((await other.get('/api/test/orders.take')).status).toBe(200);
    const listed = await owner.get('/api/devices');
    expect(listed.body.devices.map((d: { removedAt: string | null }) => !!d.removedAt)).toEqual([
      true,
      false,
    ]);
  });

  test('a removal during a PIN check wins', async () => {
    const { till, owner, staff, tenantId } = await restaurant();
    await Promise.all([
      till.signIn(staff.waiter, PINS.waiter),
      owner.post(`/api/devices/${till.id}/remove`),
    ]);
    const open = await superuser(
      'SELECT id FROM staff_sessions WHERE tenant_id = $1 AND ended_at IS NULL',
      [tenantId],
    );
    expect(open).toEqual([]);
  });

  test('each device has its own bill series, also when added together', async () => {
    const { till, owner, addDevice } = await restaurant();
    expect(till.billSeries).toBe('A');
    const more = await Promise.all(['One', 'Two', 'Three', 'Four'].map((n) => addDevice(n)));
    expect(more.map((d) => d.billSeries).sort()).toEqual(['B', 'C', 'D', 'E']);
    // A removed device's series and place are never given out again; its name is.
    await owner.post(`/api/devices/${till.id}/remove`);
    expect((await addDevice('Till')).billSeries).toBe('F');
  });

  test('the database refuses to change a series or delete a device', async () => {
    const { tenantId, till } = await restaurant();
    for (const query of [
      `UPDATE devices SET bill_series = 'Z' WHERE id = '${till.id}'`,
      `DELETE FROM devices WHERE id = '${till.id}'`,
    ]) {
      const refused = await dataDb
        .withTenant({ tenantId }, (tx) => tx.execute(query))
        .catch((e: { cause?: { code?: string } }) => e.cause?.code);
      expect(refused).toBe('42501');
    }
  });

  test('names are unique among devices in use, and can be changed', async () => {
    const { app, till, owner, tenantId, outletId, signIn } = await restaurant();
    const same = await emailOwner(app, tenantId).post('/api/devices', {
      id: randomUUID(),
      name: ' till ',
      outletId,
    });
    expect(same.code).toBe('CONFLICT');
    await signIn('manager');
    expect((await till.patch(`/api/devices/${till.id}`, { name: 'Counter' })).body.name).toBe(
      'Counter',
    );
    expect((await till.get('/api/device')).body.device.name).toBe('Counter');
    const listed = await owner.get('/api/devices');
    expect(listed.body.devices[0].lastUsedAt).toBe(new Date(START).toISOString());
    expect(JSON.stringify(listed.body)).not.toMatch(/token|hash/i);
  });

  test('setting up again is safe until the device is used, then refused', async () => {
    const { app, tenantId, outletId, staff } = await restaurant();
    const body = { id: randomUUID(), name: 'Tablet', outletId };
    const lost = emailOwner(app, tenantId);
    expect((await lost.post('/api/devices', body)).body.billSeries).toBe('B');
    const again = emailOwner(app, tenantId);
    expect((await again.post('/api/devices', body)).body.billSeries).toBe('B');
    // The first answer's cookie is worthless now.
    expect((await lost.get('/api/device')).code).toBe('DEVICE_REMOVED');
    expect((await again.signIn(staff.waiter, PINS.waiter)).status).toBe(201);
    expect((await again.post('/api/devices', body)).headers.get('x-idempotent-replay')).toBe(
      'true',
    );
    expect((await emailOwner(app, tenantId).post('/api/devices', body)).code).toBe('CONFLICT');
  });

  test('needs an owner’s email sign-in and an owner PIN', async () => {
    const { app, tenantId, outletId, till, signIn } = await restaurant();
    const body = () => ({ id: randomUUID(), name: 'New', outletId });
    expect((await app.browser().post('/api/devices', body())).code).toBe('UNAUTHORIZED');
    const admin = emailOwner(app, tenantId, 'admin');
    expect((await admin.post('/api/devices', body())).code).toBe('UNAUTHORIZED');
    expect((await admin.get('/api/staff')).code).toBe('UNAUTHORIZED');
    await signIn('owner');
    expect((await till.post('/api/devices', body())).code).toBe('CONFLICT');
    await superuser(`UPDATE staff SET active = false WHERE tenant_id = $1`, [tenantId]);
    const early = emailOwner(app, tenantId);
    expect((await early.post('/api/devices', body())).code).toBe('OWNER_PIN_REQUIRED');
    expect(early.signedIn()).toBe(true);
  });

  test('on a shared device an email sign-in gives nothing but a new owner PIN', async () => {
    const { app, till, tenantId, staff } = await restaurant();
    const device = emailOwner(app, tenantId);
    for (const [k, v] of till.jar) device.jar.set(k, v);
    expect((await device.get('/api/staff')).code).toBe('PIN_REQUIRED');
    for (let i = 0; i < 5; i++) await device.signIn(staff.owner, WRONG);
    const manager = await device.post('/api/staff/owner-pin', {
      staffId: staff.manager,
      pin: '3690',
    });
    expect(manager.code).toBe('NOT_FOUND');
    const reset = { staffId: staff.owner, pin: '3690' };
    expect((await device.post('/api/staff/owner-pin', reset)).status).toBe(200);
    expect(device.signedIn()).toBe(false);
    expect((await device.post('/api/staff/owner-pin', reset)).code).toBe('UNAUTHORIZED');
    expect((await device.signIn(staff.owner, '3690')).status).toBe(201);
  });

  test('an email sign-in forgotten on the till cannot choose the owner’s PIN', async () => {
    const { app, till, tenantId, staff } = await restaurant();
    const forgotten = emailOwner(app, tenantId);
    for (const [k, v] of till.jar) forgotten.jar.set(k, v);
    const reset = { staffId: staff.owner, pin: '3690' };
    clock += 10 * MINUTE + 1;
    expect((await forgotten.post('/api/staff/owner-pin', reset)).code).toBe('UNAUTHORIZED');
    expect((await forgotten.signIn(staff.owner, '3690')).code).toBe('PIN_INCORRECT');
    // The next person's PIN ends it for good, even while it is still new.
    const recent = emailOwner(app, tenantId);
    for (const [k, v] of till.jar) recent.jar.set(k, v);
    expect((await recent.signIn(staff.waiter, PINS.waiter)).status).toBe(201);
    expect(recent.signedIn()).toBe(false);
  });

  test('an email sign-in used on a shared device gives no rights once its cookie is gone', async () => {
    const { app, tenantId, outletId, staff } = await restaurant();
    const id = randomUUID();
    for (const ask of [
      (b: Browser) => b.get('/api/staff'),
      (b: Browser) => b.get('/api/test-dock'),
      (b: Browser) => b.patch(`/api/staff/${staff.waiter}`, { pin: '3690' }),
      (b: Browser) => b.post('/api/devices', { id, name: 'Mine', outletId }),
    ]) {
      const left = emailOwner(app, tenantId, 'owner', true);
      expect((await ask(left)).code).toBe('UNAUTHORIZED');
      expect(left.signedIn()).toBe(false);
    }
    const own = emailOwner(app, tenantId);
    expect((await own.post('/api/devices', { id, name: 'Mine', outletId })).status).toBe(201);
  });

  describe('a code on the owner’s screen', () => {
    type Place = Awaited<ReturnType<typeof restaurant>>;
    const show = async ({ owner, outletId }: Place, name: string, more = {}) => {
      const made = await owner.post('/api/device-codes', {
        id: randomUUID(),
        name,
        outletId,
        ...more,
      });
      expect(made.status).toBe(201);
      return made.body as { id: string; code: string; expiresAt: string };
    };
    const scan = (phone: Browser, code: string, id = randomUUID()) =>
      phone.post('/api/devices/join', { id, code });
    const names = async ({ owner }: Place) =>
      (await owner.get('/api/devices')).body.devices.map((d: { name: string }) => d.name);

    test('adds many phones in a row, each a device and no more, and all in the log', async () => {
      const place = await restaurant();
      const { app, tenantId, staff, owner } = place;
      const phones = [];
      for (let i = 1; i <= 6; i++) {
        const { id, code } = await show(place, `Phone ${i}`, { kitchenScreen: i === 6 });
        expect((await owner.get(`/api/device-codes/${id}`)).body.state).toBe('waiting');
        const phone = app.browser();
        const added = await scan(phone, code);
        expect(added.status).toBe(201);
        expect((await owner.get(`/api/device-codes/${id}`)).body.state).toBe('used');
        phones.push({ phone, ...(added.body as { id: string; billSeries: string }) });
      }
      // The owner stays signed in all the while.
      expect(owner.signedIn()).toBe(true);
      expect(await names(place)).toEqual(['Till', ...[1, 2, 3, 4, 5, 6].map((i) => `Phone ${i}`)]);
      expect(phones.map((p) => p.billSeries)).toEqual(['B', 'C', 'D', 'E', 'F', 'G']);

      const [first] = phones;
      if (first === undefined) throw new Error('no phone');
      for (const path of ['/api/staff', '/api/devices', '/api/staff-session', '/api/test-dock']) {
        expect((await first.phone.get(path)).code).toBe('PIN_REQUIRED');
      }
      expect((await first.phone.get('/api/outlets')).code).toBe('UNAUTHORIZED');
      expect((await first.phone.signIn(staff.waiter, PINS.waiter)).status).toBe(201);
      expect((await first.phone.get('/api/devices')).code).toBe('FORBIDDEN');

      const log = await superuser(
        `SELECT record_id, actor_kind, details FROM activity_log
         WHERE tenant_id = $1 AND action = 'device.added' AND details ? 'byCode' ORDER BY at`,
        [tenantId],
      );
      expect(log.map((l) => l.record_id)).toEqual(phones.map((p) => p.id));
      expect(log[5]).toMatchObject({
        actor_kind: 'owner',
        details: { series: 'G', kitchenScreen: true, byCode: true },
      });

      // Off the list: it stops at once. A new code brings it back as a new device.
      await owner.post(`/api/devices/${first.id}/remove`);
      expect((await first.phone.get('/api/staff-session')).code).toBe('DEVICE_REMOVED');
      const back = await show(place, 'Phone 1');
      expect((await scan(first.phone, back.code)).body.billSeries).toBe('H');
      expect((await first.phone.get('/api/device')).status).toBe(200);
    });

    test('a phone still holding a removed device’s cookie joins in one try', async () => {
      const place = await restaurant();
      await place.owner.post(`/api/devices/${place.till.id}/remove`);
      const { code } = await show(place, 'Till');
      expect((await scan(place.till, code)).status).toBe(201);
      expect((await place.till.get('/api/device')).body.device.name).toBe('Till');
    });

    test('works once, for five minutes, and only the newest', async () => {
      const place = await restaurant();
      const { app } = place;
      const once = await show(place, 'One');
      const two = await Promise.all([1, 2].map(() => scan(app.browser(), once.code)));
      expect(two.map((r) => r.code ?? 'added').sort()).toEqual(['DEVICE_CODE_ENDED', 'added']);
      expect((await scan(app.browser(), once.code)).code).toBe('DEVICE_CODE_ENDED');

      const late = await show(place, 'Late');
      expect(Date.parse(late.expiresAt)).toBe(clock + 5 * MINUTE);
      clock += 5 * MINUTE;
      expect((await scan(app.browser(), late.code)).code).toBe('DEVICE_CODE_ENDED');
      expect((await place.owner.get(`/api/device-codes/${late.id}`)).body.state).toBe('ended');

      const older = await show(place, 'Older');
      const newer = await show(place, 'Newer');
      expect((await scan(app.browser(), older.code)).code).toBe('DEVICE_CODE_ENDED');
      expect((await scan(app.browser(), newer.code)).status).toBe(201);
      expect(await names(place)).toEqual(['Till', 'One', 'Newer']);
    });

    test('the same phone may ask again when the answer got lost, until it is used', async () => {
      const place = await restaurant();
      const { app, staff } = place;
      const { code } = await show(place, 'Tablet');
      const id = randomUUID();
      const lost = app.browser();
      expect((await scan(lost, code, id)).status).toBe(201);
      const phone = app.browser();
      expect((await scan(phone, code, id)).body.billSeries).toBe('B');
      expect((await scan(phone, code, id)).headers.get('x-idempotent-replay')).toBe('true');
      expect((await lost.get('/api/device')).code).toBe('DEVICE_REMOVED');
      expect((await phone.signIn(staff.waiter, PINS.waiter)).status).toBe(201);
      expect((await scan(app.browser(), code, id)).code).toBe('CONFLICT');
      expect(await names(place)).toEqual(['Till', 'Tablet']);
    });

    test('never takes over a device that is there, and a till stays what it is', async () => {
      const place = await restaurant();
      const { app, till } = place;
      const unused = await place.addDevice('Unused');
      const { id, code } = await show(place, 'New');
      expect((await scan(app.browser(), code, unused.id)).code).toBe('CONFLICT');
      expect((await scan(till, code)).code).toBe('CONFLICT');
      expect((await unused.get('/api/device')).status).toBe(200);
      // Neither used it up.
      expect((await place.owner.get(`/api/device-codes/${id}`)).body.state).toBe('waiting');
      expect((await scan(app.browser(), code)).status).toBe(201);
    });

    test('cannot be made up, or turned into one of another restaurant', async () => {
      const app = setUp();
      const a = await restaurant(app);
      const b = await restaurant(app);
      const mine = (await show(a, 'Mine')).code.split('.');
      const theirs = (await show(b, 'Theirs')).code.split('.');
      for (const forged of [
        [theirs[0], mine[1], mine[2]],
        [theirs[0], mine[1], theirs[2]],
        [mine[0], theirs[1], mine[2]],
        [...mine, 'x'],
        mine.slice(0, 2),
        ['x'],
      ]) {
        const code = forged.join('.');
        expect((await scan(app.browser(), code)).code).toBe('DEVICE_CODE_ENDED');
      }
      expect(await names(b)).toEqual(['Till']);
      expect((await scan(app.browser(), mine.join('.'))).status).toBe(201);
      expect(await names(a)).toEqual(['Till', 'Mine']);
      expect(await names(b)).toEqual(['Till']);

      const outlet = { id: randomUUID(), name: 'Here', outletId: b.outletId };
      expect((await a.owner.post('/api/device-codes', outlet)).code).toBe('REFERENCE_INVALID');
      const { id } = await show(b, 'Theirs');
      expect((await a.owner.get(`/api/device-codes/${id}`)).code).toBe('NOT_FOUND');
    });

    test('tries are counted for each address, and for a restaurant only with real codes', async () => {
      const place = await restaurant();
      const { app } = place;
      const from = (last: number, code: string) =>
        app
          .browser()
          .callFrom(`203.0.113.${last}`, 'POST', '/api/devices/join', { id: randomUUID(), code });
      const old = await show(place, 'Old');
      const { code } = await show(place, 'New');
      for (let i = 0; i < 30; i++) expect((await from(1, 'made.up.code')).status).toBe(409);
      const refused = await from(1, code);
      expect(refused.code).toBe('RATE_LIMITED');
      expect(refused.headers.get('retry-after')).toBe('300');
      // Those tries were not this restaurant's. These are, whatever address they come from.
      for (let i = 0; i < 30; i++) {
        expect((await from(2 + (i % 3), old.code)).code).toBe('DEVICE_CODE_ENDED');
      }
      expect((await from(9, code)).code).toBe('RATE_LIMITED');
      clock += 5 * MINUTE;
      const later = await show(place, 'New');
      expect((await from(1, later.code)).status).toBe(201);
    });

    test('only an owner signed in by email makes one, and its secret is not kept', async () => {
      const place = await restaurant();
      const { app, till, tenantId, outletId, signIn } = place;
      const body = () => ({ id: randomUUID(), name: 'New', outletId });
      for (const role of STAFF_ROLES) {
        await signIn(role);
        expect((await till.post('/api/device-codes', body())).code).toBe('FORBIDDEN');
      }
      expect((await app.browser().post('/api/device-codes', body())).code).toBe('UNAUTHORIZED');
      expect(
        (await place.owner.post('/api/device-codes', { ...body(), name: ' till ' })).code,
      ).toBe('CONFLICT');
      const { code } = await show(place, 'New');
      const kept = await superuser('SELECT * FROM device_codes WHERE tenant_id = $1', [tenantId]);
      expect(JSON.stringify(kept)).not.toContain(code.split('.')[1]);

      await withClient(cluster.url('postgres', 'control'), (c) =>
        c.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [tenantId]),
      );
      expect((await scan(app.browser(), code)).code).toBe('DEVICE_CODE_ENDED');

      const early = await restaurant(app);
      await superuser(`UPDATE staff SET active = false WHERE tenant_id = $1`, [early.tenantId]);
      const refused = await early.owner.post('/api/device-codes', {
        ...body(),
        outletId: early.outletId,
      });
      expect(refused.code).toBe('OWNER_PIN_REQUIRED');
    });

    test('an email sign-in on the new phone ends', async () => {
      const place = await restaurant();
      const { code } = await show(place, 'Mine');
      const phone = emailOwner(place.app, place.tenantId);
      expect((await scan(phone, code)).status).toBe(201);
      expect(phone.signedIn()).toBe(false);
      expect((await phone.get('/api/devices')).code).toBe('PIN_REQUIRED');
    });
  });

  test('a closed restaurant’s devices stop', async () => {
    const { till, signIn, tenantId } = await restaurant();
    await signIn('waiter');
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(`UPDATE tenants SET status = 'closed' WHERE id = $1`, [tenantId]),
    );
    expect((await till.get('/api/test/orders.take')).code).toBe('FORBIDDEN');
  });
});

describe('two restaurants', () => {
  test('neither can see, change or sign in to the other', async () => {
    const app = setUp();
    const a = await restaurant(app);
    const b = await restaurant(app);
    await a.signIn('owner');
    for (const from of [a.till, a.owner]) {
      const staff = await from.get('/api/staff');
      expect(staff.body.staff.map((s: { id: string }) => s.id).sort()).toEqual(
        Object.values(a.staff).sort(),
      );
      const devices = await from.get('/api/devices');
      expect(devices.body.devices.map((d: { id: string }) => d.id)).toEqual([a.till.id]);
      const change = { name: 'Taken' };
      expect((await from.patch(`/api/staff/${b.staff.waiter}`, change)).code).toBe('NOT_FOUND');
      expect((await from.patch(`/api/devices/${b.till.id}`, change)).code).toBe('NOT_FOUND');
      expect((await from.post(`/api/devices/${b.till.id}/remove`)).code).toBe('NOT_FOUND');
      // The same steps work for their own.
      expect((await from.patch(`/api/staff/${a.staff.waiter}`, change)).status).toBe(200);
      expect((await from.patch(`/api/devices/${a.till.id}`, change)).status).toBe(200);
    }
    expect((await a.till.signIn(b.staff.waiter, PINS.waiter)).code).toBe('PIN_INCORRECT');
    const approval = await a.till.post('/api/approvals', {
      id: randomUUID(),
      staffId: b.staff.manager,
      pin: PINS.manager,
      action: 'bills.void',
      recordId: randomUUID(),
    });
    expect(approval.code).toBe('PIN_INCORRECT');
    const reset = await a.owner.post('/api/staff/owner-pin', {
      staffId: b.staff.owner,
      pin: '3690',
    });
    expect(reset.code).toBe('NOT_FOUND');
    const elsewhere = await emailOwner(app, a.tenantId).post('/api/devices', {
      id: randomUUID(),
      name: 'New',
      outletId: b.outletId,
    });
    expect(elsewhere.code).toBe('REFERENCE_INVALID');
    expect((await b.till.get('/api/device')).body.device.name).toBe('Till');
  });

  test('a screen that shows one cannot save in the other', async () => {
    const app = setUp();
    const [a, b] = [await restaurant(app), await restaurant(app)];
    await b.signIn('owner');
    const person = () => ({ id: randomUUID(), name: 'New', role: 'waiter', pin: '3690' });
    // The browser is signed in to `b`, by email or as its device, and this window still shows `a`.
    for (const from of [b.owner, b.till]) {
      const refused = await from.showing(a.tenantId, 'POST', '/api/staff', person());
      expect(refused).toMatchObject({ status: 409, code: 'OTHER_RESTAURANT' });
      expect(refused.body.error.message).toMatch(/^Nothing was saved: another window/);
      const own = await from.showing(b.tenantId.toUpperCase(), 'POST', '/api/staff', person());
      expect(own.status).toBe(201);
    }
    const device = { id: randomUUID(), name: 'Second till', outletId: b.outletId };
    const setUpHere = emailOwner(app, b.tenantId);
    expect((await setUpHere.showing(a.tenantId, 'POST', '/api/devices', device)).code).toBe(
      'OTHER_RESTAURANT',
    );
    expect((await setUpHere.showing(b.tenantId, 'POST', '/api/devices', device)).status).toBe(201);
    for (const { tenantId, more } of [
      { tenantId: a.tenantId, more: 0 },
      { tenantId: b.tenantId, more: 2 },
    ]) {
      const rows = await superuser('SELECT id FROM staff WHERE tenant_id = $1', [tenantId]);
      expect(rows).toHaveLength(STAFF_ROLES.length + more);
    }
    // It never opens anything: the restaurant still comes from the sign-in.
    const nobody = app.browser();
    expect((await nobody.showing(a.tenantId, 'GET', '/api/staff')).code).toBe('UNAUTHORIZED');
  });

  test('a cookie cannot be pointed at another restaurant or mixed between devices', async () => {
    const app = setUp();
    const a = await restaurant(app);
    const b = await restaurant(app);
    await a.signIn('owner');
    await b.signIn('owner');
    const name = '__Host-flicker.device';
    const real = a.till.jar.get(name) ?? '';
    const forged = app.browser();
    forged.jar.set(name, real.replace(a.tenantId, b.tenantId).replace(a.till.id, b.till.id));
    expect((await forged.get('/api/device')).code).toBe('DEVICE_REQUIRED');
    forged.jar.set(name, real);
    expect((await forged.get('/api/device')).status).toBe(200);
    forged.jar.set('__Host-flicker.staff', b.till.jar.get('__Host-flicker.staff') ?? '');
    expect((await forged.get('/api/staff-session')).code).toBe('PIN_REQUIRED');
    // A sign-in from another device of the same restaurant is refused too.
    const second = await a.addDevice('Second');
    second.jar.set('__Host-flicker.staff', a.till.jar.get('__Host-flicker.staff') ?? '');
    expect((await second.get('/api/staff-session')).code).toBe('PIN_REQUIRED');
  });

  test('an owner sees only their own outlets, and nobody on a shared device does', async () => {
    const app = setUp();
    const a = await restaurant(app);
    const b = await restaurant(app);
    for (const r of [a, b]) {
      const found = await r.owner.get('/api/outlets');
      expect(found.body).toEqual({ outlets: [{ id: r.outletId, name: 'Main' }] });
    }
    await a.signIn('owner');
    expect((await a.till.get('/api/outlets')).code).toBe('UNAUTHORIZED');
    expect((await app.browser().get('/api/outlets')).code).toBe('UNAUTHORIZED');
  });

  test('a dock gets the restaurant of whoever is signed in, and checks rights', async () => {
    const { till, owner, tenantId, signIn } = await restaurant();
    expect((await owner.get('/api/test-dock')).body).toEqual({ tenantId });
    await signIn('manager');
    expect((await till.get('/api/test-dock')).body).toEqual({ tenantId });
    await signIn('waiter');
    expect((await till.get('/api/test-dock')).code).toBe('FORBIDDEN');
  });
});
