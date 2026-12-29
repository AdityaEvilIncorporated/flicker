import { randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { defineDock, type DockDefinition } from '@flicker/dock-sdk';
import { AppError, createLogger } from '@flicker/station';
import { createAuthService, createTestEmailAdapter, type AuthService } from '@flicker/station/auth';
import { createLiveHub } from '@flicker/station/live';
import {
  cleanupTenantVisits,
  codesForPlaces,
  createDinerService,
  createVisitCleanup,
  replaceCode,
  type DinerLimits,
} from '@flicker/station/public';
import { createStaffService, getPrincipal, requirePermission } from '@flicker/station/staff';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createApp } from './app';
import { createFaultWatch } from './health';
import { createApiOffline } from './offline';
import { startApi } from './start';

vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases();
const ORIGIN = 'https://order.flicker.example.com';
const SECRET = 'unit-test-placeholder-only-value-not-real';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let controlDb: Database;
let dataDb: Database;
let jobsDataDb: Database;
let auth: AuthService;
const emailAdapter = createTestEmailAdapter();
const logs: string[] = [];
const logger = createLogger({ write: (line) => logs.push(line) });

const superuser = <T extends Record<string, unknown> = Record<string, unknown>>(
  name: 'control' | 'data',
  text: string,
  values: unknown[] = [],
) => withClient(cluster.url('postgres', name), (c) => c.query<T>(text, values));

const sample: DockDefinition = defineDock({
  manifest: {
    id: 'sample',
    number: 9010,
    name: 'Sample Visits',
    screens: [],
    tables: [],
    capabilities: { provides: [], requires: [] },
    requiresDocks: [],
    events: { sends: [], consumes: [] },
    settings: {},
    setupQuestions: [],
    offline: { mode: 'none', qrSupported: true },
    behaviour: { alone: 'Works.', whenOff: 'Shows old records.' },
  },
  registerRoutes(app, deps) {
    app.post('/places/:id/code', requirePermission('docks.manage'), async (c) => {
      const session = deps.getSession(c);
      const placeId = c.req.param('id');
      return c.json(
        await deps.dataDb.withTenant(session, async (tx) => {
          const [code] = await codesForPlaces(tx, session, [placeId]);
          return code;
        }),
      );
    });
    app.post('/places/:id/replace/:codeId', requirePermission('docks.manage'), async (c) => {
      const actor = getPrincipal(c);
      if (actor === undefined) throw new AppError('UNAUTHORIZED');
      const { id: placeId, codeId } = c.req.param();
      return c.json(
        await deps.dataDb.withTenant(actor, (tx) => replaceCode(tx, actor, { placeId, codeId })),
      );
    });
  },
  openItems: async () => [],
});

beforeAll(() => {
  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'));
  jobsDataDb = openDatabase(cluster.url('flicker_jobs', 'data'), { max: 1 });
  auth = createAuthService({
    authDatabaseUrl: cluster.url('flicker_auth', 'control'),
    dataDb,
    secret: SECRET,
    baseUrl: ORIGIN,
    trustedOrigins: [ORIGIN],
    emailAdapter,
    logger,
  });
});

afterAll(async () => {
  await Promise.allSettled([controlDb.close(), dataDb.close(), jobsDataDb.close(), auth.close()]);
});

async function seedTenant(status: 'active' | 'closed' = 'active') {
  const tenantId = randomUUID();
  await superuser('control', `INSERT INTO tenants (id, name, status) VALUES ($1, $2, $3)`, [
    tenantId,
    `Cafe ${tenantId.slice(0, 4)}`,
    status,
  ]);
  const session = { tenantId };
  const place = async (placeId: string = randomUUID()) => {
    const [row] = await dataDb.withTenant(session, (tx) => codesForPlaces(tx, session, [placeId]));
    if (row === undefined) throw new Error('Expected code');
    return row;
  };
  return { tenantId, session, place };
}

