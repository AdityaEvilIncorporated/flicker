import { randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { defineDock, type DockDefinition, type DockManifest } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import {
  computeTotpStep,
  createTestEmailAdapter,
  decodeBase32,
  generateTotpCode,
} from '@flicker/station/auth';
import type { LiveNotice } from '@flicker/station/live';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { addDays, dayInIndia } from '../admin/billing';
import { startApi, type RunningApi } from '../start';
import { createDuesJob, type DuesJob } from './job';

const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const emailAdapter = createTestEmailAdapter();
const HOUR = 60 * 60_000;
const today = dayInIndia(Date.now());
const noon = new Date(`${today}T12:00:00+05:30`).getTime();
const midnight = (day: string) => new Date(`${day}T00:00:00+05:30`).getTime();

let api: RunningApi;
let jobs: Database;
let dataDb: Database;
let clock = noon;
const heard: [string, LiveNotice][] = [];

const dock = (id: string, number: number, over: Partial<DockManifest> = {}): DockDefinition =>
  defineDock({
    manifest: {
      id,
      number,
      name: id,
      screens: [],
      tables: [],
      capabilities: { provides: [], requires: [] },
      requiresDocks: [],
      events: { sends: [], consumes: [] },
      settings: {},
      setupQuestions: [],
      offline: { mode: 'none', qrSupported: false },
      behaviour: { alone: 'Works.', whenOff: 'Stops.' },
      ...over,
    },
    whenReadOnly: { finishes: ['POST /close/:id'] },
    registerRoutes(app) {
      app.get('/items', (c) => c.json({ ok: true }));
      app.post('/items', (c) => c.json({ ok: true }, 201));
      app.post('/close/:id', (c) => c.json({ ok: true }));
    },
    openItems: async () => [],
  });

class Browser {
  readonly jar = new Map<string, string>();
  readonly ip = `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  async send(method: string, path: string, body?: object) {
    const res = await fetch(`http://127.0.0.1:${api.port}/api/${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        'cf-connecting-ip': this.ip,
        ...(method !== 'GET' ? { 'x-record-id': randomUUID() } : {}),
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
  async ok(method: string, path: string, body?: object) {
    const res = await this.send(method, path, body);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  }
  async refused(method: string, path: string, body: object | undefined, code: string) {
    const res = await this.send(method, path, body);
    expect([path, res.body.error?.code]).toEqual([path, code]);
  }
}

const sql = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'control'), async (c) => (await c.query(text, values)).rows);
/** The database dates a price itself, so an old one needs its triggers off. */
const oldPrice = (values: unknown[]) =>
  withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query(`SET session_replication_role = replica`);
    await c.query(
      `INSERT INTO tenant_prices (tenant_id, id, dock_id, kind, price_paise, trial_ends_at, set_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      values,
    );
  });
/** The owner's yes to everything on the price sheet so far, on a day of our choice. */
const sayYes = (tenantId: string, at: Date) =>
  withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query(`SET session_replication_role = replica`);
    await c.query(
      `INSERT INTO tenant_agreements (tenant_id, id, accepted_by, accepted_email, price_id, features,
         month_paise, after_trials_paise, terms_version, privacy_version, legal_id, created_at)
       SELECT $1, gen_random_uuid(), gen_random_uuid(), 'owner@example.com', p.id, '[]', 0, 0, 1, 1,
              gen_random_uuid(), $2
         FROM tenant_prices p WHERE p.tenant_id = $1 ORDER BY p.created_at DESC, p.id DESC LIMIT 1`,
      [tenantId, at],
    );
  });
const activity = (id: string) =>
  withClient(cluster.url('postgres', 'data'), async (c) =>
    (
      await c.query(
        `SELECT action, details FROM activity_log WHERE tenant_id = $1 ORDER BY at, id`,
        [id],
      )
    ).rows.map((r) => [r.action, r.details]),
  );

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

async function member(level: 'superadmin' | 'admin', rights: string[] = []) {
  const id = randomUUID();
  const email = `${id}@example.com`;
  await sql(
    `INSERT INTO auth_users (id, email, email_verified, name, account_kind) VALUES ($1, $2, true, 'Team', 'admin')`,
    [id, email],
  );
  await sql(
    `INSERT INTO admin_members (user_id, level, may_change_prices, may_record_payments)
     VALUES ($1, $2, $3, $4)`,
    [id, level, rights.includes('prices'), rights.includes('payments')],
  );
  const browser = await signIn(email);
  const { totpURI } = await browser.ok('POST', 'auth/two-factor/setup');
  const secret = decodeBase32(new URL(totpURI).searchParams.get('secret') ?? '');
  await browser.ok('POST', 'auth/two-factor/confirm', {
    code: generateTotpCode(secret, computeTotpStep(Date.now())),
  });
  return { id, browser };
}

type Kind = 'paid' | 'free' | 'trial';
let boss: Awaited<ReturnType<typeof member>>;

/** An active restaurant whose prices began on a day. */
async function restaurant(
  since: string,
  docks: Record<string, Kind> = { menu: 'paid' },
  { agreed = true } = {},
) {
  const [id, userId] = [randomUUID(), randomUUID()];
  const email = `owner-${userId}@example.com`;
  await sql(`INSERT INTO tenants (id, name, city, status) VALUES ($1, 'Cafe', 'Pune', 'active')`, [
    id,
  ]);
  await sql(
    `INSERT INTO auth_users (id, email, email_verified, name) VALUES ($1, $2, true, 'Owner')`,
    [userId, email],
  );
  await sql(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [id, userId]);
  await sql(
    `INSERT INTO signup_requests (tenant_id, contact_name, contact_email, dock_ids, state)
     VALUES ($1, 'Asha', $2, $3, 'approved')`,
    [id, email, Object.keys(docks)],
  );
  for (const [dockId, kind] of Object.entries(docks)) {
    const ends = kind === 'trial' ? new Date(Date.now() + 10 * 24 * HOUR) : null;
    await oldPrice([
      id,
      randomUUID(),
      dockId,
      kind,
      kind === 'free' ? 0 : 49_900,
      ends,
      boss.id,
      `${since}T10:00:00+05:30`,
    ]);
    await sql(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled, trial_ends_at)
       VALUES ($1, $2, true, true, $3)`,
      [id, dockId, ends],
    );
  }
  if (agreed) await sayYes(id, new Date(`${since}T10:00:00+05:30`));
  let owner: Browser | undefined;
  return {
    id,
    email,
    async owner() {
      if (owner === undefined) {
        owner = await signIn(email);
        await owner.ok('POST', 'auth/select-tenant', { tenantId: id });
      }
      return owner;
    },
    async states(): Promise<Record<string, string>> {
      const { docks: found } = await (await this.owner()).ok('GET', 'docks/switches');
      return Object.fromEntries(
        found.map((d: { dockId: string; state: string }) => [d.dockId, d.state]),
      );
    },
    row: async () => (await sql(`SELECT * FROM tenant_dues WHERE tenant_id = $1`, [id]))[0],
    /** The subjects of the emails about payments, oldest first. */
    told: () =>
      emailAdapter.outbox
        .filter((m) => m.to === email && !/code/i.test(m.subject))
        .map((m) => m.subject),
    /** As if the owner had been told that many days ago. */
    toldDaysAgo: (days: number) =>
      sql(`UPDATE tenant_dues SET notice_on = $2 WHERE tenant_id = $1`, [
        id,
        addDays(today, -days),
      ]),
  };
}
type Restaurant = Awaited<ReturnType<typeof restaurant>>;

