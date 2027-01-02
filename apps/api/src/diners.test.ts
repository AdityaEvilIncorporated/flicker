import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { data, openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { asRead, defineDock, type DockDefinition } from '@flicker/dock-sdk';
import { AppError, createLogger } from '@flicker/station';
import {
  assertHostSetCookieHeader,
  createAuthService,
  createTestEmailAdapter,
  type AuthService,
} from '@flicker/station/auth';
import { createLiveHub } from '@flicker/station/live';
import {
  codesForPlaces,
  confirmVisit,
  createDinerService,
  endVisits,
  replaceCode,
  retireCode,
  type DinerLimits,
} from '@flicker/station/public';
import { createStaffService, getPrincipal, requirePermission } from '@flicker/station/staff';
import { and, eq } from 'drizzle-orm';
import { getCookie } from 'hono/cookie';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createApp } from './app';
import { createFaultWatch } from './health';
import { createApiOffline } from './offline';

vi.setConfig({ testTimeout: 30_000 });

const cluster = testDatabases();
const ORIGIN = 'https://order.flicker.example.com';
const SECRET = 'unit-test-placeholder-only-value-not-real';
const HOUR = 60 * 60 * 1000;

let controlDb: Database;
let dataDb: Database;
let auth: AuthService;
const emailAdapter = createTestEmailAdapter();
const logs: string[] = [];
const logger = createLogger({ write: (line) => logs.push(line) });

