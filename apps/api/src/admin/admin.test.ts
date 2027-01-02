import { randomUUID } from 'node:crypto';
import { data, openDatabase } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { defineDock, type DockManifest } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import {
  computeTotpStep,
  createTestEmailAdapter,
  decodeBase32,
  generateTotpCode,
} from '@flicker/station/auth';
import type { LiveNotice } from '@flicker/station/live';
import { connectLive, type LiveConnection } from '@flicker/station/live/client';
import { codesForPlaces } from '@flicker/station/public';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { startApi, type RunningApi } from '../start';
import { dayInIndia } from './billing';

// Some walks here make dozens of requests, which takes over 5 seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const cluster = testDatabases();
const ORIGIN = 'https://admin.flicker.example.com';
const MARKER = 'Marker Asha 90000';
const emailAdapter = createTestEmailAdapter();
const logs: string[] = [];
let api: RunningApi;

/** What the menu feature says is unfinished. A test may change it. */
let openInMenu = (): [] | { items: []; total: number } => [];

const manifest: DockManifest = {
  id: 'menu',
  number: 1,
  name: 'Menu',
  screens: [],
  tables: [],
  capabilities: { provides: [], requires: [] },
  requiresDocks: [],
  events: { sends: [], consumes: [] },
  settings: {},
  setupQuestions: [],
  offline: { mode: 'none', qrSupported: false },
  behaviour: { alone: 'Works.', whenOff: 'Stops.' },
};
const menu = defineDock({
  manifest,
  registerRoutes(app, deps) {
    app.post('/code', async (c) => {
      const session = deps.getSession(c);
      const [made] = await deps.dataDb.withTenant(session, (tx) =>
        codesForPlaces(tx, session, [randomUUID()]),
      );
      return c.json(made, 201);
    });
    app.get('/items', (c) => c.json({ ok: true }));
    app.post('/items', (c) => c.json({ ok: true }, 201));
  },
  openItems: async () => openInMenu(),
});