const makeJob = (over: Partial<Parameters<typeof createDuesJob>[0]> = {}): DuesJob =>
  createDuesJob({
    jobs,
    dataDb,
    mail: emailAdapter,
    name: 'Flicker',
    live: { publish: (tenantId, notice) => void heard.push([tenantId, notice]) },
    logger: createLogger({ write: () => undefined }),
    now: () => clock,
    ...over,
  });
const look = () => makeJob().runOnce();
const pay = (id: string, from: string, to: string, over: object = {}) =>
  boss.browser.ok('POST', `admin/restaurants/${id}/payments`, {
    amountPaise: 49_900,
    paidOn: today,
    reference: randomUUID(),
    from,
    to,
    ...over,
  });
/** Due 20 days ago and told 8 days ago, so read-only since midnight today. */
async function unpaid(docks?: Record<string, Kind>): Promise<Restaurant> {
  const r = await restaurant(addDays(today, -20), docks);
  await look();
  await r.toldDaysAgo(8);
  return r;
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
    logger: createLogger({ write: () => undefined }),
    port: 0,
    docks: [dock('menu', 1), dock('orders', 2), dock('qr', 3, { requiresDocks: ['menu'] })],
    // The tests look themselves, with their own clock.
    dues: { everyMs: 24 * HOUR },
  });
  jobs = openDatabase(cluster.url('flicker_jobs', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'));
  boss = await member('superadmin');
  for (const dockId of ['menu', 'orders']) {
    const price = { pricePaise: 49_900, floorPaise: 0, release: 'live' };
    await boss.browser.ok('POST', `admin/prices/${dockId}`, price);
  }
}, 60_000);
afterAll(async () => {
  await Promise.allSettled([api?.stop(), jobs?.close(), dataDb?.close()]);
});
beforeEach(() => {
  clock = noon;
  heard.length = 0;
});