const superuser = (name: 'control' | 'data', text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', name), (c) => c.query(text, values));

/** A dock that uses everything offered here. Places are any id; names are its own business. */
function sampleDock(id: string, number: number): DockDefinition {
  return defineDock({
    manifest: {
      id,
      number,
      name: `Sample ${number}`,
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
      app.get('/orders', (c) => c.json({ for: 'staff' }));
      app.post(
        '/orders/search',
        asRead((c) => c.json({ for: 'staff' })),
      );
      app.all('/anything/:id', (c) => c.json({ for: 'staff' }));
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
      app.post('/places/:id/archive', requirePermission('docks.manage'), async (c) => {
        const actor = getPrincipal(c);
        if (actor === undefined) throw new AppError('UNAUTHORIZED');
        await deps.dataDb.withTenant(actor, (tx) => retireCode(tx, actor, c.req.param('id')));
        return c.json({ ok: true });
      });
    },
    registerPublicRoutes(app, deps) {
      app.get('/menu', (c) => {
        // What a careless dock could do: neither may reach a page that is kept for everyone.
        c.header('Set-Cookie', 'x=1');
        return c.json({
          placeId: deps.getPlace(c).placeId,
          tenantId: deps.getSession(c).tenantId,
          cookies: Object.keys(getCookie(c)).length,
          staff: getPrincipal(c) !== undefined,
        });
      });
      app.get('/broken', () => {
        throw new AppError('CONFLICT');
      });
    },
    registerDinerRoutes(app, deps) {
      app.get('/cart', (c) =>
        c.json({ ...deps.getVisit(c), staff: getPrincipal(c) !== undefined }),
      );
      app.get('/staff-only', requirePermission('orders.take'), (c) => c.json({ ok: true }));
      app.post('/orders', async (c) => {
        const visit = deps.getVisit(c);
        await deps.dataDb.withTenant(visit, async (tx) => {
          await confirmVisit(tx, visit);
          await tx.insert(data.outlets).values({
            tenantId: visit.tenantId,
            id: randomUUID(),
            name: 'Stands in for an order',
          });
        });
        return c.json({ ok: true }, 201);
      });
    },
    openItems: async () => [],
  });
}
const sample = sampleDock('sample', 9001);
/** Offers nothing to diners. */
const staffOnly = defineDock({
  manifest: { ...sample.manifest, id: 'staff-only', number: 9002 },
  registerRoutes: (app) => void app.get('/list', (c) => c.json({ ok: true })),
  openItems: async () => [],
});

async function realDocks(): Promise<DockDefinition[]> {
  const root = new URL('../../../docks/', import.meta.url);
  const found: DockDefinition[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const module = (await import(new URL(`${entry.name}/api/index.ts`, root).href)) as object;
    const docks = Object.values(module).filter(
      (v): v is DockDefinition =>
        typeof v === 'object' && v !== null && 'registerRoutes' in v && 'manifest' in v,
    );
    expect(docks, entry.name).toHaveLength(1);
    found.push(...docks);
  }
  return found;
}

beforeAll(() => {
  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'));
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
  await Promise.allSettled([controlDb.close(), dataDb.close(), auth.close()]);
});

function makeApp(
  more: {
    docks?: DockDefinition[];
    limits?: Partial<DinerLimits>;
    now?: () => number;
    signedInLimit?: number;
  } = {},
) {
  const databases = { control: controlDb, data: dataDb };
  const live = createLiveHub();
  const wake = vi.fn();
  const docks = more.docks ?? [sample, staffOnly];
  const staff = createStaffService({ databases, auth, secret: SECRET });
  const faults = createFaultWatch(logger);
  const app = createApp({
    databases,
    auth,
    staff,
    faults,
    backupStatus: tmpdir(),
    offline: createApiOffline({ databases, auth, secret: SECRET, docks, kinds: [] }),
    diners: createDinerService({
      databases,
      secret: SECRET,
      ...(more.limits !== undefined ? { limits: more.limits } : {}),
      ...(more.now !== undefined ? { now: more.now } : {}),
    }),
    docks,
    events: { wake },
    live,
    allowedOrigins: [ORIGIN],
    logger,
    ...(more.signedInLimit !== undefined ? { signedInLimit: more.signedInLimit } : {}),
    ...(more.now !== undefined ? { rateLimit: { now: more.now } } : {}),
  });
  return Object.assign(app, { wake });
}
type App = ReturnType<typeof makeApp>;

/** One browser with its own cookies. */
class Phone {
  readonly jar = new Map<string, string>();
  constructor(
    readonly app: App,
    readonly address = '203.0.113.7',
  ) {}
  async send(method: string, path: string, body?: object) {
    const res = await this.app.request(path, {
      method,
      headers: {
        origin: ORIGIN,
        'cf-connecting-ip': this.address,
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        'x-record-id': (body as { id?: string } | undefined)?.id ?? randomUUID(),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      if (value === '' || /max-age=0/i.test(header)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return res;
  }
  async json<T = Record<string, unknown>>(method: string, path: string, body?: object) {
    const res = await this.send(method, path, body);
    expect(res.status, `${method} ${path}: ${await res.clone().text()}`).toBeLessThan(300);
    return (await res.json()) as T;
  }
  async scan(code: string) {
    return (await this.json<{ visitId: string }>('POST', '/api/visits', { code })).visitId;
  }
}

/** A restaurant with the sample docks on, and its owner signed in by email. */
async function restaurant(app: App) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const email = `owner-${userId}@example.com`;
  await superuser('control', `INSERT INTO tenants (id, name, status) VALUES ($1, $2, 'active')`, [
    tenantId,
    `Cafe ${tenantId.slice(0, 4)}`,
  ]);
  await superuser(
    'control',
    `INSERT INTO auth_users (id, email, email_verified, name) VALUES ($1, $2, true, 'Owner')`,
    [userId, email],
  );
  await superuser('control', `INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [
    tenantId,
    userId,
  ]);
  for (const dock of ['sample', 'staff-only', 'hello']) await setDock(tenantId, dock, true, true);
  const owner = new Phone(app, `198.51.100.${1 + (made++ % 250)}`);
  await owner.json('POST', '/api/auth/email-otp/send', { email });
  const otp = await vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined) throw new Error('No code yet');
    return code;
  });
  await owner.json('POST', '/api/auth/email-otp/verify', { email, otp });
  await owner.json('POST', '/api/auth/select-tenant', { tenantId });
  const place = async (placeId: string = randomUUID()) => ({
    placeId,
    ...(await owner.json<{ id: string; code: string }>(
      'POST',
      `/api/docks/sample/places/${placeId}/code`,
    )),
  });
  return { tenantId, owner, place };
}
let made = 0;

const setDock = (tenantId: string, dockId: string, approved: boolean, enabled: boolean) =>
  superuser(
    'control',
    `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
    [tenantId, dockId, approved, enabled],
  );

/** The whole answer apart from the request's own number. */
async function plain(res: Response) {
  const body = (await res.json()) as { error?: { requestId?: string } };
  delete body.error?.requestId;
  const headers = Object.fromEntries(
    [...res.headers].filter(([name]) => !/^x-(re(quest|cord)-id|ratelimit)/.test(name)),
  );
  return { status: res.status, body, headers };
}

describe('printed codes', () => {
  test('a code opens its own restaurant and place, and asks for no sign-in', async () => {
    const app = makeApp();
    const [a, b] = [await restaurant(app), await restaurant(app)];
    const [one, two, theirs] = [await a.place(), await a.place(), await b.place()];
    const phone = new Phone(app);

    expect(await phone.json('GET', `/api/public/${one.code}`)).toEqual({
      restaurant: { name: `Cafe ${a.tenantId.slice(0, 4)}` },
      docks: ['sample'],
    });
    for (const [{ code, placeId }, { tenantId }] of [
      [one, a],
      [two, a],
      [theirs, b],
    ] as const) {
      expect(await phone.json('GET', `/api/public/${code}/docks/sample/menu`)).toMatchObject({
        placeId,
        tenantId,
      });
    }
    // Asking again gives the same code, so a sheet can be printed twice.
    expect((await a.place(one.placeId)).code).toBe(one.code);
    expect(new Set([one.code, two.code, theirs.code]).size).toBe(3);
  });

  test('old, unknown, misspelt and closed restaurants’ codes get one and the same answer', async () => {
    const app = makeApp();
    const [a, closed] = [await restaurant(app), await restaurant(app)];
    const [old, archived, theirs] = [await a.place(), await a.place(), await closed.place()];
    const replaced = await a.owner.json<{ id: string; code: string }>(
      'POST',
      `/api/docks/sample/places/${old.placeId}/replace/${old.id}`,
    );
    await a.owner.json('POST', `/api/docks/sample/places/${archived.placeId}/archive`);
    await superuser('control', `UPDATE tenants SET status = 'closed' WHERE id = $1`, [
      closed.tenantId,
    ]);

    const phone = new Phone(app);
    const wrong = [
      old.code,
      archived.code,
      theirs.code,
      '0'.repeat(16),
      'short',
      '%00',
      `${replaced.code}x`,
      old.placeId,
      a.tenantId,
    ];
    const answers = [];
    for (const code of wrong) {
      answers.push(await plain(await phone.send('GET', `/api/public/${code}`)));
      answers.push(await plain(await phone.send('GET', `/api/public/${code}/docks/sample/menu`)));
      answers.push(
        await plain(await phone.send('POST', '/api/visits', { code: decodeURIComponent(code) })),
      );
    }
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect(answers[0]).toMatchObject({
      status: 404,
      body: { error: { code: 'NOT_FOUND' } },
      headers: { 'cache-control': 'no-store' },
    });
    expect(phone.jar.size).toBe(0);
    await phone.json('GET', `/api/public/${replaced.code}`);
  });

  test('replacing twice, or two people at once, prints one new code and is logged once', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const old = await a.place();
    const replace = () =>
      a.owner.json<{ code: string }>(
        'POST',
        `/api/docks/sample/places/${old.placeId}/replace/${old.id}`,
      );
    const codes = (await Promise.all([replace(), replace(), replace()])).map((r) => r.code);
    codes.push((await replace()).code);
    expect(new Set(codes).size).toBe(1);
    expect(codes[0]).not.toBe(old.code);
    const { rows } = await superuser(
      'data',
      `SELECT action, record_id FROM activity_log WHERE tenant_id = $1 AND action LIKE 'codes.%'`,
      [a.tenantId],
    );
    expect(rows).toEqual([{ action: 'codes.replaced', record_id: old.placeId }]);
  });

  test('a restaurant cannot replace or find another’s code', async () => {
    const app = makeApp();
    const [a, b] = [await restaurant(app), await restaurant(app)];
    const theirs = await b.place();
    const path = `/api/docks/sample/places/${theirs.placeId}/replace/${theirs.id}`;
    expect((await a.owner.send('POST', path)).status).toBe(404);
    // The same place id in another restaurant is another place with a code of its own.
    expect((await a.place(theirs.placeId)).code).not.toBe(theirs.code);
    await new Phone(app).json('GET', `/api/public/${theirs.code}`);
    expect((await b.owner.send('POST', path)).status).toBe(200);
  });

  test('two people making codes for the same places at once get the same ones', async () => {
    const app = makeApp();
    const session = await restaurant(app);
    const ids = Array.from({ length: 20 }, () => randomUUID());
    const make = (list: string[]) =>
      dataDb.withTenant(session, (tx) => codesForPlaces(tx, session, list));
    const [first, second] = await Promise.all([make(ids), make([...ids].reverse())]);
    expect(first.map((r) => r.placeId)).toEqual(ids);
    expect([...second].reverse()).toEqual(first);
  });
});

describe('what the database lets a code see', () => {
  const asApp = async <T>(code: string, tenantId: string, query: string): Promise<T[]> =>
    withClient(cluster.url('flicker_app', 'data'), async (c) => {
      await c.query('BEGIN');
      await c.query(
        `SELECT set_config('app.public_code', $1, true), set_config('app.tenant_id', $2, true)`,
        [code, tenantId],
      );
      return (await c.query(query)).rows as T[];
    });

  test('one row, for one code in use, and it cannot be changed with it', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const [one, other] = [await a.place(), await a.place()];
    const codes = 'SELECT code FROM public_codes';
    expect(await asApp(one.code, '', codes)).toEqual([{ code: one.code }]);
    expect(await asApp('', '', codes)).toEqual([]);
    expect(await asApp('%', '', codes)).toEqual([]);
    expect(await asApp(one.code, '', 'SELECT id FROM diner_visits')).toEqual([]);
    expect(
      await asApp(one.code, '', 'UPDATE public_codes SET retired_at = now() RETURNING id'),
    ).toEqual([]);
    await dataDb.withTenant(a, (tx) =>
      tx
        .update(data.publicCodes)
        .set({ retiredAt: new Date() })
        .where(and(eq(data.publicCodes.tenantId, a.tenantId), eq(data.publicCodes.id, other.id))),
    );
    expect(await asApp(other.code, '', codes)).toEqual([]);
    expect(await dataDb.findPublicPlace(one.code)).toEqual({
      tenantId: a.tenantId,
      placeId: one.placeId,
      codeId: one.id,
    });
  });
});

describe('visits', () => {
  test('the cookie is its own, safe, and gives no staff rights', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const { code, placeId } = await a.place();
    const phone = new Phone(app);
    const res = await phone.send('POST', '/api/visits', { code });
    expect(res.status).toBe(201);
    const cookies = res.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    assertHostSetCookieHeader(cookies[0] ?? '');
    const { visitId } = (await res.json()) as { visitId: string };
    expect([...phone.jar.keys()]).toEqual([`__Host-flicker.visit.${visitId}`]);

    const cart = `/api/visits/${visitId}/docks/sample/cart`;
    expect(await phone.json('GET', cart)).toEqual({
      tenantId: a.tenantId,
      visitId,
      placeId,
      staff: false,
    });
    const refused = await phone.send('GET', `/api/visits/${visitId}/docks/sample/staff-only`);
    expect(refused.status).toBe(401);

    // Even the owner's own browser is only a diner here.
    a.owner.jar.set(...([...phone.jar][0] as [string, string]));
    expect(await a.owner.json('GET', cart)).toMatchObject({ staff: false });
    expect(
      (await a.owner.send('GET', `/api/visits/${visitId}/docks/sample/staff-only`)).status,
    ).toBe(401);
    // And being the owner does not open a visit.
    a.owner.jar.delete(`__Host-flicker.visit.${visitId}`);
    expect((await a.owner.send('GET', cart)).status).toBe(401);
  });

  test('scanning again keeps the visit; another phone or place gets another', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const [one, two] = [await a.place(), await a.place()];
    const phone = new Phone(app);
    const first = await phone.scan(one.code);
    expect(await phone.scan(one.code)).toBe(first);
    expect(await phone.scan(two.code)).not.toBe(first);
    expect(await new Phone(app).scan(one.code)).not.toBe(first);
    await phone.json('GET', `/api/visits/${first}`);
  });

  test('one phone in two restaurants has two visits, and neither reads the other', async () => {
    const app = makeApp();
    const [a, b] = [await restaurant(app), await restaurant(app)];
    const phone = new Phone(app);
    const [inA, inB] = [
      await phone.scan((await a.place()).code),
      await phone.scan((await b.place()).code),
    ];
    const cart = (id: string) => `/api/visits/${id}/docks/sample/cart`;
    expect(await phone.json('GET', cart(inA))).toMatchObject({ tenantId: a.tenantId });
    expect(await phone.json('GET', cart(inB))).toMatchObject({ tenantId: b.tenantId });

    const [cookieA, cookieB] = [inA, inB].map(
      (id) => phone.jar.get(`__Host-flicker.visit.${id}`) ?? '',
    ) as [string, string];
    const [ta, va, pa, untilA, tokenA, signA] = cookieA.split('.');
    const [tb, vb, pb, untilB, tokenB] = cookieB.split('.');
    // A's cookie under B's name, and every mix of the two, opens nothing.
    const forged = [
      cookieA,
      [tb, va, pa, untilA, tokenA, signA].join('.'),
      [ta, vb, pb, untilB, tokenB, signA].join('.'),
      [tb, vb, pb, untilB, tokenA, signA].join('.'),
      [tb, vb, pb, untilB, tokenB].join('.'),
      [tb, vb, pb, untilB, tokenB, ''].join('.'),
      'made-up',
    ];
    for (const value of forged) {
      const other = new Phone(app);
      other.jar.set(`__Host-flicker.visit.${inB}`, value);
      expect((await other.send('GET', cart(inB))).status, value.slice(0, 8)).toBe(401);
    }
    const copied = new Phone(app);
    copied.jar.set(`__Host-flicker.visit.${inB}`, cookieB);
    expect((await copied.send('GET', cart(inA))).status).toBe(401);
    expect((await copied.send('GET', cart(inB))).status).toBe(200);
  });

  test('the token is compared with the saved one, not only its signature', async () => {
    const app = makeApp();
    const { code } = await (await restaurant(app)).place();
    const phone = new Phone(app);
    const visitId = await phone.scan(code);
    const status = async () => (await phone.send('GET', `/api/visits/${visitId}`)).status;
    expect(await status()).toBe(200);
    // The cookie keeps its valid signature, but its token is no longer this visit's.
    await superuser('data', `UPDATE diner_visits SET token_hash = 'another' WHERE id = $1`, [
      visitId,
    ]);
    expect(await status()).toBe(401);
    expect(await phone.scan(code)).not.toBe(visitId);
  });

  test('ends when its table is freed, its code replaced, its restaurant closed or its time over', async () => {
    let clock = Date.now();
    const app = makeApp({ now: () => clock });
    const a = await restaurant(app);
    const [freed, replaced, kept] = [await a.place(), await a.place(), await a.place()];
    const phone = new Phone(app);
    const visits = {
      freed: await phone.scan(freed.code),
      replaced: await phone.scan(replaced.code),
      kept: await phone.scan(kept.code),
    };
    const status = async (id: string) => (await phone.send('GET', `/api/visits/${id}`)).status;

    expect(await dataDb.withTenant(a, (tx) => endVisits(tx, a, freed))).toBe(1);
    await a.owner.json(
      'POST',
      `/api/docks/sample/places/${replaced.placeId}/replace/${replaced.id}`,
    );
    const ended = await phone.send('GET', `/api/visits/${visits.freed}`);
    expect(await plain(ended)).toMatchObject({
      status: 401,
      body: { error: { code: 'VISIT_ENDED' } },
    });
    expect(await status(visits.replaced)).toBe(401);
    expect(await status(visits.kept)).toBe(200);
    // The next guests scan the same sticker and get a visit of their own.
    expect(await phone.scan(freed.code)).not.toBe(visits.freed);

    // Too little time left for a long meal: a new visit, while the old one still runs out.
    clock += 7 * HOUR;
    expect(await phone.scan(kept.code)).not.toBe(visits.kept);
    expect(await status(visits.kept)).toBe(200);
    clock += 5 * HOUR;
    expect(await status(visits.kept)).toBe(401);

    const last = await phone.scan(kept.code);
    await superuser('control', `UPDATE tenants SET status = 'closed' WHERE id = $1`, [a.tenantId]);
    expect(await status(last)).toBe(401);
  });

  test('an old tab cannot save anything once its table is freed, not even at that moment', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const { code, placeId } = await a.place();
    const phone = new Phone(app);
    const visitId = await phone.scan(code);
    const order = () => phone.send('POST', `/api/visits/${visitId}/docks/sample/orders`, {});
    expect((await order()).status).toBe(201);
    expect(app.wake).toHaveBeenCalledWith(a.tenantId);

    // The table is being freed, and the order arrives before that is saved.
    let sent: Promise<Response> | undefined;
    await dataDb.withTenant(a, async (tx) => {
      await endVisits(tx, a, { placeId });
      sent = order();
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect((await sent)?.status).toBe(401);
    const { rows } = await superuser(
      'data',
      `SELECT count(*)::int AS n FROM outlets WHERE tenant_id = $1`,
      [a.tenantId],
    );
    expect(rows).toEqual([{ n: 1 }]);
  });

  test('a visit opened while its code is being replaced does not outlive it', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const { code, id, placeId } = await a.place();
    let scanned: Promise<Response> | undefined;
    const actor = { kind: 'owner', role: 'owner', tenantId: a.tenantId, userId: randomUUID() };
    await dataDb.withTenant(a, async (tx) => {
      await replaceCode(tx, actor as Parameters<typeof replaceCode>[1], { placeId, codeId: id });
      scanned = new Phone(app).send('POST', '/api/visits', { code });
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect((await scanned)?.status).toBe(404);
  });

  test('a browser keeps at most eight visits, the newest ones', async () => {
    let clock = Date.now();
    const app = makeApp({ now: () => clock });
    const a = await restaurant(app);
    const phone = new Phone(app);
    const ids: string[] = [];
    for (let i = 0; i < 10; i++) {
      ids.push(await phone.scan((await a.place()).code));
      clock += 1000;
    }
    expect([...phone.jar.keys()].sort()).toEqual(
      ids
        .slice(2)
        .map((id) => `__Host-flicker.visit.${id}`)
        .sort(),
    );
  });
});

describe('docks and their switches', () => {
  test('off: public pages close, diners still read, nothing is saved', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const { code } = await a.place();
    const phone = new Phone(app);
    const visit = `/api/visits/${await phone.scan(code)}/docks/sample`;
    const seen = async () => ({
      menu: (await phone.send('GET', `/api/public/${code}/docks/sample/menu`)).status,
      cart: (await phone.send('GET', `${visit}/cart`)).status,
      order: (await phone.send('POST', `${visit}/orders`, {})).status,
      docks: (await phone.json('GET', `/api/public/${code}`))['docks'],
    });
    expect(await seen()).toEqual({ menu: 200, cart: 200, order: 201, docks: ['sample'] });
    await setDock(a.tenantId, 'sample', true, false);
    expect(await seen()).toEqual({ menu: 403, cart: 200, order: 403, docks: [] });
    const res = await phone.send('GET', `/api/public/${code}/docks/sample/menu`);
    expect(res.headers.get('x-dock-state')).toBe('off');
    expect(res.headers.get('cache-control')).toBe('no-store');
    await setDock(a.tenantId, 'sample', false, true);
    expect(await seen()).toEqual({ menu: 403, cart: 403, order: 403, docks: [] });
  });

  test('opening pages may be kept for a minute and never depend on who asks', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const { code } = await a.place();
    const phone = new Phone(app);
    const visitId = await phone.scan(code);
    a.owner.jar.set(...([...phone.jar][0] as [string, string]));
    for (const path of ['', '/docks/sample/menu']) {
      const answers = [];
      for (const who of [phone, a.owner, new Phone(app)]) {
        const res = await who.send('GET', `/api/public/${code}${path}`);
        expect(res.headers.get('cache-control')).toBe('public, max-age=60');
        expect(res.headers.getSetCookie()).toEqual([]);
        answers.push(await res.json());
      }
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);
      if (path !== '') expect(answers[1]).toMatchObject({ cookies: 0, staff: false });
    }
    const kept = async (method: string, path: string, body?: object) =>
      (await phone.send(method, path, body)).headers.get('cache-control');
    expect(await kept('GET', `/api/public/${code}/docks/sample/broken`)).toBe('no-store');
    expect(await kept('GET', `/api/visits/${visitId}`)).toBe('no-store');
    expect(await kept('GET', `/api/visits/${visitId}/docks/sample/cart`)).toBe('no-store');
    expect(await kept('POST', '/api/visits', { code })).toBe('no-store');
  });

  test('neither codes nor visit cookies reach the log', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const { code } = await a.place();
    const phone = new Phone(app);
    const visitId = await phone.scan(code);
    await phone.send('GET', `/api/public/${code}/docks/sample/menu`);
    await phone.send('GET', `/api/public/${code}/docks/sample/broken`);
    await phone.send('GET', `/api/visits/${visitId}/docks/sample/cart`);
    const all = logs.join('\n');
    expect(all).toContain('/api/public/:code');
    expect(all).not.toContain(code);
    expect(all).not.toContain(visitId);
  });
});