async function seedVisit(
  tenantId: string,
  placeId: string,
  codeId: string,
  opts: { startedAt: Date; expiresAt: Date; endedAt?: Date | null },
) {
  const id = randomUUID();
  await superuser(
    'data',
    `INSERT INTO diner_visits (tenant_id, id, code_id, place_id, token_hash, started_at, expires_at, ended_at)
     VALUES ($1, $2, $3, $4, 'hash', $5, $6, $7)`,
    [tenantId, id, codeId, placeId, opts.startedAt, opts.expiresAt, opts.endedAt ?? null],
  );
  return id;
}

async function visitIds(tenantId: string): Promise<string[]> {
  const { rows } = await superuser<{ id: string }>(
    'data',
    `SELECT id FROM diner_visits WHERE tenant_id = $1`,
    [tenantId],
  );
  return rows.map((r) => r.id);
}

async function visitCount(tenantId: string, codeId?: string): Promise<number> {
  const { rows } =
    codeId === undefined
      ? await superuser<{ n: number }>(
          'data',
          `SELECT count(*)::int AS n FROM diner_visits WHERE tenant_id = $1`,
          [tenantId],
        )
      : await superuser<{ n: number }>(
          'data',
          `SELECT count(*)::int AS n FROM diner_visits WHERE tenant_id = $1 AND code_id = $2`,
          [tenantId, codeId],
        );
  return rows[0]?.n ?? 0;
}

function makeApp(more: { limits?: Partial<DinerLimits>; now?: () => number } = {}) {
  const databases = { control: controlDb, data: dataDb };
  const live = createLiveHub();
  const docks = [sample];
  const staff = createStaffService({ databases, auth, secret: SECRET });
  const faults = createFaultWatch(logger);
  return createApp({
    databases,
    auth,
    staff,
    faults,
    offline: createApiOffline({ databases, auth, secret: SECRET, docks, kinds: [] }),
    diners: createDinerService({
      databases,
      secret: SECRET,
      ...(more.limits !== undefined ? { limits: more.limits } : {}),
      ...(more.now !== undefined ? { now: more.now } : {}),
    }),
    docks,
    live,
    allowedOrigins: [ORIGIN],
    logger,
    ...(more.now !== undefined ? { rateLimit: { now: more.now } } : {}),
  });
}

function sendVisit(
  app: ReturnType<typeof makeApp>,
  address: string,
  code: string,
  extraHeaders: Record<string, string> = {},
) {
  return app.request('/api/visits', {
    method: 'POST',
    headers: {
      origin: ORIGIN,
      'cf-connecting-ip': address,
      'content-type': 'application/json',
      'x-record-id': randomUUID(),
      ...extraHeaders,
    },
    body: JSON.stringify({ code }),
  });
}

async function repeat(
  n: number,
  work: (i: number) => Response | Promise<Response>,
): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < n; i++) {
    const res = await work(i);
    await res.body?.cancel();
    statuses.push(res.status);
  }
  return statuses;
}

const countStatus = (statuses: readonly number[], status: number) =>
  statuses.filter((s) => s === status).length;

async function inBatches<T>(
  total: number,
  concurrency: number,
  work: (i: number) => Promise<T>,
): Promise<T[]> {
  const out: T[] = [];
  for (let start = 0; start < total; start += concurrency) {
    const size = Math.min(concurrency, total - start);
    out.push(...(await Promise.all(Array.from({ length: size }, (_, k) => work(start + k)))));
  }
  return out;
}