describe('the count', () => {
  test('starts when the owner is told, and leaves 7 whole days', async () => {
    const r = await restaurant(addDays(today, -30));
    await look();
    expect(r.told()).toEqual(['Flicker: Payment due']);
    const row = await r.row();
    // Overdue for long, and still 7 days from the notice: nobody is stopped by surprise.
    expect(row.read_only_from.getTime()).toBe(midnight(addDays(today, 8)));
    const text = emailAdapter.lastFor(r.email)?.text ?? '';
    const by = new Date(`${addDays(today, 7)}T00:00:00Z`).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
    expect(text).toContain(`Please pay by ${by}.`);
    // No name and no amount.
    expect(text).not.toMatch(/Cafe|Asha|499/);
    expect(await r.states()).toEqual({ menu: 'on', orders: 'unapproved', qr: 'unapproved' });
    expect((await (await r.owner()).ok('GET', 'plan')).due).toMatchObject({
      payBy: addDays(today, 7),
      readOnly: false,
    });
    // Once.
    await look();
    expect(r.told()).toHaveLength(1);
  });

  test('counts from the due day when the owner was told on it', async () => {
    const r = await restaurant(today);
    await look();
    expect((await r.row()).read_only_from.getTime()).toBe(midnight(addDays(today, 8)));
  });

  test('never starts while the email fails, or at night', async () => {
    const r = await restaurant(addDays(today, -30));
    const failing = makeJob({ mail: { send: async () => Promise.reject(new Error('down')) } });
    await failing.runOnce();
    clock = noon - 5 * HOUR; // 7 in the morning
    await look();
    clock = noon + 9 * HOUR; // 9 in the evening
    await look();
    expect(r.told()).toEqual([]);
    expect(await r.row()).toMatchObject({ notice_on: null, read_only_from: null });
    expect(await r.states()).toMatchObject({ menu: 'on' });
    expect((await (await r.owner()).ok('GET', 'plan')).due).toMatchObject({ payBy: null });
  });

  test('has one reminder, two days before the last day', async () => {
    const r = await restaurant(addDays(today, -30));
    await look();
    await r.toldDaysAgo(4);
    await look();
    expect(r.told()).toHaveLength(1);
    await r.toldDaysAgo(5);
    await look();
    await look();
    expect(r.told()).toHaveLength(2);
    expect(r.told()[1]).toMatch(/^Flicker: Payment due by /);
  });

  test('ends with read-only, told and logged once', async () => {
    const r = await unpaid();
    await look();
    await look();
    expect(await r.states()).toMatchObject({ menu: 'read_only' });
    expect(r.told().at(-1)).toBe('Flicker: Your paid features are read-only');
    expect(r.told()).toHaveLength(2);
    expect(await activity(r.id)).toEqual([['platform.read_only', {}]]);
    expect(heard).toEqual([[r.id, { kind: 'switches' }]]);
    const owner = await r.owner();
    expect((await owner.ok('GET', 'plan')).due).toMatchObject({
      from: addDays(today, -20),
      paise: 49_900,
      payBy: addDays(today, -1),
      readOnly: true,
    });
    // Everything can be seen, what is open can be finished, nothing new is saved.
    await owner.ok('GET', 'docks/menu/items');
    await owner.ok('POST', 'docks/menu/close/1');
    await owner.refused('POST', 'docks/menu/items', undefined, 'FORBIDDEN');
    await owner.refused('POST', 'docks/menu/enable', undefined, 'FORBIDDEN');
  });

  test('does not touch free features, trials or a restaurant that owes nothing', async () => {
    const r = await unpaid({ menu: 'paid', orders: 'trial', qr: 'free' });
    const free = await restaurant(addDays(today, -60), { menu: 'free', orders: 'trial' });
    await look();
    // The free one needs Menu, so it can only finish with it.
    expect(await r.states()).toEqual({ menu: 'read_only', orders: 'on', qr: 'read_only' });
    expect(await free.states()).toMatchObject({ menu: 'on', orders: 'on' });
    expect(await free.row()).toBeUndefined();
    expect(free.told()).toEqual([]);
  });

  test('leaves a suspended restaurant alone', async () => {
    const r = await restaurant(addDays(today, -30));
    await sql(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [r.id]);
    await look();
    expect([r.told(), await r.row()]).toEqual([[], undefined]);
    await sql(`UPDATE tenants SET status = 'active' WHERE id = $1`, [r.id]);
  });

  test('goes on for the others when one restaurant fails', async () => {
    const [a, b] = [await restaurant(addDays(today, -9)), await restaurant(addDays(today, -9))];
    let first = true;
    const job = makeJob({
      mail: {
        send: async (message) => {
          if (message.to !== a.email && message.to !== b.email) return;
          if (first) {
            first = false;
            throw new Error('down');
          }
          await emailAdapter.send(message);
        },
      },
    });
    await job.runOnce();
    expect([...a.told(), ...b.told()]).toHaveLength(1);
    await job.runOnce();
    expect([...a.told(), ...b.told()]).toHaveLength(2);
  });
});