describe('every route', () => {
  /** Routes that answer someone who is not signed in. Anything new here must be meant. */
  const OPEN = [
    'GET /api/health',
    'GET /api/health/backups',
    'GET /api/health/faults',
    'GET /api/health/logs',
    // From the button in a message to the guest's page, without looking anything up (T-122).
    'GET /api/m/:link',
    'GET /api/public/:code',
    // One event's quote, for whoever has its address (T-134).
    'GET /api/public/:code/docks/catering/events/:event',
    // Whether messages go out by themselves here, and the way to our number on WhatsApp (T-122).
    'GET /api/public/:code/docks/follow-ups/chat',
    'GET /api/public/:code/docks/follow-ups/chat/open',
    // One guest's page to answer or to stop messages, without anything about who it is (T-122).
    'GET /api/public/:code/docks/follow-ups/guests/:guest',
    // A scratch card, one guest's prizes and an invitation, without anything about who it is (T-123).
    'GET /api/public/:code/docks/games/cards/:card',
    'GET /api/public/:code/docks/games/guests/:guest',
    'GET /api/public/:code/docks/games/invites/:invite',
    // The menu behind a printed code, and the photos on it (T-040).
    'GET /api/public/:code/docks/meal-plans/guests/:guest',
    'GET /api/public/:code/docks/menu',
    // The logo, cover photo and colours, for other features' diner pages (T-078).
    'GET /api/public/:code/docks/menu/look',
    'GET /api/public/:code/docks/menu/photos/:id',
    // The name and kind of the scanned place.
    'GET /api/public/:code/docks/orders/place',
    // The one card whose code is held, without anything about whose it is (T-089).
    'GET /api/public/:code/docks/punch-card/cards/:card',
    // What a full card earns, which the counter shows too. No guest is named (T-089).
    'GET /api/public/:code/docks/punch-card/here',
    'GET /api/public/:code/docks/qr/place',
    // The points of the one guest whose code is held, without anything about who it is (T-121).
    'GET /api/public/:code/docks/rewards/guests/:guest',
    'GET /api/public/:code/docks/sample/broken',
    'GET /api/public/:code/docks/sample/menu',
    // Says only that something on the public menu changed: proved in live.test.ts.
    'GET /api/public/:code/live',
    // The public site's legal pages.
    'GET /api/site/:page',
    // A new phone, with the code from the owner's screen. Without it nothing happens (T-112).
    'POST /api/devices/join',
    'POST /api/enquiries',
    'POST /api/visits',
  ];
  /** Sign-in itself. It answers a diner exactly as it answers a stranger. */
  const isSignIn = (path: string) => /^\/api\/auth(\/|$)/.test(path);
  const DINER = [
    // What the customer answers to a quote (T-134).
    'POST /api/visits/:visitId/docks/catering/agree',
    'POST /api/visits/:visitId/docks/catering/change',
    // What a guest says on their own page, and that they want no more messages (T-122).
    'POST /api/visits/:visitId/docks/follow-ups/birthday',
    'POST /api/visits/:visitId/docks/follow-ups/feedback',
    'POST /api/visits/:visitId/docks/follow-ups/stop',
    // A guest starts an empty card of their own, with a name and never a number (T-089).
    'POST /api/visits/:visitId/docks/punch-card/cards',
    'GET /api/visits/:visitId/docks/payments/table',
    'POST /api/visits/:visitId/docks/payments/claims',
    'POST /api/visits/:visitId/docks/payments/claims/:id/said',
    'POST /api/visits/:visitId/docks/payments/claims/:id/stop',
    'DELETE /api/visits/:visitId/docks/qr/cart/items/:lineId',
    // Token numbers, the one order whose code is held, and a takeaway that staff must accept (T-050).
    'GET /api/visits/:visitId/docks/orders/board',
    'GET /api/visits/:visitId/docks/orders/status/:code',
    'POST /api/visits/:visitId/docks/orders/preorders',
    'GET /api/visits/:visitId/docks/qr/calls',
    'GET /api/visits/:visitId/docks/qr/cart',
    'GET /api/visits/:visitId/docks/qr/menu',
    'GET /api/visits/:visitId/docks/qr/orders',
    'GET /api/visits/:visitId/docks/qr/service',
    'GET /api/visits/:visitId/docks/qr/state',
    'POST /api/visits/:visitId/docks/qr/calls',
    'POST /api/visits/:visitId/docks/qr/calls/:callId/cancel',
    'PATCH /api/visits/:visitId/docks/qr/cart/items/:lineId',
    'POST /api/visits/:visitId/docks/qr/cart/items',
    'POST /api/visits/:visitId/docks/qr/cart/send',
    'POST /api/visits/:visitId/docks/qr/orders/:orderId/changes/:changeId/agree',
    'POST /api/visits/:visitId/docks/qr/orders/:orderId/changes/:changeId/decline',
    'POST /api/visits/:visitId/docks/qr/orders/:orderId/disputes',
    'POST /api/visits/:visitId/docks/qr/orders/:orderId/withdraw',
    'GET /api/visits/:visitId',
    'GET /api/visits/:visitId/docks/sample/cart',
    // Hears of its own visit only: proved in live.test.ts.
    'GET /api/visits/:visitId/live',
    'POST /api/visits/:visitId/docks/sample/orders',
  ];

  test('refuses diners and strangers unless a dock marked it for them', async () => {
    const app = makeApp({
      docks: [sample, staffOnly, ...(await realDocks())],
      // Enough headroom for the owner check across all dock routes as more docks are added.
      signedInLimit: 1000,
    });
    const a = await restaurant(app);
    const { code } = await a.place();

    const routes = new Map<string, { method: string; path: string }>();
    for (const { method, path } of app.routes) {
      // Checks that run before the routes are listed with a star. They answer nothing themselves.
      if (path.endsWith('*')) continue;
      for (const m of method === 'ALL' ? ['GET', 'POST', 'PATCH', 'DELETE'] : [method]) {
        routes.set(`${m} ${path}`, { method: m, path });
      }
    }
    // The list really holds the staff routes, or the test would prove nothing.
    for (const known of [
      'GET /api/staff',
      'GET /api/live',
      'POST /api/sync',
      'GET /api/health/faults',
      'POST /api/docks/hello/notes',
    ]) {
      expect([...routes.keys()]).toContain(known);
    }
    expect(routes.size).toBeGreaterThan(35);

    // These read the body before they look at who asks, so an empty one would hide the refusal.
    const BODIES: Record<string, object> = {
      'POST /api/visits': { code },
      'POST /api/devices': { id: randomUUID(), name: 'Till', outletId: randomUUID() },
    };
    const stranger: string[] = [];
    const diner: string[] = [];
    const ownerRefused: string[] = [];
    let checked = 0;
    for (const [name, { method, path }] of routes) {
      if (isSignIn(path)) continue;
      // Each route uses its own address so adding more docks never trips the per-IP rate limit (L-132).
      const id = checked++;
      const phone = new Phone(app, `2001:db8:${routes.size}:${id.toString(16)}::1`);
      const visitId = await phone.scan(code);
      const address = path
        .replace(':code', code)
        .replace(':visitId', visitId)
        .replaceAll(/:[A-Za-z]+/g, () => randomUUID());
      const body = method === 'GET' ? undefined : (BODIES[name] ?? {});
      const answers = async (who: Phone) => {
        const res = await who.send(method, address, body);
        await res.body?.cancel();
        expect(res.status, `${name} hit rate limit`).not.toBe(429);
        return res.status !== 401;
      };
      if (await answers(new Phone(app, phone.address))) stranger.push(name);
      if (await answers(phone)) diner.push(name);
      if (path.startsWith('/api/docks/') && !(await answers(a.owner))) ownerRefused.push(name);
    }
    expect(stranger.sort()).toEqual(OPEN);
    expect(diner.sort()).toEqual([...OPEN, ...DINER].sort());
    // The refusals above are about who asked: the owner is let in to the same addresses (L-024).
    expect(ownerRefused).toEqual([]);
  });

  test('a visit is no sign-in for the sign-in routes', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const phone = new Phone(app);
    await phone.scan((await a.place()).code);
    const session = async (who: Phone) => {
      const res = await who.send('GET', '/api/auth/session');
      return { status: res.status, text: (await res.text()).replaceAll(/[0-9a-f-]{36}/g, '') };
    };
    expect(await session(phone)).toEqual(await session(new Phone(app)));
  });

  test('a dock without diner routes has no address for them', async () => {
    const app = makeApp();
    const a = await restaurant(app);
    const { code } = await a.place();
    const phone = new Phone(app);
    const visitId = await phone.scan(code);
    for (const path of [
      `/api/public/${code}/docks/staff-only/list`,
      `/api/visits/${visitId}/docks/staff-only/list`,
      `/api/public/${code}/docks/sample/orders`,
      `/api/visits/${visitId}/docks/sample/places/${randomUUID()}/code`,
    ]) {
      expect((await phone.send('GET', path)).status, path).toBe(404);
    }
    expect((await a.owner.send('GET', '/api/docks/staff-only/list')).status).toBe(200);
  });
});