class Browser {
  readonly jar = new Map<string, string>();
  readonly ip = `10.0.0.${Math.floor(Math.random() * 250)}`;
  cookie = () => [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async send(method: string, path: string, body?: object, id: string = randomUUID()) {
    const res = await fetch(`http://127.0.0.1:${api.port}/api/${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie: this.cookie(),
        'cf-connecting-ip': this.ip,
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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as any };
  }
  async ok(method: string, path: string, body?: object, id?: string) {
    const res = await this.send(method, path, body, id);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  }
  async refused(method: string, path: string, body: object | undefined, code: string, id?: string) {
    const res = await this.send(method, path, body, id);
    expect([path, res.body.error?.code]).toEqual([path, code]);
  }
}

const sql = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'control'), async (c) => (await c.query(text, values)).rows);

async function signIn(email: string): Promise<Browser> {
  const browser = new Browser();
  await browser.ok('POST', 'auth/email-otp/send', { email });
  const otp = await vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined) throw new Error('No code yet');
    return code;
  });
  await browser.ok('POST', 'auth/email-otp/verify', { email, otp });
  return browser;
}

async function setUpTwoStep(browser: Browser): Promise<Uint8Array> {
  const { totpURI } = await browser.ok('POST', 'auth/two-factor/setup');
  const secret = decodeBase32(new URL(totpURI).searchParams.get('secret') ?? '');
  await browser.ok('POST', 'auth/two-factor/confirm', {
    code: generateTotpCode(secret, computeTotpStep(Date.now())),
  });
  return secret;
}

interface MemberRow {
  level?: string;
  mayApprove?: boolean;
  mayChangePrices?: boolean;
  trialDaysMax?: number;
}
async function member(name: string, m: MemberRow) {
  const id = randomUUID();
  const email = `${name}@example.com`;
  await sql(
    `INSERT INTO auth_users (id, email, email_verified, name, account_kind) VALUES ($1, $2, true, $3, 'admin')`,
    [id, email, name],
  );
  await sql(
    `INSERT INTO admin_members (user_id, level, may_approve, may_change_prices, trial_days_max)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      id,
      m.level ?? 'admin',
      m.mayApprove ?? false,
      m.mayChangePrices ?? false,
      m.trialDaysMax ?? 0,
    ],
  );
  const browser = await signIn(email);
  const secret = await setUpTwoStep(browser);
  return { id, email, browser, secret };
}

/** A restaurant with an open request, and its owner. */
async function request(name = 'Test Cafe', dockIds = ['menu']) {
  const [id, userId] = [randomUUID(), randomUUID()];
  const email = `owner-${userId}@example.com`;
  await sql(`INSERT INTO tenants (id, name, city) VALUES ($1, $2, 'Pune')`, [id, name]);
  await sql(
    `INSERT INTO auth_users (id, email, email_verified, name) VALUES ($1, $2, true, 'Owner')`,
    [userId, email],
  );
  await sql(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [id, userId]);
  await sql(
    `INSERT INTO signup_requests (tenant_id, contact_name, contact_email, dock_ids)
     VALUES ($1, 'Asha', $2, $3)`,
    [id, email, dockIds],
  );
  return { id, email };
}

let boss: Awaited<ReturnType<typeof member>>;
/** Approves at set prices, 14 days of trial. */
let clerk: Awaited<ReturnType<typeof member>>;
/** Changes prices down to the lowest. */
let seller: Awaited<ReturnType<typeof member>>;
/** No rights beyond looking. */
let helper: Awaited<ReturnType<typeof member>>;

const paid = (dockId: string, pricePaise: number) => ({ dockId, kind: 'paid', pricePaise });
const approve = (who: { browser: Browser }, id: string, lines: object[]) =>
  who.browser.ok('POST', `admin/requests/${id}/approve`, { lines, seen: null });

/** The owner's yes to the price as it stands. How it is given is tested in signup.test.ts. */
const agree = async (id: string) => {
  await sql(
    `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, fssai)
     VALUES ($1, $1, 'X', 'Y', '10000000000001')`,
    [id],
  );
  await sql(
    `INSERT INTO site_versions (page, number, body, published_by)
     SELECT p, 1, 'Words', $1 FROM unnest(ARRAY['terms', 'privacy']) p ON CONFLICT DO NOTHING`,
    [boss.id],
  );
  await sql(
    `INSERT INTO tenant_agreements (tenant_id, id, accepted_by, accepted_email, price_id, features,
       month_paise, after_trials_paise, terms_version, privacy_version, legal_id, setup_id, setup_paise)
     SELECT p.tenant_id, gen_random_uuid(), m.user_id, 'owner@example.com', p.id,
            jsonb_build_array(jsonb_build_object('dock', p.dock_id, 'name', p.dock_id, 'kind', p.kind)), p.price_paise, p.price_paise,
            1, 1, p.tenant_id, s.id, coalesce(s.price_paise, 0)
       FROM tenant_prices p JOIN tenant_members m USING (tenant_id)
       LEFT JOIN tenant_setup_prices s USING (tenant_id) WHERE p.tenant_id = $1`,
    [id],
  );
};

const priceOf = (dockId: string, pricePaise: number, floorPaise: number, release = 'live') =>
  boss.browser.ok('POST', `admin/prices/${dockId}`, { pricePaise, floorPaise, release });
const assign = (userId: string, id: string) =>
  sql(`INSERT INTO admin_assignments (tenant_id, user_id) VALUES ($1, $2)`, [id, userId]);

/** What the panel sends to change someone, with these changes to what they have now. */
async function rights(userId: string, changes: object) {
  const [now] = await sql(
    `SELECT active, level, may_approve AS "mayApprove", may_change_prices AS "mayChangePrices",
            trial_days_max AS "trialDaysMax", updated_at AS seen
       FROM admin_members WHERE user_id = $1`,
    [userId],
  );
  return { ...now, assigned: [], unassigned: [], ...changes };
}

beforeAll(async () => {
  api = await startApi({
    urls: {
      control: cluster.url('flicker_app', 'control'),
      data: cluster.url('flicker_app', 'data'),
      auth: cluster.url('flicker_auth', 'control'),
      admin: cluster.url('flicker_admin', 'control'),
      jobs: cluster.url('flicker_jobs', 'control'),
    },
    secret: 'unit-test-placeholder-only-value-not-real',
    baseUrl: ORIGIN,
    allowedOrigins: [ORIGIN],
    emailAdapter,
    logger: createLogger({ write: (line) => logs.push(line) }),
    port: 0,
    docks: [menu],
  });
  [boss, clerk, seller, helper] = await Promise.all([
    member('boss', { level: 'superadmin' }),
    member('clerk', { mayApprove: true, trialDaysMax: 14 }),
    member('seller', { mayApprove: true, mayChangePrices: true }),
    member('helper', {}),
  ]);
  await priceOf('menu', 50_000, 30_000);
  await priceOf('qr', 40_000, 20_000);
  await priceOf('orders', 60_000, 40_000, 'beta');
}, 60_000);
afterAll(() => api?.stop());

describe('who gets in', () => {
  const pages = ['me', 'home', 'health', 'requests', 'restaurants', 'prices', 'team', 'messages'];

  test('nobody without an admin sign-in with both steps', async () => {
    const { email } = await request();
    const owner = await signIn(email);
    await sql(
      `INSERT INTO auth_users (id, email, email_verified, name, account_kind)
       VALUES (gen_random_uuid(), 'half@example.com', true, 'Half', 'admin')`,
    );
    const half = await signIn('half@example.com');
    for (const page of pages) {
      await new Browser().refused('GET', `admin/${page}`, undefined, 'UNAUTHORIZED');
      await owner.refused('GET', `admin/${page}`, undefined, 'FORBIDDEN');
      // The second step is missing.
      await half.refused('GET', `admin/${page}`, undefined, 'UNAUTHORIZED');
    }
    // With both steps, but not on the team.
    await setUpTwoStep(half);
    await half.refused('GET', 'admin/me', undefined, 'FORBIDDEN');
  });

  test('a sign-in ends the same day, and at once for someone who left', async () => {
    const old = await member('old', { level: 'admin' });
    await old.browser.ok('GET', 'admin/me');
    await sql(
      `UPDATE auth_sessions SET created_at = now() - interval '13 hours' WHERE user_id = $1`,
      [old.id],
    );
    await old.browser.refused('GET', 'admin/me', undefined, 'UNAUTHORIZED');
    await sql(`UPDATE auth_sessions SET created_at = now() WHERE user_id = $1`, [old.id]);
    await old.browser.ok('GET', 'admin/me');
    await boss.browser.ok('POST', `admin/team/${old.id}`, await rights(old.id, { active: false }));
    await old.browser.refused('GET', 'admin/me', undefined, 'FORBIDDEN');
  });
});

describe('messages from the public site', () => {
  test('those who approve read, answer and delete them, and nobody else', async () => {
    const [first, second] = await sql(
      `INSERT INTO enquiries (about, name, reach, created_at)
       VALUES ('demo', 'First', 'first@example.com', now() - interval '1 hour'),
              ('contact', 'Second', '9800000000', now()) RETURNING id`,
    );
    await sql(
      `INSERT INTO enquiries (about, name, reach, done_at, done_by)
       VALUES ('help', 'Long ago', 'old@example.com', now() - interval '181 days', $1)`,
      [boss.id],
    );
    const names = async (who: typeof boss) =>
      (await who.browser.ok('GET', 'admin/messages')).messages.map((m: { name: string }) => m.name);
    expect(await names(clerk)).toEqual(['First', 'Second', 'Long ago']);
    expect((await boss.browser.ok('GET', 'admin/home')).messages).toBe(2);
    await helper.browser.refused('GET', 'admin/messages', undefined, 'FORBIDDEN');
    expect((await helper.browser.ok('GET', 'admin/home')).messages).toBe(0);
    const done = `admin/messages/${first.id}/done`;
    await helper.browser.refused('POST', done, undefined, 'FORBIDDEN');
    await boss.browser.ok('POST', done);
    await clerk.browser.refused('POST', done, undefined, 'CHANGED_MEANWHILE');
    // What was answered long ago goes by itself.
    expect(await names(boss)).toEqual(['Second', 'First']);
    await boss.browser.ok('POST', `admin/messages/${second.id}/delete`);
    expect(await names(boss)).toEqual(['First']);
    // The history says that it was done, and nothing of what was in it.
    const log = await sql(`SELECT details, note FROM admin_log WHERE action LIKE 'message.%'`);
    expect(log).toEqual([
      { details: { message: first.id }, note: null },
      { details: { message: second.id }, note: null },
    ]);
  });
});

describe('requests', () => {
  test('an approval at set prices opens the restaurant, and the owner can enter', async () => {
    const { id, email } = await request('Approved Cafe', ['menu', 'qr']);
    const found = await clerk.browser.ok('GET', `admin/requests/${id}`);
    expect(found).toMatchObject({ name: 'Approved Cafe', city: 'Pune', state: 'new', seen: null });
    await approve(clerk, id, [
      paid('menu', 50_000),
      { dockId: 'qr', kind: 'trial', pricePaise: 40_000, days: 14 },
    ]);
    const now = await clerk.browser.ok('GET', `admin/restaurants/${id}`);
    expect(now).toMatchObject({ status: 'active', nowPaise: 50_000, afterTrialsPaise: 90_000 });
    expect(now.lines.map((l: { on: boolean }) => l.on)).toEqual([true, true]);

    const owner = await signIn(email);
    await owner.ok('POST', 'auth/select-tenant', { tenantId: id });
    // It works from the owner's yes on, which signup.test.ts gives.
    const { docks } = await owner.ok('GET', 'docks/switches');
    expect(docks).toMatchObject([{ dockId: 'menu', state: 'unapproved' }]);
    const { entries } = await owner.ok('GET', 'activity');
    expect(entries).toMatchObject([{ action: 'platform.approved', by: { kind: 'platform' } }]);
    // Decided once.
    await boss.browser.refused(
      'POST',
      `admin/requests/${id}/approve`,
      { lines: [paid('menu', 1)], seen: null },
      'CHANGED_MEANWHILE',
    );
  });

  test('a question and a refusal', async () => {
    const { id } = await request();
    await clerk.browser.ok('POST', `admin/requests/${id}/ask`, { question: 'How many tables?' });
    expect(await seller.browser.ok('GET', `admin/requests/${id}`)).toMatchObject({
      state: 'question',
      question: 'How many tables?',
    });
    await clerk.browser.ok('POST', `admin/requests/${id}/decline`, { reason: 'Not a restaurant' });
    const list = await boss.browser.ok('GET', 'admin/requests');
    expect(list.requests.map((r: { id: string }) => r.id)).not.toContain(id);
    // It stays with whoever decided, and nobody else on the team but a superadmin.
    await clerk.browser.ok('GET', `admin/restaurants/${id}/history`);
    await seller.browser.refused('GET', `admin/requests/${id}`, undefined, 'NOT_FOUND');
  });

  test('the same request sent twice counts once', async () => {
    const { id } = await request();
    const changeId = randomUUID();
    const body = { lines: [paid('menu', 50_000)], seen: null };
    await clerk.browser.ok('POST', `admin/requests/${id}/approve`, body, changeId);
    await clerk.browser.ok('POST', `admin/requests/${id}/approve`, body, changeId);
    expect(await sql('SELECT 1 FROM tenant_prices WHERE tenant_id = $1', [id])).toHaveLength(1);
  });

  test('the id of one change is not taken for another', async () => {
    const [{ id }, other] = [await request(), await request()];
    await approve(clerk, id, [paid('menu', 50_000)]);
    await approve(clerk, other.id, [paid('menu', 50_000)]);
    const [changeId, body] = [randomUUID(), { reason: 'Unpaid for months' }];
    await boss.browser.ok('POST', `admin/restaurants/${id}/visits`, body, changeId);
    for (const path of [`${id}/suspend`, `${other.id}/visits`]) {
      const res = await boss.browser.send('POST', `admin/restaurants/${path}`, body, changeId);
      expect([path, res.body.error?.code]).toEqual([path, 'CONFLICT']);
    }
    expect((await boss.browser.ok('GET', `admin/restaurants/${id}`)).status).toBe('active');
  });

  test('features that are not ready, or miss what they need, are refused', async () => {
    const { id } = await request();
    const path = `admin/requests/${id}/approve`;
    const lines = (...l: object[]) => ({ lines: l, seen: null });
    await boss.browser.refused('POST', path, lines(paid('bar', 1)), 'VALIDATION_FAILED');
    await boss.browser.refused('POST', path, lines(paid('qr', 40_000)), 'VALIDATION_FAILED');
    await boss.browser.refused('POST', path, lines(), 'VALIDATION_FAILED');
    await clerk.browser.refused('POST', path, lines(paid('orders', 60_000)), 'FORBIDDEN');
    await boss.browser.ok('POST', path, lines(paid('orders', 60_000)));
  });
});

describe('the limits of an admin', () => {
  test('prices', async () => {
    const { id } = await request();
    const path = `admin/requests/${id}/approve`;
    const at = (pricePaise: number) => ({ lines: [paid('menu', pricePaise)], seen: null });
    await clerk.browser.refused('POST', path, at(49_900), 'PRICE_NOT_ALLOWED');
    await clerk.browser.refused(
      'POST',
      path,
      { lines: [{ dockId: 'menu', kind: 'free' }], seen: null },
      'PRICE_NOT_ALLOWED',
    );
    await seller.browser.refused('POST', path, at(29_999), 'PRICE_NOT_ALLOWED');
    await helper.browser.refused('POST', path, at(50_000), 'FORBIDDEN');
    await seller.browser.ok('POST', path, at(30_000));
    // Only a superadmin goes below the lowest price.
    const { seen } = await boss.browser.ok('GET', `admin/restaurants/${id}`);
    await boss.browser.ok('POST', `admin/restaurants/${id}/plan`, {
      lines: [{ dockId: 'menu', kind: 'free' }],
      seen,
    });
  });

  test('what was agreed stays, without the right to change prices', async () => {
    const { id } = await request();
    const plan = `admin/restaurants/${id}/plan`;
    const trial = { dockId: 'menu', kind: 'trial', pricePaise: 50_000 };
    const seen = async () => (await boss.browser.ok('GET', `admin/restaurants/${id}`)).seen;
    await approve(boss, id, [paid('menu', 35_000)]);
    await assign(clerk.id, id);
    await assign(seller.id, id);
    for (const agreed of [
      paid('menu', 35_000),
      { dockId: 'menu', kind: 'free' },
      { ...trial, days: 5 },
    ]) {
      const now = await seen();
      if (agreed.kind !== 'paid') {
        await boss.browser.ok('POST', plan, { lines: [agreed], seen: now });
      }
      const toList = { lines: [paid('menu', 50_000)], seen: await seen() };
      await clerk.browser.refused('POST', plan, toList, 'PRICE_NOT_ALLOWED');
    }
    // Nor from paid to a trial. Adding a feature at its set price is still theirs.
    await boss.browser.ok('POST', plan, { lines: [paid('menu', 50_000)], seen: await seen() });
    const toTrial = { lines: [{ ...trial, days: 5 }], seen: await seen() };
    await clerk.browser.refused('POST', plan, toTrial, 'PRICE_NOT_ALLOWED');
    const more = { lines: [paid('menu', 50_000), paid('qr', 40_000)], seen: await seen() };
    await clerk.browser.ok('POST', plan, more);
    // With the right, all of it down to the lowest price.
    const less = { lines: [paid('menu', 30_000), paid('qr', 40_000)], seen: await seen() };
    await seller.browser.ok('POST', plan, less);
  });

  test('trials: a longest length, and one for each feature', async () => {
    const { id } = await request();
    const trial = (days: number) => ({ dockId: 'menu', kind: 'trial', pricePaise: 50_000, days });
    const path = `admin/requests/${id}/approve`;
    await clerk.browser.refused(
      'POST',
      path,
      { lines: [trial(15)], seen: null },
      'TRIAL_NOT_ALLOWED',
    );
    await seller.browser.refused(
      'POST',
      path,
      { lines: [trial(1)], seen: null },
      'TRIAL_NOT_ALLOWED',
    );
    await approve(clerk, id, [trial(14)]);
    const { seen } = await clerk.browser.ok('GET', `admin/restaurants/${id}`);
    const plan = `admin/restaurants/${id}/plan`;
    await clerk.browser.refused('POST', plan, { lines: [trial(14)], seen }, 'TRIAL_NOT_ALLOWED');
    await boss.browser.ok('POST', plan, { lines: [trial(30)], seen });
  });

  test('default prices, stops, suspension and the team', async () => {
    const { id } = await request();
    await approve(clerk, id, [paid('menu', 50_000)]);
    const because = { reason: 'Unpaid for months' };
    const given = {
      level: 'superadmin',
      mayApprove: true,
      mayChangePrices: true,
      trialDaysMax: 365,
      tenantIds: [],
    };
    for (const { browser, id: userId } of [clerk, seller, helper]) {
      for (const [path, body] of [
        ['prices/menu', { pricePaise: 1, floorPaise: 0, release: 'live' }],
        ['features/menu/stop', because],
        ['features/menu/start', because],
        [`restaurants/${id}/ordering/stop`, because],
        [`restaurants/${id}/ordering/start`, because],
        [`restaurants/${id}/messages`, { ...because, limit: 10 }],
        ['ordering/stop', because],
        ['ordering/start', because],
        [`restaurants/${id}/suspend`, because],
        [`restaurants/${id}/restore`, because],
        [`team/${userId}`, await rights(userId, { level: 'superadmin' })],
        ['team', { id: undefined, name: 'New', email: 'new@example.com', ...given }],
      ] as const) {
        const recordId = randomUUID();
        const sent = 'email' in body ? { ...body, id: recordId } : body;
        const res = await browser.send('POST', `admin/${path}`, sent, recordId);
        expect([path, res.body.error?.code]).toEqual([path, 'FORBIDDEN']);
      }
      await browser.refused('GET', 'admin/team', undefined, 'FORBIDDEN');
    }
  });

  test('restaurants of others do not exist for them', async () => {
    const { id } = await request('Hidden Cafe');
    await approve(clerk, id, [paid('menu', 50_000)]);
    const because = { reason: 'Just looking around' };
    await helper.browser.refused('GET', `admin/restaurants/${id}`, undefined, 'NOT_FOUND');
    await helper.browser.refused('GET', `admin/restaurants/${id}/history`, undefined, 'NOT_FOUND');
    await helper.browser.refused('POST', `admin/restaurants/${id}/visits`, because, 'NOT_FOUND');
    await seller.browser.refused(
      'POST',
      `admin/restaurants/${id}/plan`,
      { lines: [paid('menu', 40_000)], seen: null },
      'NOT_FOUND',
    );
    await seller.browser.refused(
      'POST',
      `admin/restaurants/${id}/suspend-advice`,
      because,
      'NOT_FOUND',
    );
    const list = await helper.browser.ok('GET', 'admin/restaurants');
    expect(list.restaurants).toEqual([]);
    expect((await helper.browser.ok('GET', 'admin/home')).totalPaise).toBe(0);
    await assign(helper.id, id);
    await helper.browser.ok('GET', `admin/restaurants/${id}`);
    // Seeing it gives no right to its prices.
    await helper.browser.refused(
      'POST',
      `admin/restaurants/${id}/plan`,
      { lines: [], seen: null },
      'FORBIDDEN',
    );
  });
});

describe('prices', () => {
  test('a finished feature is live by itself, and one that waits can be let go', async () => {
    const releases = async () => {
      const { list } = await boss.browser.ok('GET', 'admin/prices');
      return Object.fromEntries(
        list.map((l: { dockId: string; release: string }) => [l.dockId, l.release]),
      );
    };
    const now = await releases();
    expect(Object.keys(now)).toHaveLength(22);
    expect(now).toMatchObject({ billing: 'live', delivery: 'live', rewards: 'live' });
    const waits = ['outlets', 'games', 'bar', 'meal-plans', 'catering'];
    for (const id of waits) expect([id, now[id]]).toEqual([id, 'soon']);
    const bar = (release: string) =>
      boss.browser.ok('POST', 'admin/prices/bar', { pricePaise: null, floorPaise: null, release });
    await bar('live');
    expect(await releases()).toMatchObject({ bar: 'live', games: 'soon' });
    await bar('soon');
    const { id } = await request();
    await approve(boss, id, [paid('kitchen', 20_000)]);
  });

  test('a feature is released without a price, and each restaurant gets its own', async () => {
    const bare = (release: string) =>
      boss.browser.ok('POST', 'admin/prices/menu', { pricePaise: null, floorPaise: null, release });
    const old = await request();
    await approve(clerk, old.id, [paid('menu', 50_000)]);
    const before = await sql('SELECT * FROM tenant_prices WHERE tenant_id = $1', [old.id]);
    await boss.browser.refused(
      'POST',
      'admin/prices/menu',
      { pricePaise: 50_000, floorPaise: null, release: 'live' },
      'VALIDATION_FAILED',
    );
    // Nor is nothing a price to start from.
    await boss.browser.refused(
      'POST',
      'admin/prices/menu',
      { pricePaise: 0, floorPaise: 0, release: 'live' },
      'VALIDATION_FAILED',
    );
    await bare('live');
    try {
      const [a, b] = [await request(), await request()];
      const path = `admin/requests/${a.id}/approve`;
      const body = (line: object) => ({ lines: [line], seen: null });
      // No price, or nothing where Free was not chosen.
      for (const line of [
        { dockId: 'menu', kind: 'paid' },
        { dockId: 'menu', kind: 'trial', days: 14 },
        paid('menu', 0),
        { dockId: 'menu', kind: 'trial', days: 14, pricePaise: 0 },
      ]) {
        await boss.browser.refused('POST', path, body(line), 'VALIDATION_FAILED');
      }
      // Without a lowest price there is no limit to keep, so only a superadmin decides.
      for (const who of [clerk, seller]) {
        await who.browser.refused('POST', path, body(paid('menu', 50_000)), 'PRICE_NOT_ALLOWED');
      }
      await approve(boss, a.id, [paid('menu', 35_000)]);
      await approve(boss, b.id, [paid('menu', 72_500)]);
      for (const [id, nowPaise] of [
        [a.id, 35_000],
        [b.id, 72_500],
      ]) {
        expect(await boss.browser.ok('GET', `admin/restaurants/${id}`)).toMatchObject({ nowPaise });
      }
      // One that was approved before keeps its price, and its admin can still add to it.
      expect(await sql('SELECT * FROM tenant_prices WHERE tenant_id = $1', [old.id])).toEqual(
        before,
      );
      const { seen } = await clerk.browser.ok('GET', `admin/restaurants/${old.id}`);
      await clerk.browser.ok('POST', `admin/restaurants/${old.id}/plan`, {
        lines: [paid('menu', 50_000), paid('qr', 40_000)],
        seen,
      });
    } finally {
      await priceOf('menu', 50_000, 30_000);
    }
  });

  test('only a superadmin lets messages go out for a restaurant, up to a limit', async () => {
    const shop = await request();
    await approve(clerk, shop.id, [paid('menu', 50_000)]);
    const path = `admin/restaurants/${shop.id}/messages`;
    const body = { limit: 300, reason: 'Asked for it' };
    for (const who of [clerk, seller]) await who.browser.refused('POST', path, body, 'FORBIDDEN');
    for (const wrong of [{ ...body, limit: -1 }, { ...body, limit: 100_001 }, { limit: 300 }]) {
      await boss.browser.refused('POST', path, wrong, 'VALIDATION_FAILED');
    }
    await boss.browser.ok('POST', path, body);
    await boss.browser.refused('POST', path, body, 'CHANGED_MEANWHILE');
    expect(await boss.browser.ok('GET', `admin/restaurants/${shop.id}`)).toMatchObject({
      messages: { limit: 300, sent: 0, phone: null, problem: null },
    });
    expect(await sql('SELECT whatsapp_limit FROM tenants WHERE id = $1', [shop.id])).toEqual([
      { whatsapp_limit: 300 },
    ]);
  });

  test('a changed default price never changes an existing restaurant', async () => {
    const { id } = await request();
    await approve(clerk, id, [paid('menu', 50_000)]);
    const before = await sql('SELECT * FROM tenant_prices WHERE tenant_id = $1', [id]);
    await priceOf('menu', 90_000, 80_000);
    try {
      expect(await sql('SELECT * FROM tenant_prices WHERE tenant_id = $1', [id])).toEqual(before);
      const now = await clerk.browser.ok('GET', `admin/restaurants/${id}`);
      expect(now).toMatchObject({ nowPaise: 50_000, lines: [{ pricePaise: 50_000 }] });
      // Adding a feature leaves the agreed price alone, also below the new lowest one.
      await clerk.browser.ok('POST', `admin/restaurants/${id}/plan`, {
        lines: [paid('menu', 50_000), paid('qr', 40_000)],
        seen: now.seen,
      });
      expect(await clerk.browser.ok('GET', `admin/restaurants/${id}`)).toMatchObject({
        nowPaise: 90_000,
      });
    } finally {
      await priceOf('menu', 50_000, 30_000);
    }
  });

  test('changes are dated, and nobody overwrites what they have not seen', async () => {
    const { id } = await request();
    await approve(boss, id, [paid('menu', 50_000)]);
    const { seen } = await boss.browser.ok('GET', `admin/restaurants/${id}`);
    const plan = (price: number) => ({ lines: [paid('menu', price)], seen });
    await boss.browser.ok('POST', `admin/restaurants/${id}/plan`, plan(45_000));
    await boss.browser.refused(
      'POST',
      `admin/restaurants/${id}/plan`,
      plan(35_000),
      'CHANGED_MEANWHILE',
    );
    expect(
      await sql(
        'SELECT price_paise::int AS p FROM tenant_prices WHERE tenant_id = $1 ORDER BY created_at',
        [id],
      ),
    ).toEqual([{ p: 50_000 }, { p: 45_000 }]);
    const { entries } = await boss.browser.ok('GET', `admin/restaurants/${id}/history`);
    expect(entries[0]).toMatchObject({
      action: 'plan.changed',
      by: 'boss',
      details: { totalPaise: { from: 50_000, to: 45_000 } },
    });
  });

  test('a new price leaves a switch as the restaurant has it', async () => {
    const { id } = await request();
    await approve(boss, id, [paid('menu', 50_000)]);
    await sql('UPDATE tenant_docks SET enabled = false WHERE tenant_id = $1', [id]);
    const { seen } = await boss.browser.ok('GET', `admin/restaurants/${id}`);
    const plan = { lines: [paid('menu', 45_000)], seen };
    await boss.browser.ok('POST', `admin/restaurants/${id}/plan`, plan);
    expect((await boss.browser.ok('GET', `admin/restaurants/${id}`)).lines[0].on).toBe(false);
  });
});

describe('open screens of a restaurant', () => {
  const connections: LiveConnection[] = [];
  afterAll(() => connections.forEach((c) => c.close()));

  test('hear of a switch, a stop and a suspension at once', async () => {
    const { id, email } = await request();
    await approve(boss, id, [paid('menu', 50_000)]);
    await agree(id);
    const owner = await signIn(email);
    await owner.ok('POST', 'auth/select-tenant', { tenantId: id });
    const seen = { reloads: 0, notices: [] as LiveNotice[], signedOut: false };
    connections.push(
      connectLive({
        url: `http://127.0.0.1:${api.port}/api/live`,
        onReload: () => seen.reloads++,
        onChange: (notices) => seen.notices.push(...notices),
        onSignedOut: () => {
          seen.signedOut = true;
        },
        firstRetryMs: 50,
        fetch: (_, init) =>
          fetch(`http://127.0.0.1:${api.port}/api/live`, {
            ...init,
            headers: { ...(init?.headers as Record<string, string>), cookie: owner.cookie() },
          }),
      }),
    );
    const soon = (check: () => void) => vi.waitFor(check, { timeout: 4_000, interval: 10 });
    await soon(() => expect(seen.reloads).toBe(1));
    const state = async () => (await owner.ok('GET', 'docks/switches')).docks[0].state;

    // A trial that is over: past records stay readable, nothing new is saved.
    const page = await boss.browser.ok('GET', `admin/restaurants/${id}`);
    await boss.browser.ok('POST', `admin/restaurants/${id}/plan`, {
      lines: [{ dockId: 'menu', kind: 'trial', pricePaise: 50_000, days: 1 }],
      seen: page.seen,
    });
    await soon(() => expect(seen.notices).toEqual([{ kind: 'switches' }]));
    expect(await state()).toBe('on');
    await owner.ok('POST', 'docks/menu/items');
    await sql(`UPDATE tenant_docks SET trial_ends_at = now() WHERE tenant_id = $1`, [id]);
    expect(await state()).toBe('read_only');
    await owner.ok('GET', 'docks/menu/items');
    expect((await owner.send('POST', 'docks/menu/items')).status).toBe(403);
    // The restaurant cannot switch it back on by itself.
    expect((await owner.send('POST', 'docks/menu/enable')).status).toBe(403);
    await sql(`UPDATE tenant_docks SET trial_ends_at = NULL WHERE tenant_id = $1`, [id]);

    // Taken away: the same, until it is given back.
    const change = async (lines: object[]) => {
      const { seen: last } = await boss.browser.ok('GET', `admin/restaurants/${id}`);
      await boss.browser.ok('POST', `admin/restaurants/${id}/plan`, { lines, seen: last });
    };
    await change([]);
    await soon(() => expect(seen.notices).toHaveLength(2));
    expect(await state()).toBe('off');
    await owner.ok('GET', 'docks/menu/items');
    expect((await owner.send('POST', 'docks/menu/items')).status).toBe(403);
    expect((await owner.send('POST', 'docks/menu/enable')).status).toBe(403);
    expect((await boss.browser.ok('GET', `admin/restaurants/${id}`)).lines).toEqual([]);
    await change([paid('menu', 50_000)]);
    expect(await state()).toBe('on');
    await owner.ok('POST', 'docks/menu/items');
    await soon(() => expect(seen.notices).toHaveLength(3));
    seen.notices.length = 1;

    const stop = (stopped: boolean) =>
      boss.browser.ok('POST', `admin/features/menu/${stopped ? 'stop' : 'start'}`, {
        reason: 'A test of stops',
      });
    await stop(true);
    await soon(() => expect(seen.notices).toHaveLength(2));
    expect(await state()).toBe('stopped');
    expect((await boss.browser.ok('GET', 'admin/home')).stopped).toEqual(['menu']);
    await stop(false);
    await soon(() => expect(seen.notices).toHaveLength(3));
    expect(await state()).toBe('on');

    // An admin can only recommend it.
    await assign(clerk.id, id);
    const because = { reason: 'Looks like a fake restaurant' };
    await clerk.browser.ok('POST', `admin/restaurants/${id}/suspend-advice`, because);
    expect((await boss.browser.ok('GET', 'admin/home')).suspendAdvice).toMatchObject([
      { restaurantId: id, note: because.reason, by: 'clerk' },
    ]);
    await owner.ok('GET', 'docks/switches');
    const phone = new Browser();
    const { code } = await owner.ok('POST', 'docks/menu/code');
    const { visitId } = await phone.ok('POST', 'visits', { code });
    const line = await fetch(`http://127.0.0.1:${api.port}/api/visits/${visitId}/live`, {
      headers: { cookie: phone.cookie() },
    });
    let heard = '';
    void line.body
      ?.pipeThrough(new TextDecoderStream())
      .pipeTo(new WritableStream({ write: (text) => void (heard += text) }));
    await soon(() => expect(heard).toContain('reload'));
    await boss.browser.ok('POST', `admin/restaurants/${id}/suspend`, because);
    await soon(() => expect(seen.signedOut).toBe(true));
    // A diner's phone too, well before its next sign of life.
    await soon(() => expect(heard).toContain('visit_ended'));
    expect((await owner.send('GET', 'docks/switches')).status).toBe(401);
    expect((await boss.browser.ok('GET', 'admin/home')).suspendAdvice).toEqual([]);
    await boss.browser.ok('POST', `admin/restaurants/${id}/restore`, because);
    await owner.ok('GET', 'docks/switches');
    // Many waits in a row, each with its own limit: a busy machine needs more than 5 seconds.
  }, 30_000);
});

describe('ordering in the app', () => {
  const connections: AbortController[] = [];
  afterAll(() => connections.forEach((c) => c.abort()));

  /** A restaurant with its owner signed in, and one phone and one public page that listen. */
  async function open(name: string) {
    const { id, email } = await request(name);
    await approve(boss, id, [paid('menu', 50_000)]);
    await agree(id);
    const owner = await signIn(email);
    await owner.ok('POST', 'auth/select-tenant', { tenantId: id });
    const phone = new Browser();
    const { code } = await owner.ok('POST', 'docks/menu/code');
    const { visitId } = await phone.ok('POST', 'visits', { code });
    const listen = async (path: string) => {
      const stop = new AbortController();
      connections.push(stop);
      const res = await fetch(`http://127.0.0.1:${api.port}/api/${path}`, {
        headers: { cookie: phone.cookie() },
        signal: stop.signal,
      });
      let text = '';
      res.body
        ?.pipeThrough(new TextDecoderStream())
        .pipeTo(new WritableStream({ write: (part) => void (text += part) }))
        .catch(() => undefined);
      return () => [...text.matchAll(/event: reload/g)].length;
    };
    const heard = [await listen(`visits/${visitId}/live`), await listen(`public/${code}/live`)];
    const since = async () => (await owner.ok('GET', 'docks/switches')).orderingStoppedAt;
    const log = async () =>
      (
        await withClient(cluster.url('postgres', 'data'), (c) =>
          c.query(
            `SELECT action, details FROM activity_log
              WHERE tenant_id = $1 AND action LIKE 'platform.ordering%' ORDER BY at`,
            [id],
          ),
        )
      ).rows;
    return { id, heard: () => heard.map((h) => h()), since, log };
  }
  const soon = (check: () => void) => vi.waitFor(check, { timeout: 15_000, interval: 20 });
  const post = (path: string, reason = 'Orders arrive twice') =>
    boss.browser.ok('POST', `admin/${path}`, { reason });

  test('is turned off for one restaurant and for all, and open phones hear of it', async () => {
    const [here, there] = [await open('Here Cafe'), await open('There Cafe')];
    await soon(() => expect([...here.heard(), ...there.heard()]).toEqual([1, 1, 1, 1]));

    const switchHere = `restaurants/${here.id}/ordering`;
    await boss.browser.refused('POST', `admin/${switchHere}/stop`, {}, 'VALIDATION_FAILED');
    await post(`${switchHere}/stop`);
    const again = { reason: 'Once more please' };
    await boss.browser.refused('POST', `admin/${switchHere}/stop`, again, 'CHANGED_MEANWHILE');
    expect(await here.since()).toEqual(expect.any(String));
    expect(await there.since()).toBeNull();
    await soon(() => expect(here.heard()).toEqual([2, 2]));
    expect(there.heard()).toEqual([1, 1]);

    const page = await boss.browser.ok('GET', `admin/restaurants/${here.id}`);
    expect(page.ordering).toEqual({
      here: { since: await here.since(), by: 'boss', reason: 'Orders arrive twice' },
      everywhere: null,
    });
    const home = await boss.browser.ok('GET', 'admin/home');
    expect(home.ordering).toMatchObject({ everywhere: null, restaurants: [{ id: here.id }] });

    await post('ordering/stop', 'Something is wrong everywhere');
    expect(await there.since()).toEqual(expect.any(String));
    await soon(() => expect([...here.heard(), ...there.heard()]).toEqual([3, 3, 2, 2]));
    expect((await boss.browser.ok('GET', 'admin/home')).ordering.everywhere).toMatchObject({
      by: 'boss',
      reason: 'Something is wrong everywhere',
    });
    await post('ordering/start');
    // Its own switch is still off.
    expect(await here.since()).toEqual(expect.any(String));
    expect(await there.since()).toBeNull();
    await post(`${switchHere}/start`);
    expect(await here.since()).toBeNull();

    // In the restaurant's own log, without the reason, and in the history of the team with it.
    const everywhere = { everywhere: true };
    expect(await here.log()).toEqual([
      { action: 'platform.ordering_stopped', details: {} },
      { action: 'platform.ordering_stopped', details: everywhere },
      { action: 'platform.ordering_started', details: everywhere },
      { action: 'platform.ordering_started', details: {} },
    ]);
    expect(await there.log()).toHaveLength(2);
    const { entries } = await boss.browser.ok('GET', `admin/restaurants/${here.id}/history`);
    expect(entries.slice(0, 2)).toMatchObject([
      { action: 'ordering.started' },
      { action: 'ordering.stopped', note: 'Orders arrive twice', by: 'boss' },
    ]);
  }, 60_000);
});

describe('private data', () => {
  test('needs a reason, is logged on both sides, and ends', async () => {
    const [{ id }, other] = [await request(), await request()];
    await approve(clerk, id, [paid('menu', 50_000)]);
    await approve(clerk, other.id, [paid('menu', 50_000)]);
    const dataDb = openDatabase(cluster.url('flicker_app', 'data'));
    try {
      for (const [tenantId, name] of [
        [id, 'Counter'],
        [other.id, 'Not theirs'],
      ] as const) {
        await dataDb.withTenant({ tenantId }, async (tx) => {
          await tx.insert(data.outlets).values({ tenantId, id: randomUUID(), name });
        });
      }
      const path = `admin/restaurants/${id}`;
      const view = (visit: string) => clerk.browser.send('GET', `${path}/private/${visit}`);
      await clerk.browser.refused('POST', `${path}/visits`, { reason: ' ' }, 'VALIDATION_FAILED');
      expect((await view(randomUUID())).status).toBe(403);

      const visit = randomUUID();
      const reason = `Owner called: ${MARKER}`;
      await clerk.browser.ok('POST', `${path}/visits`, { reason }, visit);
      const seen = await view(visit);
      expect(seen.body).toMatchObject({ outlets: [{ name: 'Counter' }], devices: [], staff: [] });
      expect(JSON.stringify(seen.body)).not.toContain('Not theirs');

      // One person's visit to one restaurant.
      expect((await boss.browser.send('GET', `${path}/private/${visit}`)).status).toBe(403);
      const elsewhere = `admin/restaurants/${other.id}/private/${visit}`;
      expect((await clerk.browser.send('GET', elsewhere)).status).toBe(403);
      // An entry of another kind opens nothing.
      const advice = randomUUID();
      await clerk.browser.ok('POST', `${path}/suspend-advice`, { reason }, advice);
      expect((await view(advice)).status).toBe(403);

      const { entries } = await boss.browser.ok('GET', `${path}/history`);
      expect(entries).toContainEqual(
        expect.objectContaining({ action: 'restaurant.viewed', by: 'clerk', note: reason }),
      );
      const own = await dataDb.withTenant({ tenantId: id }, (tx) =>
        tx.select().from(data.activityLog).where(eq(data.activityLog.tenantId, id)),
      );
      expect(own.map((a) => [a.actorKind, a.action])).toContainEqual([
        'platform',
        'platform.data_viewed',
      ]);

      await sql(`ALTER TABLE admin_log DISABLE TRIGGER no_change`);
      await sql(`UPDATE admin_log SET at = now() - interval '31 minutes' WHERE id = $1`, [visit]);
      await sql(`ALTER TABLE admin_log ENABLE TRIGGER no_change`);
      expect((await view(visit)).status).toBe(403);
    } finally {
      await dataDb.close();
    }
    // What people typed is in the history, never in the server's log.
    expect(logs.join('\n')).not.toContain(MARKER);
  });
});

describe('the team', () => {
  const given = {
    level: 'admin',
    mayApprove: true,
    mayChangePrices: false,
    trialDaysMax: 7,
    tenantIds: [] as string[],
  };

  test('a superadmin adds someone, who signs in and gets exactly those rights', async () => {
    const { id: restaurant } = await request();
    await approve(boss, restaurant, [paid('menu', 50_000)]);
    const id = randomUUID();
    const body = { id, name: 'Meera', email: 'Meera@Example.com', ...given };
    await boss.browser.ok('POST', 'admin/team', { ...body, tenantIds: [restaurant] }, id);
    const meera = await signIn('meera@example.com');
    await meera.refused('GET', 'admin/me', undefined, 'UNAUTHORIZED');
    await setUpTwoStep(meera);
    expect(await meera.ok('GET', 'admin/me')).toMatchObject({
      name: 'Meera',
      level: 'admin',
      mayApprove: true,
      trialDaysMax: 7,
    });
    const { restaurants } = await meera.ok('GET', 'admin/restaurants');
    expect(restaurants.map((r: { id: string }) => r.id)).toEqual([restaurant]);
  });

  test('an address that is in use is refused', async () => {
    const { email } = await request();
    const id = randomUUID();
    const res = await boss.browser.send(
      'POST',
      'admin/team',
      { id, name: 'X', email, ...given },
      id,
    );
    expect(res.body.error.code).toBe('CONFLICT');
  });

  test('a change from an old page undoes nothing', async () => {
    const someone = await member('someone', { mayApprove: true });
    const path = `admin/team/${someone.id}`;
    const old = await rights(someone.id, { trialDaysMax: 3 });
    // They take on a restaurant while the page is open.
    const { id } = await request();
    await approve(someone, id, [paid('menu', 50_000)]);
    await boss.browser.ok('POST', path, old);
    await someone.browser.ok('GET', `admin/restaurants/${id}`);
    await boss.browser.refused('POST', path, old, 'CHANGED_MEANWHILE');
    const unassign = await rights(someone.id, { unassigned: [id] });
    await boss.browser.ok('POST', path, unassign);
    await someone.browser.refused('GET', `admin/restaurants/${id}`, undefined, 'NOT_FOUND');
  });

  test('the last superadmin stays', async () => {
    const path = `admin/team/${boss.id}`;
    const leaving = (changes: object) => rights(boss.id, changes);
    await boss.browser.refused('POST', path, await leaving({ level: 'admin' }), 'LAST_SUPERADMIN');
    await boss.browser.refused('POST', path, await leaving({ active: false }), 'LAST_SUPERADMIN');
    expect((await boss.browser.ok('GET', 'admin/me')).level).toBe('superadmin');
  });

  test('two superadmins cannot remove each other at once', async () => {
    const second = await member('second', { level: 'superadmin' });
    const [one, two] = [
      await rights(second.id, { active: false }),
      await rights(boss.id, { active: false }),
    ];
    const results = await Promise.all([
      boss.browser.send('POST', `admin/team/${second.id}`, one),
      second.browser.send('POST', `admin/team/${boss.id}`, two),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    await sql('UPDATE admin_members SET active = true, level = $2 WHERE user_id = $1', [
      boss.id,
      'superadmin',
    ]);
    // Whoever was taken off is signed out everywhere, and that may have been the boss.
    boss.browser = await signIn(boss.email);
    const code = generateTotpCode(boss.secret, computeTotpStep(Date.now()) + 1n);
    await boss.browser.ok('POST', 'auth/two-factor/verify-totp', { code });
  });
});

test('health shows the fault list, without what anybody typed', async () => {
  const health = await helper.browser.ok('GET', 'admin/health');
  expect(health.databases).toEqual({ control: 'ok', data: 'ok' });
  expect(health.report).toMatchObject({ ok: true, faults: [] });
  // This server has no backups to tell of.
  expect(health.backups).toBeNull();
  expect((await helper.browser.ok('GET', 'admin/home')).backupsOk).toBe(true);
});

describe('the setup cost', () => {
  const LINES = [paid('menu', 50_000)];
  const listed = (pricePaise: number, floorPaise: number) =>
    boss.browser.ok('POST', 'admin/prices/setup', { pricePaise, floorPaise });
  const at = (pricePaise: number, seen: string | null = null) => ({
    lines: LINES,
    seen: null as string | null,
    setup: { pricePaise, seen },
  });

  test('has a list price of its own, for new restaurants only', async () => {
    const prices = await boss.browser.ok('GET', 'admin/prices');
    expect(prices.setup).toBeNull();
    for (const who of [clerk, seller, helper]) {
      const body = { pricePaise: 5, floorPaise: 5 };
      await who.browser.refused('POST', 'admin/prices/setup', body, 'FORBIDDEN');
    }
    const upsideDown = { pricePaise: 5, floorPaise: 6 };
    await boss.browser.refused('POST', 'admin/prices/setup', upsideDown, 'VALIDATION_FAILED');
    await listed(500_000, 200_000);
    const { id } = await request();
    await clerk.browser.ok('POST', `admin/requests/${id}/approve`, at(500_000));
    await listed(900_000, 300_000);
    const now = await boss.browser.ok('GET', `admin/restaurants/${id}`);
    expect(now).toMatchObject({
      setup: { pricePaise: 500_000, paidPaise: 0 },
      setupList: { pricePaise: 900_000, floorPaise: 300_000 },
    });
    // The list price is no feature.
    const { list } = await boss.browser.ok('GET', 'admin/prices');
    expect(list.map((l: { dockId: string }) => l.dockId)).not.toContain('setup');
  });

  test('keeps the limits of an admin', async () => {
    await listed(500_000, 200_000);
    const { id } = await request();
    const path = `admin/requests/${id}/approve`;
    for (const price of [0, 499_900]) {
      await clerk.browser.refused('POST', path, at(price), 'PRICE_NOT_ALLOWED');
    }
    // Not to be left out by an old page either.
    const without = { lines: LINES, seen: null };
    await clerk.browser.refused('POST', path, without, 'PRICE_NOT_ALLOWED');
    await seller.browser.refused('POST', path, at(199_999), 'PRICE_NOT_ALLOWED');
    await seller.browser.ok('POST', path, at(200_000));

    await assign(clerk.id, id);
    const plan = `admin/restaurants/${id}/plan`;
    const { seen, setup } = await clerk.browser.ok('GET', `admin/restaurants/${id}`);
    const change = (pricePaise: number, seenSetup: string | null = setup.seen) => ({
      ...at(pricePaise, seenSetup),
      seen,
    });
    await clerk.browser.refused('POST', plan, change(500_000), 'PRICE_NOT_ALLOWED');
    // Nothing changed, and an old page.
    await boss.browser.refused('POST', plan, change(200_000), 'VALIDATION_FAILED');
    await boss.browser.refused('POST', plan, change(0, null), 'CHANGED_MEANWHILE');
    await boss.browser.ok('POST', plan, change(0));
    await boss.browser.refused('POST', plan, change(100), 'CHANGED_MEANWHILE');
    const { entries } = await boss.browser.ok('GET', `admin/restaurants/${id}/history`);
    expect(entries[0]).toMatchObject({
      action: 'plan.changed',
      details: { setupPaise: { from: 200_000, to: 0 } },
    });
  });

  test('of others does not exist for them', async () => {
    const { id } = await request();
    await boss.browser.ok('POST', `admin/requests/${id}/approve`, at(500_000));
    await helper.browser.refused('POST', `admin/restaurants/${id}/plan`, at(0), 'NOT_FOUND');
    const seen = await withClient(cluster.url('flicker_admin', 'control'), async (c) => {
      await c.query(`SELECT set_config('app.user_id', $1, false)`, [helper.id]);
      return (await c.query(`SELECT 1 FROM tenant_setup_prices WHERE tenant_id = $1`, [id])).rows;
    });
    expect(seen).toEqual([]);
  });
});

describe('payments recorded by hand', () => {
  const entry = (reference: string, over: object = {}) => ({
    amountPaise: 50_000,
    paidOn: '2026-01-05',
    reference,
    from: '2026-01-01',
    to: '2026-01-31',
    ...over,
  });
  const billing = (who: { browser: Browser }, id: string) =>
    who.browser.ok('GET', `admin/restaurants/${id}/billing`);
  const open = async (name: string) => {
    const { id } = await request(name);
    await approve(boss, id, [paid('menu', 50_000)]);
    return { id, path: `admin/restaurants/${id}/payments` };
  };

  test('the same payment, twice or from two screens at once, is one entry', async () => {
    const { id, path } = await open('Paying Cafe');
    const changeId = randomUUID();
    await boss.browser.ok('POST', path, entry('utr 1111'), changeId);
    await boss.browser.ok('POST', path, entry('utr 1111'), changeId);
    await boss.browser.ok('POST', path, entry('UTR1111'));
    const both = await Promise.all([
      boss.browser.send('POST', path, entry('UTR2222')),
      boss.browser.send('POST', path, entry('UTR2222')),
    ]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    await boss.browser.refused(
      'POST',
      path,
      entry('UTR1111', { amountPaise: 1 }),
      'REFERENCE_USED',
    );
    const found = await billing(boss, id);
    expect(found.payments.map((p: { reference: string }) => p.reference).sort()).toEqual([
      'UTR1111',
      'UTR2222',
    ]);
    const history = await boss.browser.ok('GET', `admin/restaurants/${id}/history`);
    expect(
      history.entries.filter((e: { action: string }) => e.action === 'payment.recorded'),
    ).toHaveLength(2);
  });

  test('a wrong entry is replaced or cancelled by a new one, never changed', async () => {
    const { id, path } = await open('Correcting Cafe');
    const first = randomUUID();
    await boss.browser.ok('POST', path, entry('UTR3333', { amountPaise: 90_000 }), first);
    const note = 'Typed the wrong amount';
    await boss.browser.refused(
      'POST',
      path,
      entry('UTR3333', { corrects: first }),
      'VALIDATION_FAILED',
    );
    const second = randomUUID();
    const fixed = entry('UTR3333', { corrects: first, note });
    await boss.browser.ok('POST', path, fixed, second);
    await boss.browser.ok('POST', path, fixed);
    await boss.browser.refused('POST', path, { ...fixed, amountPaise: 10 }, 'CHANGED_MEANWHILE');
    let found = await billing(boss, id);
    expect(found.payments).toHaveLength(2);
    expect(found.paidUntil).toBe('2026-01-31');
    await boss.browser.ok('POST', path, { ...fixed, corrects: second, amountPaise: 0 });
    found = await billing(boss, id);
    expect(found.payments).toHaveLength(3);
    expect(found.paidUntil).toBeNull();
    // Cancelled, so the reference can be used for a real payment.
    await boss.browser.ok('POST', path, entry('UTR3333'));
    await expect(sql('UPDATE tenant_payments SET amount_paise = 1')).rejects.toThrow();
    await expect(sql('DELETE FROM tenant_payments')).rejects.toThrow();
    await expect(
      sql(
        `INSERT INTO tenant_payments (tenant_id, id, amount_paise, paid_on, reference, period_from,
           period_to, recorded_by)
         VALUES ($1, $2, 5, '2026-01-01', 'UTR3333', '2026-01-01', '2026-01-02', $3)`,
        [id, randomUUID(), boss.id],
      ),
    ).rejects.toThrow('already recorded');
  });

  test('the setup cost is taken once, and never more than was agreed to', async () => {
    const { id } = await request('Setup Cafe');
    const path = `admin/restaurants/${id}/payments`;
    await boss.browser.ok('POST', `admin/requests/${id}/approve`, {
      lines: [paid('menu', 50_000)],
      seen: null,
      setup: { pricePaise: 500_000, seen: null },
    });
    const only = (reference: string, paise: number, over: object = {}) =>
      entry(reference, { amountPaise: paise, setupPaise: paise, from: null, to: null, ...over });
    // Not before the yes.
    await boss.browser.refused('POST', path, only('SET0', 500_000), 'VALIDATION_FAILED');
    await agree(id);
    for (const wrong of [
      only('SET1', 500_001),
      only('SET1', 500_000, { setupPaise: 0 }),
      only('SET1', 500_000, { from: '2026-01-01' }),
      // All of it for the setup, and days on top.
      only('SET1', 500_000, { from: '2026-01-01', to: '2026-01-31' }),
      only('SET1', 500_000, { amountPaise: 400_000 }),
    ]) {
      await boss.browser.refused('POST', path, wrong, 'VALIDATION_FAILED');
    }
    const part = randomUUID();
    await boss.browser.ok('POST', path, only('SET1', 300_000), part);
    await boss.browser.ok('POST', path, only('SET1', 300_000));
    await boss.browser.refused('POST', path, only('SET2', 200_001), 'VALIDATION_FAILED');
    await boss.browser.refused(
      'POST',
      `admin/restaurants/${id}/setup-start`,
      {},
      'CHANGED_MEANWHILE',
    );
    let found = await billing(boss, id);
    expect(found).toMatchObject({
      paidUntil: null,
      due: { months: 1, paise: 250_000, setupPaise: 200_000 },
      setup: { paise: 500_000, paidPaise: 300_000 },
    });

    // What was paid stays asked for, and nothing is added to it.
    const { seen, setup } = await boss.browser.ok('GET', `admin/restaurants/${id}`);
    const set = (pricePaise: number) => ({
      lines: [paid('menu', 50_000)],
      seen,
      setup: { pricePaise, seen: setup.seen },
    });
    const plan = `admin/restaurants/${id}/plan`;
    await boss.browser.refused('POST', plan, set(299_999), 'SETUP_PAID');
    await boss.browser.refused('POST', plan, set(500_001), 'SETUP_PAID');

    // A correction frees its own part, and a cancelled one is due again.
    const note = 'Typed the wrong amount';
    const second = randomUUID();
    const all = only('SET1', 500_000, { corrects: part, note });
    await boss.browser.ok('POST', path, all, second);
    found = await billing(boss, id);
    expect(found).toMatchObject({ due: { months: 1, paise: 50_000, setupPaise: 0 } });

    // Begun once it is paid, by whoever may record payments, and once. The owner hears of it.
    const start = `admin/restaurants/${id}/setup-start`;
    const other = await member('no-money', { level: 'admin' });
    await assign(other.id, id);
    await other.browser.refused('POST', start, {}, 'FORBIDDEN');
    expect(found.setup.startedAt).toBeNull();
    await boss.browser.ok('POST', start, {});
    await boss.browser.refused('POST', start, {}, 'CHANGED_MEANWHILE');
    expect((await billing(boss, id)).setup.startedAt).not.toBeNull();
    const news = emailAdapter.outbox.filter((m) => /started your setup/.test(m.subject));
    expect(news).toHaveLength(1);
    expect(news[0]?.text).toContain('refunded only if we cannot finish it');
    await boss.browser.ok('POST', path, only('SET1', 0, { corrects: second, note }));
    found = await billing(boss, id);
    expect(found).toMatchObject({
      due: { paise: 550_000, setupPaise: 500_000 },
      setup: { paidPaise: 0 },
    });
  });

  test('what is due shows, and nothing is switched off', async () => {
    const { id, path } = await open('Due Cafe');
    expect(await billing(boss, id)).toMatchObject({
      monthPaise: 0,
      offeredPaise: 50_000,
      due: null,
    });
    await agree(id);
    const before = await billing(boss, id);
    expect(before).toMatchObject({
      paidUntil: null,
      monthPaise: 50_000,
      offeredPaise: null,
      due: { months: 1 },
    });
    const today = dayInIndia(Date.now());
    await boss.browser.ok('POST', path, entry('UTR4444', { from: today, to: today }));
    expect(await billing(boss, id)).toMatchObject({ paidUntil: today, due: null });
    expect((await boss.browser.ok('GET', `admin/restaurants/${id}`)).status).toBe('active');
  });

  test('only with that right, only for their restaurants', async () => {
    const { id, path } = await open('Guarded Cafe');
    for (const over of [
      { from: '9999-12-01', to: '9999-12-31' },
      { from: '0206-01-01', to: '0206-01-31' },
      { paidOn: '2024-12-31' },
    ]) {
      await boss.browser.refused('POST', path, entry('UTR8888', over), 'VALIDATION_FAILED');
    }
    const unsaveable = entry('UTR7777', { corrects: randomUUID(), note: 'Wrong one\0' });
    await boss.browser.refused('POST', path, unsaveable, 'VALIDATION_FAILED');
    await boss.browser.refused(
      'POST',
      path,
      entry('UTR5555', { paidOn: '2999-01-01' }),
      'VALIDATION_FAILED',
    );
    await clerk.browser.refused('POST', path, entry('UTR5555'), 'FORBIDDEN');
    const cashier = await member('cashier', { mayApprove: false });
    await cashier.browser.refused('GET', `admin/restaurants/${id}/billing`, undefined, 'NOT_FOUND');
    await boss.browser.ok('POST', `admin/team/${cashier.id}`, {
      ...(await rights(cashier.id, {})),
      mayRecordPayments: true,
    });
    await cashier.browser.refused('POST', path, entry('UTR5555'), 'NOT_FOUND');
    await assign(cashier.id, id);
    await cashier.browser.ok('POST', path, entry('UTR5555'));
    // Looking needs no right, only the restaurant. Adding does.
    await assign(helper.id, id);
    await helper.browser.ok('GET', `admin/restaurants/${id}/billing`);
    await helper.browser.refused('POST', path, entry('UTR6666'), 'FORBIDDEN');
  });

  test('reusing X-Record-Id with a different payment conflicts, same reference works across restaurants, and pending is refused', async () => {
    const first = await open('Replay One');
    const second = await open('Replay Two');
    const pending = await request('Pending Cafe');
    await boss.browser.refused(
      'POST',
      `admin/restaurants/${pending.id}/payments`,
      entry('UTRPEND1'),
      'NOT_FOUND',
    );
    const key = randomUUID();
    const payload = entry('UTRSAME1');
    await boss.browser.ok('POST', first.path, payload, key);
    await boss.browser.ok('POST', first.path, payload, key);
    await boss.browser.refused(
      'POST',
      first.path,
      entry('UTRSAME1', { amountPaise: 12_345 }),
      'CONFLICT',
      key,
    );
    // Same reference on a different restaurant is allowed.
    await boss.browser.ok('POST', second.path, entry('UTRSAME1'));
    // Different note on duplicate-reference retry is refused.
    const fixId = randomUUID();
    await boss.browser.ok(
      'POST',
      first.path,
      entry('UTRSAME1', { corrects: key, note: 'First reason' }),
      fixId,
    );
    await boss.browser.refused(
      'POST',
      first.path,
      entry('UTRSAME1', { corrects: key, note: 'Other reason' }),
      'CHANGED_MEANWHILE',
    );
    await boss.browser.refused(
      'POST',
      first.path,
      entry('UTRSAME1', { corrects: key, note: 'Other reason' }),
      'CONFLICT',
      fixId,
    );
  });

  test('tenant_payments RLS and check constraints hold at the database level', async () => {
    const first = await open('DB Guard One');
    const second = await open('DB Guard Two');
    const p1 = randomUUID();
    await boss.browser.ok('POST', first.path, entry('UTRDB001'), p1);

    // flicker_app cannot read or insert tenant_payments.
    await withClient(cluster.url('flicker_app', 'control'), async (c) => {
      await expect(c.query('SELECT * FROM tenant_payments')).rejects.toMatchObject({
        code: '42501',
      });
      await expect(
        c.query(
          `INSERT INTO tenant_payments (tenant_id, id, amount_paise, paid_on, reference, period_from, period_to, recorded_by)
           VALUES ($1, $2, 100, '2026-01-01', 'UTRAPP01', '2026-01-01', '2026-01-02', $3)`,
          [first.id, randomUUID(), boss.id],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    });

    // Assigned admin without may_record_payments cannot INSERT, and recorded_by spoofing is denied.
    await assign(helper.id, first.id);
    await withClient(cluster.url('flicker_admin', 'control'), async (c) => {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.user_id', $1, true)`, [helper.id]);
      await expect(
        c.query(
          `INSERT INTO tenant_payments (tenant_id, id, amount_paise, paid_on, reference, period_from, period_to, recorded_by)
           VALUES ($1, $2, 100, '2026-01-01', 'UTRHLP01', '2026-01-01', '2026-01-02', $3)`,
          [first.id, randomUUID(), helper.id],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK');

      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.user_id', $1, true)`, [boss.id]);
      await expect(
        c.query(
          `INSERT INTO tenant_payments (tenant_id, id, amount_paise, paid_on, reference, period_from, period_to, recorded_by)
           VALUES ($1, $2, 100, '2026-01-01', 'UTRSPOOF', '2026-01-01', '2026-01-02', $3)`,
          [first.id, randomUUID(), helper.id],
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await c.query('ROLLBACK');
    });

    // Self-correction, cross-tenant corrects FK, and whitespace-only note fail at DB level.
    const selfId = randomUUID();
    await expect(
      sql(
        `INSERT INTO tenant_payments (tenant_id, id, amount_paise, paid_on, reference, period_from, period_to, corrects, note, recorded_by)
         VALUES ($1, $2, 100, '2026-01-01', 'UTRSELF1', '2026-01-01', '2026-01-02', $2, 'Self fix', $3)`,
        [first.id, selfId, boss.id],
      ),
    ).rejects.toThrow();
    await expect(
      sql(
        `INSERT INTO tenant_payments (tenant_id, id, amount_paise, paid_on, reference, period_from, period_to, corrects, note, recorded_by)
         VALUES ($1, $2, 100, '2026-01-01', 'UTRXTEN1', '2026-01-01', '2026-01-02', $3, 'Cross fix', $4)`,
        [second.id, randomUUID(), p1, boss.id],
      ),
    ).rejects.toThrow();
    await expect(
      sql(
        `INSERT INTO tenant_payments (tenant_id, id, amount_paise, paid_on, reference, period_from, period_to, corrects, note, recorded_by)
         VALUES ($1, $2, 100, '2026-01-01', 'UTRWS001', '2026-01-01', '2026-01-02', $3, '     ', $4)`,
        [first.id, randomUUID(), p1, boss.id],
      ),
    ).rejects.toThrow();
  });
});

describe('removing a feature', () => {
  afterEach(() => {
    openInMenu = () => [];
  });

  test('shows the unfinished work first, and stops if it cannot be read', async () => {
    const { id } = await request('Busy Cafe');
    await approve(boss, id, [paid('menu', 50_000)]);
    const at = `admin/restaurants/${id}`;
    const { seen } = await boss.browser.ok('GET', at);
    const gone = { lines: [], seen };
    openInMenu = () => ({ items: [], total: 3 });
    await boss.browser.refused('POST', `${at}/plan`, gone, 'OPEN_WORK');
    await boss.browser.refused(
      'POST',
      `${at}/plan`,
      { ...gone, openSeen: { menu: 2 } },
      'OPEN_WORK',
    );
    expect(await boss.browser.ok('GET', `${at}/open-work?dock=menu`)).toEqual({
      docks: [{ dockId: 'menu', open: 3 }],
    });
    await assign(clerk.id, id);
    await clerk.browser.refused('GET', `${at}/open-work?dock=menu`, undefined, 'FORBIDDEN');
    openInMenu = () => {
      throw new Error('broken');
    };
    await boss.browser.refused(
      'POST',
      `${at}/plan`,
      { ...gone, openSeen: { menu: 99 } },
      'OPEN_WORK_UNREADABLE',
    );
    expect((await boss.browser.ok('GET', at)).lines).toHaveLength(1);
    openInMenu = () => ({ items: [], total: 3 });
    await boss.browser.ok('POST', `${at}/plan`, { ...gone, openSeen: { menu: 3 } });
    expect((await boss.browser.ok('GET', at)).lines).toEqual([]);
  });
});

test('someone taken off the team and put back signs in again', async () => {
  const back = await member('back', {});
  await back.browser.ok('GET', 'admin/me');
  for (const active of [false, true]) {
    await boss.browser.ok('POST', `admin/team/${back.id}`, await rights(back.id, { active }));
  }
  await back.browser.refused('GET', 'admin/me', undefined, 'UNAUTHORIZED');
  const again = await signIn(back.email);
  // The next code: each one works once.
  const code = generateTotpCode(back.secret, computeTotpStep(Date.now()) + 1n);
  await again.ok('POST', 'auth/two-factor/verify-totp', { code });
  await again.ok('GET', 'admin/me');
});