describe('without the owner’s yes', () => {
  const prices = (id: string) => boss.browser.ok('GET', `admin/restaurants/${id}/billing`);

  test('nothing is due, nobody is told, and nothing is used', async () => {
    const r = await restaurant(addDays(today, -60), { menu: 'paid' }, { agreed: false });
    // As one from before the agreement page: it has paid once, and never answered.
    const paidBefore = await restaurant(addDays(today, -60), { menu: 'paid' }, { agreed: false });
    await pay(paidBefore.id, addDays(today, -60), addDays(today, -31));
    for (const day of [0, 8, 30]) {
      clock = noon + day * 24 * HOUR;
      await look();
    }
    for (const one of [r, paidBefore]) {
      expect(await one.row()).toBeUndefined();
      expect(one.told()).toEqual([]);
      expect(await one.states()).toMatchObject({ menu: 'unapproved' });
      expect(await prices(one.id)).toMatchObject({
        due: null,
        monthPaise: 0,
        offeredPaise: 49_900,
      });
      expect((await (await one.owner()).ok('GET', 'plan')).due).toBeNull();
    }
  });

  test('one that was counting down before is let go', async () => {
    const r = await restaurant(addDays(today, -20), { menu: 'paid' }, { agreed: false });
    await sql(
      `INSERT INTO tenant_dues (tenant_id, due_from, notice_on, dock_ids) VALUES ($1, $2, $2, '{menu}')`,
      [r.id, addDays(today, -20)],
    );
    await look();
    expect((await r.row())?.dock_ids ?? []).toEqual([]);
    expect(await r.states()).toMatchObject({ menu: 'unapproved' });
    expect(r.told()).toEqual([]);
  });

  test('a higher price does not count, and the old one goes on', async () => {
    const from = addDays(today, -40);
    const r = await restaurant(from);
    await pay(r.id, from, addDays(today, -6));
    await oldPrice([
      r.id,
      randomUUID(),
      'menu',
      'paid',
      99_900,
      null,
      boss.id,
      `${addDays(today, -20)}T10:00:00+05:30`,
    ]);
    await look();
    expect(await r.row()).toMatchObject({ dock_ids: ['menu'] });
    expect(await prices(r.id)).toMatchObject({
      due: { from: addDays(today, -5), months: 1, paise: 49_900 },
      monthPaise: 49_900,
      offeredPaise: 99_900,
    });
  });

  test('a yes starts the count from its own day, with the whole time to pay', async () => {
    const r = await restaurant(addDays(today, -60), { menu: 'paid' }, { agreed: false });
    await look();
    expect(r.told()).toEqual([]);
    await sayYes(r.id, new Date(noon));
    await look();
    expect(await prices(r.id)).toMatchObject({
      due: { from: today, months: 1, paise: 49_900 },
      offeredPaise: null,
    });
    expect(r.told()).toHaveLength(1);
    expect((await r.row())?.read_only_from).toEqual(new Date(midnight(addDays(today, 8))));
    expect(await r.states()).toMatchObject({ menu: 'on' });
  });

  test('a new paid feature that waits for a yes does not become read-only with the others', async () => {
    const r = await unpaid();
    await sql(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, 'orders', true, true)`,
      [r.id],
    );
    await oldPrice([
      r.id,
      randomUUID(),
      'orders',
      'paid',
      49_900,
      null,
      boss.id,
      `${addDays(today, -1)}T10:00:00+05:30`,
    ]);
    await look();
    expect(await r.states()).toMatchObject({ menu: 'read_only', orders: 'on' });
  });
});

describe('a payment', () => {
  test('ends read-only at once, before the job looks', async () => {
    const [r, other] = [await unpaid(), await unpaid()];
    expect(await r.states()).toMatchObject({ menu: 'read_only' });
    await pay(r.id, addDays(today, -20), addDays(today, 10));
    expect(await r.states()).toMatchObject({ menu: 'on' });
    expect((await (await r.owner()).ok('GET', 'plan')).due).toBeNull();
    // Only theirs.
    expect(await other.states()).toMatchObject({ menu: 'read_only' });
    await look();
    expect(await r.row()).toBeUndefined();
  });

  test('that leaves something due starts the whole count again', async () => {
    const r = await unpaid();
    await pay(r.id, addDays(today, -20), addDays(today, -5));
    expect(await r.states()).toMatchObject({ menu: 'on' });
    await look();
    expect(await r.states()).toMatchObject({ menu: 'on' });
    const row = await r.row();
    expect(row.read_only_from.getTime()).toBe(midnight(addDays(today, 8)));
    expect(r.told().filter((s) => s === 'Flicker: Payment due')).toHaveLength(2);
  });

  test('that was wrong and is cancelled gives 7 days again', async () => {
    const r = await unpaid();
    await pay(r.id, addDays(today, -20), addDays(today, 10));
    await look();
    const { payments } = await boss.browser.ok('GET', `admin/restaurants/${r.id}/billing`);
    await pay(r.id, addDays(today, -20), addDays(today, 10), {
      amountPaise: 0,
      corrects: payments[0].id,
      note: 'Never arrived',
    });
    expect(await r.states()).toMatchObject({ menu: 'on' });
    await look();
    expect((await r.row()).read_only_from.getTime()).toBe(midnight(addDays(today, 8)));
  });

  test('that arrives while the email is on its way wins', async () => {
    const r = await restaurant(addDays(today, -20));
    const job = makeJob({
      mail: {
        send: async ({ to }) => {
          if (to === r.email) await pay(r.id, addDays(today, -20), addDays(today, 10));
        },
      },
    });
    await job.runOnce();
    expect(await r.row()).toBeUndefined();
    expect(await r.states()).toMatchObject({ menu: 'on' });
  });
});

describe('a setup cost', () => {
  /** Agreed to with everything else, on a day of our choice. */
  const setupOf = (id: string, day: string, pricePaise = 500_000) =>
    withClient(cluster.url('postgres', 'control'), async (c) => {
      await c.query(`SET session_replication_role = replica`);
      const setupId = randomUUID();
      const at = `${day}T10:00:00+05:30`;
      await c.query(
        `INSERT INTO tenant_setup_prices (tenant_id, id, price_paise, set_by, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, setupId, pricePaise, boss.id, at],
      );
      await sayYes(id, new Date(at));
      await c.query(
        `UPDATE tenant_agreements SET setup_id = $2, setup_paise = $3
          WHERE tenant_id = $1 AND created_at = $4`,
        [id, setupId, pricePaise, at],
      );
    });

  test('that is not paid stops the paid features like a month does, and its payment opens them', async () => {
    const from = addDays(today, -20);
    const r = await restaurant(from);
    const other = await restaurant(from);
    for (const { id } of [r, other]) await pay(id, from, addDays(today, 30));
    await setupOf(r.id, from);
    await look();
    expect(r.told()).toEqual(['Flicker: Payment due']);
    expect(emailAdapter.lastFor(r.email)?.text).not.toMatch(/5,?000/);
    await r.toldDaysAgo(8);
    expect(await r.states()).toMatchObject({ menu: 'read_only' });
    expect((await (await r.owner()).ok('GET', 'plan')).due).toMatchObject({
      from,
      paise: 500_000,
      setupPaise: 500_000,
      readOnly: true,
    });
    // Another restaurant is not touched by it.
    expect(other.told()).toEqual([]);
    expect(await other.states()).toMatchObject({ menu: 'on' });

    await boss.browser.ok('POST', `admin/restaurants/${r.id}/payments`, {
      amountPaise: 500_000,
      setupPaise: 500_000,
      paidOn: today,
      reference: randomUUID(),
      from: null,
      to: null,
    });
    expect(await r.states()).toMatchObject({ menu: 'on' });
    await look();
    expect(await r.row()).toBeUndefined();
  });

  test('that is no longer asked for opens them too', async () => {
    const from = addDays(today, -20);
    const r = await restaurant(from);
    await pay(r.id, from, addDays(today, 30));
    await setupOf(r.id, from);
    await look();
    await r.toldDaysAgo(8);
    expect(await r.states()).toMatchObject({ menu: 'read_only' });
    const { seen, setup } = await boss.browser.ok('GET', `admin/restaurants/${r.id}`);
    await boss.browser.ok('POST', `admin/restaurants/${r.id}/plan`, {
      lines: [{ dockId: 'menu', kind: 'paid', pricePaise: 49_900 }],
      seen,
      setup: { pricePaise: 0, seen: setup.seen },
    });
    expect(await r.states()).toMatchObject({ menu: 'on' });
  });
});