describe('retention clean-up for ended visits', () => {
  test('flicker_app cannot delete visits, and flicker_jobs only deletes its active tenant rows', async () => {
    const nowMs = Date.now();
    const oldEndedAt = new Date(nowMs - 8 * DAY);
    const oldStartedAt = new Date(nowMs - 9 * DAY);
    const oldExpiredAt = new Date(nowMs - 8 * DAY);
    const [a, b] = [await seedTenant(), await seedTenant()];
    const [placeA, placeB] = [await a.place(), await b.place()];
    const idA = await seedVisit(a.tenantId, placeA.placeId, placeA.id, {
      startedAt: oldStartedAt,
      expiresAt: oldExpiredAt,
      endedAt: oldEndedAt,
    });
    const idB = await seedVisit(b.tenantId, placeB.placeId, placeB.id, {
      startedAt: oldStartedAt,
      expiresAt: oldExpiredAt,
      endedAt: oldEndedAt,
    });

    // API role has no DELETE privilege at all.
    await expect(
      withClient(cluster.url('flicker_app', 'data'), async (c) => {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.tenantId]);
        try {
          await c.query(`DELETE FROM diner_visits WHERE id = $1`, [idA]);
        } finally {
          await c.query('ROLLBACK');
        }
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // Jobs role with empty tenant sees and deletes zero rows.
    const emptyDeleted = await withClient(cluster.url('flicker_jobs', 'data'), async (c) => {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant_id', '', true)`);
      const res = await c.query(`DELETE FROM diner_visits WHERE id = ANY ($1::uuid[])`, [
        [idA, idB],
      ]);
      await c.query('COMMIT');
      return res.rowCount ?? 0;
    });
    expect(emptyDeleted).toBe(0);

    // Jobs role scoped to tenant A deletes only tenant A's row, never tenant B's.
    const aDeleted = await withClient(cluster.url('flicker_jobs', 'data'), async (c) => {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.tenantId]);
      const res = await c.query(`DELETE FROM diner_visits WHERE id = ANY ($1::uuid[])`, [
        [idA, idB],
      ]);
      await c.query('COMMIT');
      return res.rowCount ?? 0;
    });
    expect(aDeleted).toBe(1);
    expect(await visitIds(a.tenantId)).toEqual([]);
    expect(await visitIds(b.tenantId)).toEqual([idB]);

    // No table in flicker_data (including docks) may declare a foreign key referencing diner_visits.
    const { rows: fkRows } = await superuser<{ conname: string; relname: string }>(
      'data',
      `SELECT c.conname, cls.relname
         FROM pg_constraint c
         JOIN pg_class cls ON cls.oid = c.conrelid
        WHERE c.contype = 'f'
          AND c.confrelid = 'diner_visits'::regclass`,
    );
    expect(fkRows).toEqual([]);
  });

  test('removes old ended and expired visits in batches, keeps recent and active, handles closed tenants, and logs safely', async () => {
    const nowMs = Date.now();
    const cutoff = new Date(nowMs - 7 * DAY);
    const active = await seedTenant('active');
    const closed = await seedTenant('closed');
    const placeA = await active.place();
    const placeC = await closed.place();

    const oldEnded = await seedVisit(active.tenantId, placeA.placeId, placeA.id, {
      startedAt: new Date(nowMs - 9 * DAY),
      expiresAt: new Date(nowMs - 8 * DAY),
      endedAt: new Date(nowMs - 8 * DAY),
    });
    const oldExpired = await seedVisit(active.tenantId, placeA.placeId, placeA.id, {
      startedAt: new Date(nowMs - 9 * DAY),
      expiresAt: new Date(nowMs - 8 * DAY),
      endedAt: null,
    });
    const recentEnded = await seedVisit(active.tenantId, placeA.placeId, placeA.id, {
      startedAt: new Date(nowMs - 7 * DAY),
      expiresAt: new Date(nowMs - 6 * DAY),
      endedAt: new Date(nowMs - 6 * DAY),
    });
    const liveVisit = await seedVisit(active.tenantId, placeA.placeId, placeA.id, {
      startedAt: new Date(nowMs - HOUR),
      expiresAt: new Date(nowMs + 11 * HOUR),
      endedAt: null,
    });
    const closedOld = await seedVisit(closed.tenantId, placeC.placeId, placeC.id, {
      startedAt: new Date(nowMs - 9 * DAY),
      expiresAt: new Date(nowMs - 8 * DAY),
      endedAt: new Date(nowMs - 8 * DAY),
    });

    // Bounded batch cap removes only 1 row when batchSize=1 and maxBatches=1.
    const firstPass = await cleanupTenantVisits(jobsDataDb, active.session, {
      cutoff,
      batchSize: 1,
      maxBatches: 1,
    });
    expect(firstPass).toBe(1);
    expect(await visitCount(active.tenantId)).toBe(3);

    const localLogs: string[] = [];
    const cleanup = createVisitCleanup({
      dataDb: jobsDataDb,
      listTenants: async () => [active.tenantId, closed.tenantId],
      logger: createLogger({ write: (line) => localLogs.push(line) }),
      batchSize: 1,
      maxBatchesPerTenant: 5,
      now: () => nowMs,
    });
    expect(await cleanup.runOnce()).toBe(2);

    const remainingActive = await visitIds(active.tenantId);
    expect(remainingActive.sort()).toEqual([recentEnded, liveVisit].sort());
    expect(remainingActive).not.toContain(oldEnded);
    expect(remainingActive).not.toContain(oldExpired);
    expect(await visitIds(closed.tenantId)).not.toContain(closedOld);

    // Public code remains untouched after visits are deleted.
    expect(await dataDb.findPublicPlace(placeA.code)).toEqual({
      tenantId: active.tenantId,
      placeId: placeA.placeId,
      codeId: placeA.id,
    });

    const logText = localLogs.join('\n');
    expect(logText).toContain('visits.cleanup_done');
    expect(logText).toContain('"deleted":2');
    expect(logText).not.toContain(active.tenantId);
    expect(logText).not.toContain(closed.tenantId);
    expect(logText).not.toContain(oldEnded);
    expect(logText).not.toContain(placeA.code);
  });
});

