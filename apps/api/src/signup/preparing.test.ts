import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { kitchenConsumer, kitchenDock } from '@flicker/dock-kitchen';
import { menuDock } from '@flicker/dock-menu';
import { ordersDock, ordersEventConsumer } from '@flicker/dock-orders';
import { qrDock, qrEventConsumer } from '@flicker/dock-qr';
import { tablesConsumer, tablesDock } from '@flicker/dock-tables';
import { createLogger } from '@flicker/station';
import {
  computeTotpStep,
  createTestEmailAdapter,
  decodeBase32,
  generateTotpCode,
} from '@flicker/station/auth';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { startApi, type RunningApi } from '../start';

vi.setConfig({ testTimeout: 60_000 });
const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const ORIGIN = 'https://app.flicker.example.com';
const emailAdapter = createTestEmailAdapter();
const ALL = ['menu', 'orders', 'tables', 'kitchen', 'qr'];
const docks = [menuDock, ordersDock, tablesDock, kitchenDock, qrDock];
let api: RunningApi;
let boss: Browser;

class Browser {
  readonly jar = new Map<string, string>();
  readonly ip = [10, 2, ...crypto.getRandomValues(new Uint8Array(2))].join('.');
  /** What the app of an open tab from before T-120 still sends. */
  preparing = false;
  /** The restaurant that the screen shows. */
  shows: string | undefined;
  async send(method: string, path: string, body?: object) {
    const id = (body as { id?: string } | undefined)?.id ?? randomUUID();
    const res = await fetch(`http://127.0.0.1:${api.port}/api/${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        'cf-connecting-ip': this.ip,
        ...(this.preparing ? { 'x-preparing': '1' } : {}),
        ...(this.shows !== undefined ? { 'x-restaurant': this.shows } : {}),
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
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json: any = text.startsWith('{') ? JSON.parse(text) : text;
    return { status: res.status, body: json };
  }
  async ok(method: string, path: string, body?: object) {
    const res = await this.send(method, path, body);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  }
  async code(method: string, path: string, body?: object): Promise<string | undefined> {
    return (await this.send(method, path, body)).body.error?.code;
  }
}

const sql = (text: string, values: unknown[] = [], database: 'control' | 'data' = 'control') =>
  withClient(cluster.url('postgres', database), async (c) => (await c.query(text, values)).rows);

async function enter(email: string, way: 'signup' | 'email-otp' = 'signup'): Promise<Browser> {
  const browser = new Browser();
  await browser.ok('POST', `auth/${way}/send`, { email });
  const otp = await vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(emailAdapter.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined) throw new Error('No code yet');
    return code;
  });
  await browser.ok('POST', `auth/${way}/verify`, { email, otp });
  return browser;
}

/** Someone whose request waits. */
async function waiting(dockIds: readonly string[] = ALL) {
  const browser = await enter(`person-${randomUUID()}@example.com`);
  const id = randomUUID();
  await browser.ok('POST', 'signup/request', {
    id,
    restaurantName: 'Test Cafe',
    city: 'Pune',
    legal: {
      legalName: 'Sample Foods',
      address: '1 Sample Road, Pune 411001',
      gstin: '27ABCDE1234F1Z0',
      fssai: '10000000000001',
    },
    contactName: 'Asha',
    businessType: 'cafe',
    dockIds,
    agreed: true,
    termsVersion: '1',
    privacyVersion: '1',
  });
  return { browser, id };
}
type Line = { kind: 'paid' | 'free' } | { kind: 'trial'; days: number };
/** The owner's yes to the price and the terms. Nothing works before it. */
async function sayYes(browser: Browser) {
  const { offer } = await browser.ok('GET', 'agreement');
  await browser.ok('POST', 'agreement', {
    agreed: true,
    seen: offer.seen,
    seenSetup: offer.seenSetup,
    terms: offer.versions.terms,
    privacy: offer.versions.privacy,
    refunds: offer.versions.refunds,
  });
}

const approve = (id: string, lines: Record<string, Line>) =>
  boss.ok('POST', `admin/requests/${id}/approve`, {
    lines: Object.entries(lines).map(([dockId, line]) => ({
      dockId,
      ...(line.kind === 'free' ? {} : { pricePaise: 100_00 }),
      ...line,
    })),
    seen: null,
  });
const allPaid = Object.fromEntries(ALL.map((id) => [id, { kind: 'paid' } as Line]));

const addTable = (id = randomUUID()) => ({
  id: randomUUID(),
  tables: [{ id, name: 'T1', sectionId: null, seats: 4 }],
});
interface Task {
  readonly title: string;
  readonly href: string;
  readonly done: boolean;
}
const doneOf = ({ tasks }: { tasks: Task[] }) =>
  Object.fromEntries(tasks.map((task) => [task.href, task.done]));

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
    name: 'Sample Name',
    logger: createLogger({ write: () => undefined }),
    port: 0,
    docks,
    eventConsumers: [ordersEventConsumer, tablesConsumer, kitchenConsumer, qrEventConsumer],
  });
  const id = randomUUID();
  await sql(
    `INSERT INTO auth_users (id, email, email_verified, name, account_kind)
     VALUES ($1, 'boss@example.com', true, 'Boss', 'admin')`,
    [id],
  );
  await sql(`INSERT INTO admin_members (user_id, level) VALUES ($1, 'superadmin')`, [id]);
  boss = await enter('boss@example.com', 'email-otp');
  const { totpURI } = await boss.ok('POST', 'auth/two-factor/setup');
  const secret = decodeBase32(new URL(totpURI).searchParams.get('secret') ?? '');
  await boss.ok('POST', 'auth/two-factor/confirm', {
    code: generateTotpCode(secret, computeTotpStep(Date.now())),
  });
  for (const page of ['terms', 'privacy']) {
    await boss.ok('POST', `admin/site/${page}`, { body: 'Sample text', seen: 0 });
  }
  for (const dockId of ALL) {
    await boss.ok('POST', `admin/prices/${dockId}`, {
      pricePaise: 100_00,
      floorPaise: 100_00,
      release: 'live',
    });
  }
}, 120_000);
afterAll(async () => {
  await api.stop();
});

// Until T-120 an owner could prepare menu, tables, codes and staff while the request waited (T-065,
// T-088). The owner of Flicker reversed that on 31 December 2026: before approval they only ask.
describe('before the approval', () => {
  const changes = (): [string, string, object?][] => [
    ['POST', 'docks/menu/categories', { id: randomUUID(), record: { name: 'Drinks' } }],
    ['POST', 'docks/tables/tables', addTable()],
    [
      'POST',
      'docks/kitchen/stations',
      {
        id: randomUUID(),
        name: 'Bar',
        targetMinutes: 5,
        screen: true,
        slip: false,
        spoken: false,
      },
    ],
    ['POST', 'docks/qr/places/codes', { placeIds: [randomUUID()] }],
    [
      'POST',
      'docks/orders/orders',
      { id: randomUUID(), channel: 'dine_in', note: null, lines: [] },
    ],
    ['POST', 'staff', { id: randomUUID(), name: 'Ravi', role: 'waiter', pin: '7261' }],
    ['PATCH', 'settings/orders', { counterPayFirst: false }],
    ['POST', 'docks/menu/enable', {}],
    ['POST', 'customers/search', {}],
    ['POST', 'export', {}],
    ['GET', 'docks/menu'],
    ['GET', 'docks/tables'],
    ['GET', 'staff'],
    ['GET', 'activity'],
    ['GET', 'signup/setup'],
    ['GET', 'plan'],
  ];

  test.each([false, true])(
    'an owner only asks: nothing opens and nothing is saved, old tab: %s',
    async (preparing) => {
      const { browser, id } = await waiting();
      browser.preparing = preparing;
      expect(
        (await browser.send('POST', 'auth/select-tenant', { tenantId: id })).status,
      ).toBeGreaterThanOrEqual(400);
      for (const [method, path, body] of changes()) {
        const res = await browser.send(method, path, body);
        expect([path, res.status >= 400 && res.status < 500]).toEqual([path, true]);
      }
      for (const table of ['dk_menu_categories', 'dk_tables_tables', 'staff']) {
        const rows = await sql(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [id], 'data');
        expect([table, rows]).toEqual([table, []]);
      }
      // What they asked for can still be read, and the question of the team answered.
      expect((await browser.ok('GET', 'signup')).restaurant).toMatchObject({ id, state: 'new' });
    },
  );

  test('once approved and agreed to, the setup list and everything on it opens', async () => {
    const { browser, id } = await waiting();
    await approve(id, allPaid);
    await browser.ok('POST', 'auth/select-tenant', { tenantId: id });
    // Open once the owner has agreed to the price.
    expect((await browser.send('GET', 'docks/tables')).status).toBe(403);
    await sayYes(browser);
    const first = await browser.ok('GET', 'signup/setup');
    expect(first.restaurant).toBe('Test Cafe');
    expect(doneOf(first)).toMatchObject({
      '#/d/menu/items': false,
      '#/d/tables/plan': false,
      '#/d/kitchen/stations': true,
      '#/d/qr/places': false,
      '#/settings/staff': false,
      '#/setup/questions': false,
    });
    expect(first.tasks.slice(-3)).toMatchObject([
      { href: '#/d/orders/pad/practice', done: false },
      { href: '#/d/tables/floor/practice', done: false },
      { href: '#/d/qr/places/practice', done: false },
    ]);
    const tableId = randomUUID();
    await browser.ok('POST', 'docks/tables/tables', addTable(tableId));
    await browser.ok('POST', 'staff', {
      id: randomUUID(),
      name: 'Ravi',
      role: 'waiter',
      pin: '7261',
    });
    await browser.ok('POST', 'docks/qr/places/codes', { placeIds: [tableId] });
    expect(doneOf(await browser.ok('GET', 'signup/setup'))).toMatchObject({
      '#/d/tables/plan': true,
      '#/d/qr/places': true,
      '#/settings/staff': true,
    });
    // Done once every question has an answer, also one that stays as it was.
    for (const { dockId, questions } of (await browser.ok('GET', 'signup/setup')).steps) {
      for (const { key, value } of questions) {
        await browser.ok('PATCH', `settings/${dockId}`, { [key]: value });
      }
    }
    expect(doneOf(await browser.ok('GET', 'signup/setup'))).toMatchObject({
      '#/setup/questions': true,
    });
  });

  test('a save goes only into the restaurant on the screen', async () => {
    const { browser, id } = await waiting();
    await approve(id, allPaid);
    await browser.ok('POST', 'auth/select-tenant', { tenantId: id });
    await sayYes(browser);
    browser.shows = id;
    await browser.ok('POST', 'docks/tables/tables', addTable());
    browser.shows = randomUUID();
    const refused = await browser.send('POST', 'docks/tables/tables', addTable());
    expect(refused).toMatchObject({ status: 409, body: { error: { code: 'OTHER_RESTAURANT' } } });
    expect(await browser.code('PATCH', 'settings/orders', { counterPayFirst: false })).toBe(
      'OTHER_RESTAURANT',
    );
    browser.shows = id;
    expect((await browser.ok('GET', 'docks/tables')).tables).toHaveLength(1);
  });
});

const indiaToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

describe('the plan', () => {
  test('says what is on trial, until when, and the total, but no single price', async () => {
    const { browser, id } = await waiting(['menu', 'orders', 'kitchen']);
    await approve(id, {
      menu: { kind: 'paid' },
      orders: { kind: 'trial', days: 14 },
      kitchen: { kind: 'free' },
    });
    await browser.ok('POST', 'auth/select-tenant', { tenantId: id });
    const plan = await browser.ok('GET', 'plan');
    expect(plan).toEqual({
      restaurant: 'Test Cafe',
      features: [
        { dockId: 'menu', name: 'Menu', trial: null, lastDay: null },
        {
          dockId: 'orders',
          name: 'Orders',
          trial: { endsAt: expect.any(String), over: false },
          lastDay: null,
        },
        { dockId: 'kitchen', name: 'Kitchen', trial: null, lastDay: null },
      ],
      // Nobody has agreed to it yet.
      monthPaise: null,
      offeredPaise: 100_00,
      setup: { paise: 0, paidPaise: 0, offeredPaise: null },
      afterTrialPaise: 200_00,
      paidUntil: null,
      due: null,
    });
    const days = (new Date(plan.features[1].trial.endsAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(12.9);
    expect(days).toBeLessThan(15.1);

    const today = indiaToday();
    await sql(
      `INSERT INTO tenant_payments (tenant_id, id, amount_paise, paid_on, reference, period_from, period_to, recorded_by)
       SELECT $1, $2, 10000, $3::date, 'TEST-0001', $3::date, $3::date + 29, user_id FROM admin_members LIMIT 1`,
      [id, randomUUID(), today],
    );
    const [end] = await sql(`SELECT ($1::date + 29)::text AS day`, [today]);
    expect((await browser.ok('GET', 'plan')).paidUntil).toBe(end.day);

    // Another owner sees their own.
    const other = await waiting(['menu']);
    await approve(other.id, { menu: { kind: 'free' } });
    await other.browser.ok('POST', 'auth/select-tenant', { tenantId: other.id });
    expect(await other.browser.ok('GET', 'plan')).toMatchObject({
      features: [{ dockId: 'menu' }],
      monthPaise: 0,
      offeredPaise: null,
      paidUntil: null,
    });
  });

  test('the database gives each person only their own restaurants, and no names or notes', async () => {
    const [mine, theirs] = [await waiting(['menu']), await waiting(['menu'])];
    for (const { id } of [mine, theirs]) await approve(id, { menu: { kind: 'paid' } });
    const [{ user_id: userId }] = await sql(
      `SELECT user_id FROM tenant_members WHERE tenant_id = $1`,
      [mine.id],
    );
    const asOwner = (text: string) =>
      withClient(cluster.url('flicker_auth', 'control'), async (c) => {
        await c.query(`SELECT set_config('app.user_id', $1, false)`, [userId]);
        return (await c.query(text)).rows;
      });
    const own = await asOwner('SELECT DISTINCT tenant_id FROM tenant_prices');
    expect(own).toEqual([{ tenant_id: mine.id }]);
    for (const [table, column] of [
      ['tenant_prices', '*'],
      ['tenant_payments', 'reference'],
      ['tenant_payments', 'note'],
      ['tenant_payments', 'recorded_by'],
    ]) {
      await expect(asOwner(`SELECT ${column} FROM ${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });

  test('is the owner’s alone, also when a till is used', async () => {
    const { browser, id } = await waiting(['menu']);
    await approve(id, { menu: { kind: 'paid' } });
    await browser.ok('POST', 'auth/select-tenant', { tenantId: id });
    const staffId = randomUUID();
    await browser.ok('POST', 'staff', { id: staffId, name: 'Mira', role: 'manager', pin: '7261' });
    await browser.ok('GET', 'signup/setup');
    const { outlets } = await browser.ok('GET', 'outlets');
    await browser.ok('POST', 'staff', {
      id: randomUUID(),
      name: 'Asha',
      role: 'owner',
      pin: '4826',
    });
    const till = new Browser();
    for (const [name, value] of browser.jar) till.jar.set(name, value);
    await till.ok('POST', 'devices', { id: randomUUID(), name: 'Till', outletId: outlets[0].id });
    await till.ok('POST', 'staff-session', { staffId, pin: '7261' });
    expect(await till.code('GET', 'plan')).toBe('FORBIDDEN');
  });
});