describe('more days', () => {
  const path = (r: Restaurant) => `admin/restaurants/${r.id}/more-days`;
  const body = (days: number) => ({ until: addDays(today, days), reason: 'Bank holiday' });

  test('open the features at once, in both logs', async () => {
    const r = await unpaid();
    await boss.browser.ok('POST', path(r), body(3));
    expect(await r.states()).toMatchObject({ menu: 'on' });
    expect((await r.row()).read_only_from.getTime()).toBe(midnight(addDays(today, 4)));
    expect((await (await r.owner()).ok('GET', 'plan')).due.payBy).toBe(addDays(today, 3));
    expect(await activity(r.id)).toContainEqual([
      'platform.more_days',
      { until: addDays(today, 3) },
    ]);
    expect(
      await sql(`SELECT action, details, note FROM admin_log WHERE restaurant_id = $1`, [r.id]),
    ).toEqual([
      {
        action: 'restaurant.more_days',
        details: { until: addDays(today, 3) },
        note: 'Bank holiday',
      },
    ]);
    expect(
      (await boss.browser.ok('GET', `admin/restaurants/${r.id}/billing`)).countdown,
    ).toMatchObject({ extraUntil: addDays(today, 3), toldOn: addDays(today, -8) });
    // The new last day has its own reminder and its own end.
    clock = noon + 24 * HOUR;
    await look();
    expect(r.told().at(-1)).toMatch(/Payment due by /);
  });

  test('are a superadmin’s alone, never fewer than before, and not for ever', async () => {
    const r = await unpaid();
    const clerk = await member('admin', ['payments', 'prices']);
    await sql(`INSERT INTO admin_assignments (tenant_id, user_id) VALUES ($1, $2)`, [
      r.id,
      clerk.id,
    ]);
    await clerk.browser.refused('POST', path(r), body(3), 'FORBIDDEN');
    await (await r.owner()).refused('POST', path(r), body(3), 'FORBIDDEN');
    await boss.browser.refused('POST', path(r), body(-1), 'VALIDATION_FAILED');
    await boss.browser.refused('POST', path(r), body(91), 'VALIDATION_FAILED');
    expect(await r.states()).toMatchObject({ menu: 'read_only' });
    await boss.browser.ok('POST', path(r), body(5));
    await boss.browser.refused('POST', path(r), body(4), 'VALIDATION_FAILED');
    // Nor straight in the database.
    const as = (id: string, text: string) =>
      withClient(cluster.url('flicker_admin', 'control'), async (c) => {
        await c.query(`SELECT set_config('app.user_id', $1, false)`, [id]);
        return c.query(text);
      });
    const refused = { code: '42501' };
    await expect(
      as(clerk.id, `UPDATE tenant_dues SET extra_until = '2030-01-01'`),
    ).rejects.toMatchObject(refused);
    await expect(
      as(boss.id, `UPDATE tenant_dues SET notice_on = '2026-01-01'`),
    ).rejects.toMatchObject(refused);
    for (const fewer of [`'${today}'`, 'NULL']) {
      await expect(
        as(boss.id, `UPDATE tenant_dues SET extra_until = ${fewer} WHERE tenant_id = '${r.id}'`),
        fewer,
      ).rejects.toMatchObject(refused);
    }
    await expect(as(boss.id, `DELETE FROM tenant_dues`)).rejects.toMatchObject(refused);
  });

  test('for a restaurant that owes nothing are refused', async () => {
    const r = await restaurant(today, { menu: 'free' });
    await boss.browser.refused('POST', path(r), body(3), 'CHANGED_MEANWHILE');
  });
});