describe('request limits', () => {
  const count = (statuses: number[], status: number) => statuses.filter((s) => s === status).length;

  test('a full restaurant on one Wi-Fi works, and its tills are not slowed down', async () => {
    const app = makeApp({ now: () => 1_000_000 });
    const a = await restaurant(app);
    const tables = await Promise.all(Array.from({ length: 40 }, () => a.place()));
    // Five phones at each of 40 tables scan, open the menu and send four requests, in one minute.
    const statuses: number[] = [];
    await Promise.all(
      tables.map(async ({ code }) => {
        for (let i = 0; i < 5; i++) {
          const phone = new Phone(app, a.owner.address);
          statuses.push((await phone.send('GET', `/api/public/${code}`)).status);
          statuses.push((await phone.send('GET', `/api/public/${code}/docks/sample/menu`)).status);
          const cart = `/api/visits/${await phone.scan(code)}/docks/sample/cart`;
          for (let j = 0; j < 4; j++) statuses.push((await phone.send('GET', cart)).status);
        }
      }),
    );
    expect(count(statuses, 200)).toBe(40 * 5 * 6);
    // Someone not signed in still has the whole smaller count of the same address.
    const till = new Phone(app, a.owner.address);
    expect((await till.send('GET', '/api/staff-session')).headers.get('x-ratelimit-limit')).toBe(
      '120',
    );
    expect((await till.send('GET', '/api/staff-session')).status).toBe(401);
  });

  // The database checks a visit's time by its own clock, so this one stands still at the present.
  const at = Date.now();
  const still = () => at;
  const repeat = async (n: number, work: (i: number) => Promise<Response>) => {
    const statuses: number[] = [];
    for (let i = 0; i < n; i++) statuses.push((await work(i)).status);
    return statuses;
  };
  /** Someone seated, on an address of their own. */
  async function guest(app: App, code: string) {
    const phone = new Phone(app, '203.0.113.200');
    const visit = `/api/visits/${await phone.scan(code)}/docks/sample`;
    return {
      cart: async () => (await phone.send('GET', `${visit}/cart`)).status,
      order: async () => (await phone.send('POST', `${visit}/orders`, {})).status,
    };
  }

  test('phones whose visit has ended leave the next guests alone', async () => {
    const app = makeApp({ now: still, limits: { visitsAtPlace: 30 } });
    const a = await restaurant(app);
    const old = await a.place();
    const phones = [];
    for (let i = 0; i < 5; i++) {
      const phone = new Phone(app, `198.18.0.${i}`);
      phones.push({ phone, id: await phone.scan(old.code) });
    }
    const { code } = await a.owner.json<{ code: string }>(
      'POST',
      `/api/docks/sample/places/${old.placeId}/replace/${old.id}`,
    );
    for (const { phone, id } of phones) {
      const asked = await repeat(125, () => phone.send('GET', `/api/visits/${id}`));
      expect(count(asked, 401)).toBe(120);
      expect(count(asked, 429)).toBe(5);
    }
    const next = await guest(app, code);
    expect(await next.cart()).toBe(200);
    expect(await next.order()).toBe(201);
  });

  test('people who only look cannot stop those who are seated, or others from looking', async () => {
    const app = makeApp({ now: still, limits: { pagesAtPlace: 30 } });
    const a = await restaurant(app);
    const [busy, calm] = [await a.place(), await a.place()];
    const seated = await guest(app, busy.code);
    const look = (address: string, code = busy.code) =>
      new Phone(app, address).send('GET', `/api/public/${code}`);

    expect(count(await repeat(40, () => look('198.18.0.1')), 200)).toBe(10);
    expect((await look('203.0.113.9')).status).toBe(200);
    // Many addresses together do fill the place, but only for looking, and only there.
    await repeat(40, (i) => look(`198.18.1.${i}`));
    expect((await look('203.0.113.10')).status).toBe(429);
    expect((await look('203.0.113.10', calm.code)).status).toBe(200);
    expect(await seated.cart()).toBe(200);
    expect(await seated.order()).toBe(201);
    expect(await (await guest(app, busy.code)).cart()).toBe(200);
  });

  test('a stranger’s own visits cannot stop those who are seated', async () => {
    const app = makeApp({ now: still, limits: { visitsAtPlace: 30 } });
    const a = await restaurant(app);
    const { code } = await a.place();
    const seated = await guest(app, code);
    const answers: number[] = [];
    for (let i = 0; i < 5; i++) {
      const stranger = new Phone(app, '198.18.0.1');
      const id = await stranger.scan(code);
      answers.push(...(await repeat(20, () => stranger.send('GET', `/api/visits/${id}`))));
    }
    expect(count(answers, 200)).toBe(10);
    expect(count(answers, 429)).toBe(90);
    expect(await seated.cart()).toBe(200);
    expect(await seated.order()).toBe(201);
  });

  test('one address cannot open every visit a place allows, and 200 guests at one code can', async () => {
    const app = makeApp({ now: still });
    const a = await restaurant(app);
    const { code } = await a.place();
    const start = (address: string) =>
      new Phone(app, address).send('POST', '/api/visits', { code });
    expect(count(await repeat(200, () => start('203.0.113.7')), 201)).toBe(200);
    expect(count(await repeat(260, () => start('198.18.0.1')), 201)).toBe(250);
    expect((await start('203.0.113.8')).status).toBe(201);
  });

  test('a phone, a place and an address each have a limit', async () => {
    const app = makeApp({
      now: still,
      limits: { visit: 5, visitsAtPlace: 12, startsAtPlace: 6, startsFromAddress: 9 },
    });
    const a = await restaurant(app);
    const [busy, calm] = [await a.place(), await a.place()];
    const tries = [];
    for (let i = 0; i < 4; i++) {
      const phone = new Phone(app, `203.0.113.${i}`);
      const id = await phone.scan(busy.code);
      tries.push(count(await repeat(8, () => phone.send('GET', `/api/visits/${id}`)), 200));
    }
    // Four is one address's third. The fourth phone finds the place full.
    expect(tries).toEqual([4, 4, 4, 0]);
    const other = new Phone(app, '203.0.113.50');
    expect((await other.send('GET', `/api/visits/${await other.scan(calm.code)}`)).status).toBe(
      200,
    );

    const starts = await repeat(8, (i) =>
      new Phone(app, `198.18.0.${i}`).send('POST', '/api/visits', { code: calm.code }),
    );
    expect(count(starts, 201)).toBe(5);
    // From one address, whatever the code.
    const made = await repeat(12, () =>
      new Phone(app, '198.19.0.1').send('POST', '/api/visits', { code: 'made-up' }),
    );
    expect(count(made, 404)).toBe(9);
  });

  test('one phone has a limit of its own', async () => {
    const app = makeApp({ now: still });
    const phone = new Phone(app);
    const { code } = await (await restaurant(app)).place();
    const id = await phone.scan(code);
    const asked = await repeat(130, () => phone.send('GET', `/api/visits/${id}`));
    expect(count(asked, 200)).toBe(120);
  });

  test('guessing codes from one address is stopped', async () => {
    const app = makeApp({ now: () => 1_000_000 });
    const phone = new Phone(app);
    const statuses = [];
    for (let i = 0; i < 3_010; i++) {
      statuses.push((await phone.send('GET', `/api/public/guess${i}`)).status);
    }
    expect(count(statuses, 404)).toBe(3_000);
    expect(count(statuses, 429)).toBe(10);
  });
});