describe('limits on new visits', () => {
  test('enforces minute, hour, and day caps per address and total without letting rejected IPs burn shared counts', async () => {
    let clock = Date.now();
    const app = makeApp({
      now: () => clock,
      limits: {
        startsAtPlace: 6, // 2/min per IP
        startsAtPlacePerHour: 9, // 3/hr per IP
        startsAtPlacePerDay: 12, // 4/day per IP
        startsPerRestaurantPerDay: 30, // 10/day per IP
        startsFromAddress: 100,
        startsFromAddressPerDay: 100,
      },
    });
    const a = await seedTenant();
    const place = await a.place();

    // Minute 1: IP1 gets 2, then 5 rejections do not consume shared total.
    expect(countStatus(await repeat(7, () => sendVisit(app, '198.18.10.1', place.code)), 201)).toBe(
      2,
    );
    // Two more IPs still get 2 each in Minute 1 (shared total = 6).
    expect(countStatus(await repeat(3, () => sendVisit(app, '198.18.10.2', place.code)), 201)).toBe(
      2,
    );
    expect(countStatus(await repeat(3, () => sendVisit(app, '198.18.10.3', place.code)), 201)).toBe(
      2,
    );

    // Minute 2: IP1 gets 1 more (hits 3/hr share); 5 more rejections must NOT touch minute total.
    clock += MINUTE;
    expect(countStatus(await repeat(6, () => sendVisit(app, '198.18.10.1', place.code)), 201)).toBe(
      1,
    );
    // IP2 gets 1 more (3/hr share), IP3 gets 1 more (3/hr share) -> total 9/hr reached.
    expect(countStatus(await repeat(2, () => sendVisit(app, '198.18.10.2', place.code)), 201)).toBe(
      1,
    );
    expect(countStatus(await repeat(2, () => sendVisit(app, '198.18.10.3', place.code)), 201)).toBe(
      1,
    );
    // IP4 is stopped by the 9/hr shared total even with a fresh IP.
    expect((await sendVisit(app, '198.18.10.4', place.code)).status).toBe(429);

    // Hour 2: IP1 gets 1 more (hits 4/day share), IP2 gets 1 more, IP3 gets 1 more -> 12/day total.
    clock += HOUR;
    expect(countStatus(await repeat(3, () => sendVisit(app, '198.18.10.1', place.code)), 201)).toBe(
      1,
    );
    expect(countStatus(await repeat(3, () => sendVisit(app, '198.18.10.2', place.code)), 201)).toBe(
      1,
    );
    expect(countStatus(await repeat(3, () => sendVisit(app, '198.18.10.3', place.code)), 201)).toBe(
      1,
    );
    expect((await sendVisit(app, '198.18.10.5', place.code)).status).toBe(429);
    expect(await visitCount(a.tenantId, place.id)).toBe(12);
  });

  test('floods against a capped leaked code do not burn wider windows or the restaurant daily cap', async () => {
    let clock = Date.now();
    const app = makeApp({
      now: () => clock,
      limits: {
        startsAtPlace: 3, // 1/min per IP
        startsAtPlacePerHour: 6, // 2/hr per IP
        startsAtPlacePerDay: 9, // 3/day per IP
        startsPerRestaurantPerDay: 12, // 4/day per IP across restaurant
        startsFromAddress: 100,
        startsFromAddressPerDay: 100,
      },
    });
    const a = await seedTenant();
    const leaked = await a.place();
    const healthy = await a.place();

    // Fill leaked code's minute cap (3), then hammer it with 6 more fresh IPs in the same minute.
    expect(
      countStatus(await repeat(3, (i) => sendVisit(app, `198.18.50.${i + 1}`, leaked.code)), 201),
    ).toBe(3);
    expect(
      countStatus(await repeat(6, (i) => sendVisit(app, `198.18.50.${i + 10}`, leaked.code)), 429),
    ).toBe(6);

    // Next minute: leaked code still has its remaining 3/hr capacity (not burned by minute rejects).
    clock += MINUTE;
    expect(
      countStatus(await repeat(3, (i) => sendVisit(app, `198.18.51.${i + 1}`, leaked.code)), 201),
    ).toBe(3);

    // Next hour: fill remaining 3/day on leaked code, then hammer it with 10 more fresh IPs.
    clock += HOUR;
    expect(
      countStatus(await repeat(3, (i) => sendVisit(app, `198.18.52.${i + 1}`, leaked.code)), 201),
    ).toBe(3);
    expect(
      countStatus(await repeat(10, (i) => sendVisit(app, `198.18.53.${i + 1}`, leaked.code)), 429),
    ).toBe(10);

    // Healthy table in the same restaurant still has all 3 remaining visits (12 - 9 = 3).
    expect(
      countStatus(await repeat(3, (i) => sendVisit(app, `198.18.54.${i + 1}`, healthy.code)), 201),
    ).toBe(3);
    expect((await sendVisit(app, '198.18.54.9', healthy.code)).status).toBe(429);
    expect(await visitCount(a.tenantId)).toBe(12);
  });

  test('leaked codes that used up the restaurant day give it back once they are replaced', async () => {
    const limits: Partial<DinerLimits> = {
      startsAtPlace: 30,
      startsAtPlacePerHour: 30,
      startsAtPlacePerDay: 3, // 1/day per IP
      startsPerRestaurantPerDay: 6, // 2/day per IP across all codes
    };
    const nowMs = Date.now();
    const app = makeApp({ now: () => nowMs, limits });
    const [a, other] = [await seedTenant(), await seedTenant()];
    const [one, two, healthy] = [await a.place(), await a.place(), await a.place()];
    const elsewhere = await other.place();
    const actor = { kind: 'owner', role: 'owner', tenantId: a.tenantId, userId: randomUUID() };
    const replace = (old: { placeId: string; id: string }) =>
      dataDb.withTenant(a.session, (tx) =>
        replaceCode(tx, actor as Parameters<typeof replaceCode>[1], {
          placeId: old.placeId,
          codeId: old.id,
        }),
      );
    const from = (block: number, code: string) =>
      repeat(3, (i) => sendVisit(app, `198.18.${block}.${i + 1}`, code));

    expect(await from(20, one.code)).toEqual([201, 201, 201]);
    expect((await sendVisit(app, '198.18.20.9', one.code)).status).toBe(429);
    expect(await from(21, two.code)).toEqual([201, 201, 201]);
    // The whole restaurant is full, also after a restart. Another restaurant is not.
    expect((await sendVisit(app, '198.18.22.1', healthy.code)).status).toBe(429);
    const restarted = makeApp({ now: () => nowMs, limits });
    expect((await sendVisit(restarted, '198.18.22.2', healthy.code)).status).toBe(429);
    expect((await sendVisit(app, '198.18.22.1', elsewhere.code)).status).toBe(201);

    const newOne = await replace(one);
    expect((await sendVisit(app, '198.18.23.1', one.code)).status).toBe(404);
    expect((await sendVisit(app, '198.18.23.2', healthy.code)).status).toBe(201);
    expect((await sendVisit(app, '198.18.23.3', newOne.code)).status).toBe(201);
    expect((await sendVisit(app, '198.18.23.4', newOne.code)).status).toBe(201);
    // Three visits of the other leaked code still count, with the three just opened.
    expect((await sendVisit(app, '198.18.23.5', healthy.code)).status).toBe(429);
    await replace(two);
    expect((await sendVisit(app, '198.18.23.6', healthy.code)).status).toBe(201);
  });

  test('Postgres daily backstop survives a server restart (fresh in-memory counters)', async () => {
    const nowMs = Date.now();
    const limits: Partial<DinerLimits> = {
      startsAtPlace: 30,
      startsAtPlacePerHour: 30,
      startsAtPlacePerDay: 3, // 1/day per IP
      startsPerRestaurantPerDay: 30,
      startsFromAddress: 100,
      startsFromAddressPerDay: 100,
    };
    const app1 = makeApp({ now: () => nowMs, limits });
    const a = await seedTenant();
    const place = await a.place();

    expect((await sendVisit(app1, '198.18.30.1', place.code)).status).toBe(201);
    expect((await sendVisit(app1, '198.18.30.2', place.code)).status).toBe(201);
    expect((await sendVisit(app1, '198.18.30.3', place.code)).status).toBe(201);

    // Brand-new app instance simulates restart with empty in-memory buckets.
    const app2 = makeApp({ now: () => nowMs + 1_000, limits });
    const refused = await sendVisit(app2, '198.18.30.4', place.code);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await visitCount(a.tenantId, place.id)).toBe(3);
  });

  test('re-scanning with an open visit cookie adds no row and spends no per-code quota, and IPv6 /64 shares one bucket', async () => {
    const nowMs = Date.now();
    const app = makeApp({
      now: () => nowMs,
      limits: {
        startsAtPlace: 6, // 2/min per IP
        startsAtPlacePerHour: 6,
        startsAtPlacePerDay: 6,
        startsPerRestaurantPerDay: 12,
        startsFromAddress: 100,
        startsFromAddressPerDay: 100,
      },
    });
    const a = await seedTenant();
    const place = await a.place();

    const first = await sendVisit(app, '2001:db8:abcd:1::1', place.code);
    expect(first.status).toBe(201);
    const cookie = first.headers.getSetCookie()[0]?.split(';', 1)[0] ?? '';
    expect(
      await repeat(5, () => sendVisit(app, '2001:db8:abcd:1::1', place.code, { cookie })),
    ).toEqual([200, 200, 200, 200, 200]);

    // A second address in the same /64 shares the IP bucket: only 1 more new visit allowed.
    expect((await sendVisit(app, '2001:db8:abcd:1::99', place.code)).status).toBe(201);
    expect((await sendVisit(app, '2001:db8:abcd:1::ff', place.code)).status).toBe(429);
    expect(await visitCount(a.tenantId, place.id)).toBe(2);
  });
});