describe('a removal on a chosen day', () => {
  const path = (r: Restaurant) => `admin/restaurants/${r.id}/removals`;
  const lines = async (r: Restaurant) =>
    (await boss.browser.ok('GET', `admin/restaurants/${r.id}`)).lines;

  test('works to the end of that day, then can only be finished', async () => {
    const [r, other] = [
      await restaurant(today, { menu: 'free', orders: 'free' }),
      await restaurant(today, { menu: 'free', orders: 'free' }),
    ];
    await boss.browser.ok('POST', path(r), { dockIds: ['orders'], lastDay: today });
    expect(await lines(r)).toMatchObject([
      { dockId: 'menu', lastDay: null },
      { dockId: 'orders', lastDay: today },
    ]);
    const owner = await r.owner();
    expect((await owner.ok('GET', 'plan')).features).toMatchObject([
      { dockId: 'menu', lastDay: null },
      { dockId: 'orders', lastDay: today },
    ]);
    await look();
    expect(await r.states()).toMatchObject({ orders: 'on' });

    await sql(`UPDATE tenant_planned_removals SET last_day = $2 WHERE tenant_id = $1`, [
      r.id,
      addDays(today, -1),
    ]);
    await look();
    expect(await r.states()).toMatchObject({ menu: 'on', orders: 'read_only' });
    await owner.ok('POST', 'docks/orders/close/1');
    await owner.refused('POST', 'docks/orders/items', undefined, 'FORBIDDEN');
    expect((await lines(r)).map((l: { dockId: string }) => l.dockId)).toEqual(['menu']);
    expect(await activity(r.id)).toEqual([
      ['platform.removal_planned', { docks: ['orders'], lastDay: today }],
      ['platform.plan_changed', { docks: ['orders'] }],
    ]);
    expect(await other.states()).toMatchObject({ orders: 'on' });

    // Given back, it works again.
    const page = await boss.browser.ok('GET', `admin/restaurants/${r.id}`);
    await boss.browser.ok('POST', `admin/restaurants/${r.id}/plan`, {
      lines: ['menu', 'orders'].map((dockId) => ({ dockId, kind: 'free' })),
      seen: page.seen,
    });
    expect(await r.states()).toMatchObject({ orders: 'on' });
  });

  test('charges nothing after that day, however late the job comes', async () => {
    const from = addDays(today, -20);
    const last = addDays(today, -3);
    const [r, still] = [await restaurant(from), await restaurant(from)];
    for (const one of [r, still]) await pay(one.id, from, last);
    await sql(
      `INSERT INTO tenant_planned_removals (tenant_id, dock_id, last_day, set_by)
       VALUES ($1, 'menu', $2, $3)`,
      [r.id, last, boss.id],
    );
    const due = async (one: Restaurant) => (await (await one.owner()).ok('GET', 'plan')).due;
    // Before the job, in the owner's plan and for our team.
    expect(await due(r)).toBeNull();
    expect((await boss.browser.ok('GET', `admin/restaurants/${r.id}/billing`)).due).toBeNull();
    expect(await due(still)).toMatchObject({ from: addDays(last, 1) });

    await look();
    const [removed] = await sql(
      `SELECT created_at FROM tenant_prices WHERE tenant_id = $1 AND kind = 'removed'`,
      [r.id],
    );
    expect(removed?.created_at).toEqual(new Date(`${addDays(last, 1)}T00:00:00+05:30`));
    expect(await due(r)).toBeNull();
    expect(await r.row()).toBeUndefined();
    expect(r.told()).toEqual([]);
    expect(still.told()).toHaveLength(1);
  });

  test('says nothing of read-only to one that owes money and has no paid feature left', async () => {
    const r = await restaurant(addDays(today, -20));
    await sql(
      `INSERT INTO tenant_planned_removals (tenant_id, dock_id, last_day, set_by)
       VALUES ($1, 'menu', $2, $3)`,
      [r.id, addDays(today, -1), boss.id],
    );
    await look();
    expect(await r.row()).toMatchObject({ dock_ids: [], notice_on: null });
    expect(r.told()).toEqual([]);
    expect((await (await r.owner()).ok('GET', 'plan')).due).toMatchObject({ payBy: null });
  });

  test('can be called off, and never leaves a feature without what it needs', async () => {
    const r = await restaurant(today, { menu: 'free', qr: 'free' });
    const day = addDays(today, 5);
    await boss.browser.refused(
      'POST',
      path(r),
      { dockIds: ['menu'], lastDay: day },
      'VALIDATION_FAILED',
    );
    await boss.browser.ok('POST', path(r), { dockIds: ['menu', 'qr'], lastDay: day });
    await boss.browser.refused(
      'POST',
      path(r),
      { dockIds: ['qr'], lastDay: null },
      'VALIDATION_FAILED',
    );
    await boss.browser.ok('POST', path(r), { dockIds: ['menu', 'qr'], lastDay: null });
    expect(await sql(`SELECT 1 FROM tenant_planned_removals WHERE tenant_id = $1`, [r.id])).toEqual(
      [],
    );
    for (const lastDay of [addDays(today, -1), addDays(today, 401), 'soon']) {
      await boss.browser.refused(
        'POST',
        path(r),
        { dockIds: ['qr'], lastDay },
        'VALIDATION_FAILED',
      );
    }
    await boss.browser.refused(
      'POST',
      path(r),
      { dockIds: ['orders'], lastDay: day },
      'CHANGED_MEANWHILE',
    );
  });

  test('needs the right to change prices, for that restaurant', async () => {
    const r = await restaurant(today, { menu: 'free' });
    const [helper, seller] = [await member('admin'), await member('admin', ['prices'])];
    const body = { dockIds: ['menu'], lastDay: today };
    await seller.browser.refused('POST', path(r), body, 'NOT_FOUND');
    for (const who of [helper, seller]) {
      await sql(`INSERT INTO admin_assignments (tenant_id, user_id) VALUES ($1, $2)`, [
        r.id,
        who.id,
      ]);
    }
    await helper.browser.refused('POST', path(r), body, 'FORBIDDEN');
    await seller.browser.ok('POST', path(r), body);
  });
});

describe('the roles in the database', () => {
  const as = (role: 'flicker_app' | 'flicker_jobs', tenantId: string | undefined, text: string) =>
    withClient(cluster.url(role, 'control'), async (c) => {
      if (tenantId !== undefined) {
        await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
      }
      return (await c.query(text)).rows;
    });
  const refused = { code: '42501' };

  test('no restaurant sees what another owes, or changes its own', async () => {
    const [mine, theirs] = [await unpaid(), await unpaid()];
    for (const r of [mine, theirs]) {
      await boss.browser.ok('POST', `admin/restaurants/${r.id}/removals`, {
        dockIds: ['menu'],
        lastDay: addDays(today, 3),
      });
    }
    for (const role of ['flicker_app', 'flicker_jobs'] as const) {
      for (const table of ['tenant_dues', 'tenant_planned_removals']) {
        const ask = `SELECT tenant_id FROM ${table}`;
        expect(await as(role, mine.id, ask)).toEqual([{ tenant_id: mine.id }]);
        expect(await as(role, undefined, ask)).toEqual([]);
      }
    }
    for (const change of [
      `UPDATE tenant_dues SET notice_on = NULL`,
      `UPDATE tenant_dues SET extra_until = '2030-01-01'`,
      `DELETE FROM tenant_dues`,
      `INSERT INTO tenant_dues (tenant_id, due_from) VALUES ('${mine.id}', '2030-01-01')`,
      `DELETE FROM tenant_planned_removals`,
      `SELECT set_by FROM tenant_planned_removals`,
    ]) {
      await expect(as('flicker_app', mine.id, change), change).rejects.toMatchObject(refused);
    }
  });

  test('the job takes away only what was planned, and gives nothing', async () => {
    const r = await restaurant(today, { menu: 'free' });
    const price = (kind: string) =>
      `INSERT INTO tenant_prices (tenant_id, id, dock_id, kind, price_paise, set_by)
       VALUES ('${r.id}', '${randomUUID()}', 'menu', '${kind}', 0, '${boss.id}')`;
    const end = `UPDATE tenant_docks SET trial_ends_at = now()`;
    const plan = (day: string) =>
      sql(
        `INSERT INTO tenant_planned_removals (tenant_id, dock_id, last_day, set_by)
         VALUES ($1, 'menu', $2, $3) ON CONFLICT (tenant_id, dock_id) DO UPDATE SET last_day = $2`,
        [r.id, day, boss.id],
      );
    for (const day of [undefined, today]) {
      if (day !== undefined) await plan(day);
      for (const change of [price('removed'), price('free'), end]) {
        await expect(as('flicker_jobs', r.id, change), change).rejects.toMatchObject(refused);
      }
    }
    await plan(addDays(today, -1));
    await expect(as('flicker_jobs', r.id, price('free'))).rejects.toMatchObject(refused);
    for (const change of [
      `UPDATE tenant_docks SET enabled = false`,
      `UPDATE tenant_dues SET extra_until = NULL`,
      `SELECT note FROM tenant_payments`,
      `SELECT set_by FROM tenant_prices`,
      `SELECT business_type FROM signup_requests`,
    ]) {
      await expect(as('flicker_jobs', r.id, change), change).rejects.toMatchObject(refused);
    }
    await as('flicker_jobs', r.id, price('removed'));
    await as('flicker_jobs', r.id, end);
  });
});