describe('HTTP flood tests against the running test API server', () => {
  test('stops single-IP, spoofed-header, and multi-IP floods while full restaurant shared Wi-Fi succeeds, and runs visit clean-up', async () => {
    const a = await seedTenant();
    const leaked = await a.place();
    const counter = await a.place();
    const tables = await Promise.all(Array.from({ length: 40 }, () => a.place()));
    const oldVisit = await seedVisit(a.tenantId, counter.placeId, counter.id, {
      startedAt: new Date(Date.now() - 9 * DAY),
      expiresAt: new Date(Date.now() - 8 * DAY),
      endedAt: new Date(Date.now() - 8 * DAY),
    });

    const api = await startApi({
      urls: {
        control: cluster.url('flicker_app', 'control'),
        data: cluster.url('flicker_app', 'data'),
        auth: cluster.url('flicker_auth', 'control'),
        jobs: cluster.url('flicker_jobs', 'control'),
        jobsData: cluster.url('flicker_jobs', 'data'),
      },
      secret: SECRET,
      baseUrl: ORIGIN,
      allowedOrigins: [ORIGIN],
      emailAdapter,
      logger,
      port: 0,
      docks: [sample],
      visitCleanup: { initialDelayMs: 50, intervalMs: 60_000 },
    });

    const base = `http://127.0.0.1:${api.port}`;
    const postVisit = async (ip: string, code: string, extra: Record<string, string> = {}) => {
      const res = await fetch(`${base}/api/visits`, {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'cf-connecting-ip': ip,
          'content-type': 'application/json',
          'x-record-id': randomUUID(),
          ...extra,
        },
        body: JSON.stringify({ code }),
      });
      await res.body?.cancel();
      return res.status;
    };
    const getPublic = async (ip: string, code: string) => {
      const res = await fetch(`${base}/api/public/${code}`, {
        headers: { 'cf-connecting-ip': ip },
      });
      await res.body?.cancel();
      return res.status;
    };

    try {
      // Flood 1: 400 rapid POST /api/visits from 1 IP on one leaked code -> capped at 250.
      const singleFlood = await inBatches(400, 20, () => postVisit('198.18.40.1', leaked.code));
      expect(countStatus(singleFlood, 201)).toBe(250);
      expect(countStatus(singleFlood, 429)).toBe(150);
      expect(countStatus(singleFlood, 500)).toBe(0);

      // Flood 2: 300 requests from 1 cf-connecting-ip with 300 spoofed x-forwarded-for values.
      const spoofedPlace = await a.place();
      const spoofedFlood = await inBatches(300, 20, (i) =>
        postVisit('198.18.41.1', spoofedPlace.code, {
          'x-forwarded-for': `203.0.113.${(i % 250) + 1}`,
        }),
      );
      expect(countStatus(spoofedFlood, 201)).toBe(250);
      expect(countStatus(spoofedFlood, 429)).toBe(50);
      expect(await visitCount(a.tenantId, spoofedPlace.id)).toBe(250);

      // Flood 3: 10 distinct IPs x 100 requests = 1,000 requests on leaked code (250 already used
      // above, so only 500 more pass before the 750/min code total stops the remaining 500).
      const multiFlood = await inBatches(1_000, 20, (i) =>
        postVisit(`198.18.42.${(i % 10) + 1}`, leaked.code),
      );
      expect(countStatus(multiFlood, 201)).toBe(500);
      expect(countStatus(multiFlood, 429)).toBe(500);
      expect(await visitCount(a.tenantId, leaked.id)).toBe(750);

      // Legitimate traffic A: 40 tables x 5 phones = 200 phones on one restaurant Wi-Fi IP.
      const wifiIp = '203.0.113.50';
      const tableStatuses = await inBatches(tables.length * 5, 20, async (i) => {
        const code = tables[Math.floor(i / 5)]?.code ?? '';
        return [await getPublic(wifiIp, code), await postVisit(wifiIp, code)] as const;
      });
      expect(
        countStatus(
          tableStatuses.map((pair) => pair[0]),
          200,
        ),
      ).toBe(200);
      expect(
        countStatus(
          tableStatuses.map((pair) => pair[1]),
          201,
        ),
      ).toBe(200);

      // Legitimate traffic B: 200 diners scanning one shared counter code from one Wi-Fi IP.
      const counterWifiIp = '203.0.113.51';
      const counterStatuses = await inBatches(200, 20, () =>
        postVisit(counterWifiIp, counter.code),
      );
      expect(countStatus(counterStatuses, 201)).toBe(200);

      // Background cleanup started by startApi removes the 8-day-old ended visit.
      await vi.waitFor(async () => {
        expect(await visitIds(a.tenantId)).not.toContain(oldVisit);
      });
    } finally {
      expect(await api.stop()).toBe(true);
    }
  });
});