describe('the end of a trial', () => {
  const told = (r: Restaurant) => r.told().filter((subject) => /trial/.test(subject));

  test('is told once, by day, three days before', async () => {
    const r = await restaurant(today, { menu: 'trial', orders: 'trial' });
    const ends = Date.now() + 10 * 24 * HOUR;
    clock = noon + 5 * 24 * HOUR;
    await look();
    expect(told(r)).toEqual([]);
    const near = dayInIndia(ends - 2 * 24 * HOUR);
    clock = midnight(near) + 2 * HOUR;
    await look();
    expect(told(r)).toEqual([]);
    clock = midnight(near) + 12 * HOUR;
    await look();
    await look();
    expect(told(r)).toEqual([expect.stringMatching(/^Flicker: Your trial ends on /)]);
    // A longer trial has another end.
    await sql(
      `UPDATE tenant_docks SET trial_ends_at = trial_ends_at + interval '20 days' WHERE tenant_id = $1`,
      [r.id],
    );
    await look();
    expect(told(r)).toHaveLength(1);
    clock += 20 * 24 * HOUR;
    await look();
    expect(told(r)).toHaveLength(2);
  });

  test('is not told when the feature has a price since, and told again after a failed email', async () => {
    const [kept, r] = [
      await restaurant(today, { menu: 'trial' }),
      await restaurant(today, { menu: 'trial' }),
    ];
    await oldPrice([
      kept.id,
      randomUUID(),
      'menu',
      'paid',
      49_900,
      null,
      boss.id,
      `${today}T11:00:00+05:30`,
    ]);
    clock = midnight(dayInIndia(Date.now() + 8 * 24 * HOUR)) + 12 * HOUR;
    const broken = { ...emailAdapter, send: () => Promise.reject(new Error('down')) };
    await makeJob({ mail: broken }).runOnce();
    expect(told(r)).toEqual([]);
    await look();
    expect(told(r)).toHaveLength(1);
    expect(told(kept)).toEqual([]);
  });
});

// Last, because from here on every owner has new terms to read.
describe('new terms', () => {
  test('new terms are told once, by day, to owners who agreed to the ones before', async () => {
    const [r, never] = [
      await restaurant(today),
      await restaurant(today, { menu: 'paid' }, { agreed: false }),
    ];
    const starts = addDays(today, 40);
    await sql(
      `INSERT INTO site_versions (page, number, body, published_by, asks_from, what_changed)
       VALUES ('terms', 1, 'x', $1, NULL, NULL), ('terms', 2, 'x', $1, $2, 'Prices may change once a year.')`,
      [boss.id, starts],
    );
    const told = () => r.told().filter((subject) => /terms/.test(subject));
    clock = midnight(today) + 2 * HOUR;
    await look();
    expect(told()).toEqual([]);
    clock = noon;
    await look();
    await look();
    expect(told()).toEqual([expect.stringMatching(/^Flicker: New terms of service from /)]);
    expect(
      emailAdapter.outbox.find((m) => m.to === r.email && /terms/.test(m.subject))?.text,
    ).toContain('Prices may change once a year.');
    expect(never.told()).toEqual([]);
  });
});
