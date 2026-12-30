import { randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { sql } from 'drizzle-orm';
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { createStationApp } from '../src/app';
import { createLogger } from '../src/logger';
import { createStaffService, type StaffRole } from '../staff';
import { createOfflineClient, OfflineError, type OfflineClient } from './client';
import { pinCheck } from './client/seal';
import { createOfflineService, defineSyncKind, SyncHold } from './server';

// The browser's half and the server's half, joined: real client, real routes, real Postgres.
vi.setConfig({ testTimeout: 20_000 });
vi.stubGlobal('IDBKeyRange', IDBKeyRange);

const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const SECRET = 'unit-test-placeholder-only-value-not-real';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const START = Date.parse('2026-12-28T10:00:00Z');

let controlDb: Database;
let dataDb: Database;
let clock = START;
let docks: Record<string, boolean | { readOnlySince: Date }>;
let devicesMade: number;
/** What the shop's own work runs into on the server. */
let trouble: 'cut' | 'slow' | undefined;
let tries: number;

const superuser = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'data'), async (c) => (await c.query(text, values)).rows);

beforeAll(async () => {
  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'), { max: 10 });
  // Stands in for a dock's table.
  await withClient(cluster.url('flicker_owner', 'data'), (c) =>
    c.query(`
      CREATE TABLE dk_shop_sales (
        tenant_id uuid NOT NULL, id uuid NOT NULL, item text NOT NULL, amount bigint NOT NULL,
        staff_id uuid NOT NULL, approved_by uuid, made_at timestamptz NOT NULL,
        PRIMARY KEY (tenant_id, id));
      SELECT app.protect('dk_shop_sales');
      GRANT SELECT, INSERT ON dk_shop_sales TO flicker_app;`),
  );
});
afterAll(async () => {
  await Promise.allSettled([controlDb.close(), dataDb.close()]);
});

const saleBody = z.strictObject({
  item: z.string().max(100),
  amountPaise: z.int().min(0),
  discountPaise: z.int().min(0).optional(),
});
const sale = defineSyncKind({
  kind: 'shop.sale.add',
  dockId: 'shop',
  permission: 'orders.take',
  body: saleBody,
  approval: (body) => (body.discountPaise === undefined ? undefined : 'discounts.give'),
  async save({ tx, session, record, staffId, approvedBy, accepted, log }, body) {
    if (body.item === 'sold out' && !accepted) throw new SyncHold('sold_out');
    await tx.execute(sql`
      INSERT INTO dk_shop_sales (tenant_id, id, item, amount, staff_id, approved_by, made_at)
      VALUES (${session.tenantId}, ${record.id}, ${body.item}, ${body.amountPaise}, ${staffId},
              ${approvedBy ?? null}, ${record.madeAt.toISOString()})`);
    if (body.discountPaise !== undefined) {
      await log({ action: 'discounts.give', recordId: record.id, amountPaise: body.discountPaise });
    }
    if (trouble === 'cut') {
      trouble = undefined;
      const { rows } = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
      await superuser('SELECT pg_terminate_backend($1)', [rows[0]?.['pid']]);
      await tx.execute(sql`SELECT pg_sleep(1)`);
    }
    if (body.item === 'slow') {
      tries += 1;
      await tx.execute(sql`SELECT set_config('statement_timeout', '20', true)`);
      await tx.execute(sql`SELECT pg_sleep(${trouble === 'slow' ? 1 : 0})`);
    }
    if (body.item === 'broken') throw new Error('broken');
    if (body.item === 'bad query') await tx.execute(sql`SELECT 1 / 0`);
    if (body.item === 'busy') {
      await tx.execute(sql`DO $$ BEGIN RAISE EXCEPTION 'busy' USING ERRCODE = '40001'; END $$`);
    }
    return body.item === 'paid twice' ? { review: 'paid_twice' } : undefined;
  },
});
const mayBegins: boolean[] = [];
const shopWasOn: unknown[] = [];
const settle = defineSyncKind({
  kind: 'shop.sale.settle',
  dockId: 'shop',
  permission: 'orders.take',
  finishes: true,
  body: z.strictObject({}),
  save: async ({ mayBegin, docks: on }) => {
    mayBegins.push(mayBegin);
    shopWasOn.push(on['shop']);
    return undefined;
  },
});
/** Whether it needs a manager is only known once the record is looked at on the server. */
const cancelling = defineSyncKind({
  kind: 'shop.sale.cancel',
  dockId: 'shop',
  permission: 'orders.take',
  body: z.strictObject({ item: z.string(), free: z.boolean() }),
  async save({ tx, session, record, staffId, docks: on, allowedBy, log }, { item, free }) {
    if (on['shop'] !== true) throw new Error('The docks are not told');
    const approvedBy = free ? undefined : await allowedBy('orders.cancel_accepted');
    if (!free && approvedBy === undefined) throw new SyncHold('approval_missing');
    await tx.execute(sql`
      INSERT INTO dk_shop_sales (tenant_id, id, item, amount, staff_id, approved_by, made_at)
      VALUES (${session.tenantId}, ${record.id}, ${item}, 0, ${staffId}, ${approvedBy ?? null},
              ${record.madeAt.toISOString()})`);
    await log({ action: 'shop.cancelled', recordId: record.id });
    return undefined;
  },
});
const reversal = defineSyncKind({
  kind: 'shop.money.reverse',
  dockId: 'shop',
  permission: 'payments.reverse',
  body: z.strictObject({}),
  save: async () => undefined,
});

type Fetch = typeof fetch;

const saved: string[] = [];
const logs: string[] = [];
function makeServer() {
  const app = createStationApp({
    allowedOrigins: [ORIGIN],
    logger: createLogger({ write: (line) => logs.push(line) }),
    rateLimit: { limit: 100_000 },
  });
  const options = {
    databases: { control: controlDb, data: dataDb },
    auth: { readSession: async () => null, endSession: async () => undefined },
    secret: SECRET,
    now: () => clock,
  };
  createStaffService(options).mount(app);
  createOfflineService({
    ...options,
    kinds: [sale, settle, cancelling, reversal],
    dockStates: async () => docks,
    onSaved: (tenantId) => saved.push(tenantId),
  }).mount(app);
  return app;
}
let app: ReturnType<typeof makeServer>;

interface Shop {
  tenantId: string;
  outletId: string;
  people: Record<StaffRole, { id: string; pin: string }>;
}

/** Staff are added by a fresh owner row and the real routes, so their PINs are the real ones. */
async function makeShop(): Promise<Shop> {
  const tenantId = randomUUID();
  const outletId = randomUUID();
  await withClient(cluster.url('postgres', 'control'), (c) =>
    c.query(`INSERT INTO tenants (id, name, status) VALUES ($1, 'Cafe', 'active')`, [tenantId]),
  );
  await superuser(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Main')`, [
    tenantId,
    outletId,
  ]);
  const { deriveKey } = await import('../devices/credentials');
  const { hashPin } = await import('../staff/pin');
  const pins = { owner: '2580', manager: '7391', cashier: '4826', waiter: '6174', kitchen: '9053' };
  const people = {} as Shop['people'];
  for (const [role, pin] of Object.entries(pins) as [StaffRole, string][]) {
    const id = randomUUID();
    people[role] = { id, pin };
    await superuser(
      `INSERT INTO staff (tenant_id, id, name, role, pin_hash) VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, id, `The ${role}`, role, await hashPin(deriveKey(SECRET, 'staff-pin'), id, pin)],
    );
  }
  return { tenantId, outletId, people };
}

/** One browser: its cookies, its storage, and a connection that can be cut. */
function makeBrowser() {
  const jar = new Map<string, string>();
  const factory = new IDBFactory();
  const net = {
    up: true,
    /** Runs once, after the server did the work and before the browser hears about it. */
    loseNextAnswer: false,
    paths: [] as string[],
  };
  const request: Fetch = async (input, init) => {
    if (!net.up) throw new TypeError('Failed to fetch');
    const path = String(input);
    net.paths.push(path);
    const headers = new Headers(init?.headers);
    headers.set('origin', ORIGIN);
    headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await app.request(path, { ...init, headers });
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      if (value === '') jar.delete(name);
      else jar.set(name, value);
    }
    if (net.loseNextAnswer && path === '/api/sync') {
      net.loseNextAnswer = false;
      throw new TypeError('Failed to fetch');
    }
    return res;
  };
  const post = (path: string, body: unknown, id: string = randomUUID()) =>
    request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-record-id': id },
      body: JSON.stringify(body),
    });
  let client: OfflineClient | undefined;
  const browser = {
    jar,
    factory,
    net,
    post,
    request,
    get client() {
      client ??= createOfflineClient({
        fetch: request,
        indexedDB: factory,
        now: () => clock,
        automatic: false,
      });
      return client;
    },
    /** Closing a browser ends the staff sign-in (a session cookie) and forgets what was in memory. */
    reopen() {
      client?.close();
      client = undefined;
      jar.delete('__Host-flicker.staff');
    },
    async becomeDeviceOf(shop: Shop): Promise<string> {
      const { deriveKey, hashToken } = await import('../devices/credentials');
      const { createHmac } = await import('node:crypto');
      const id = randomUUID();
      const letters = 'ABCDEFGH';
      const series = `${letters[devicesMade % 8]}${letters[Math.floor(devicesMade / 8) % 8]}`;
      devicesMade += 1;
      await superuser(
        `INSERT INTO devices (tenant_id, id, outlet_id, name, bill_series, token_hash)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [shop.tenantId, id, shop.outletId, `Till ${id}`, series, hashToken('token')],
      );
      const body = `${shop.tenantId}.${id}.token`;
      const sign = createHmac('sha256', deriveKey(SECRET, 'device-cookie'));
      jar.set('__Host-flicker.device', `${body}.${sign.update(body).digest('base64url')}`);
      return id;
    },
    async signIn(person: { id: string; pin: string }) {
      const input = { staffId: person.id, pin: person.pin };
      const res = await post('/api/staff-session', input);
      expect(res.status).toBe(201);
      return browser.client.signedIn(input);
    },
  };
  browsers.push(browser);
  return browser;
}
type Browser = ReturnType<typeof makeBrowser>;
const browsers: { reopen(): void }[] = [];

const sales = (shop: Shop) =>
  superuser(`SELECT * FROM dk_shop_sales WHERE tenant_id = $1 ORDER BY made_at, item`, [
    shop.tenantId,
  ]) as Promise<Record<string, unknown>[]>;
const arrivals = (shop: Shop) =>
  superuser(`SELECT * FROM sync_records WHERE tenant_id = $1 ORDER BY received_at, id`, [
    shop.tenantId,
  ]) as Promise<Record<string, unknown>[]>;
const activity = async (shop: Shop) =>
  (
    (await superuser(`SELECT * FROM activity_log WHERE tenant_id = $1 ORDER BY at`, [
      shop.tenantId,
    ])) as Record<string, unknown>[]
  ).map((r) => [r['action'], r['staff_id'], r['device_id'], r['approved_by'], r['details']]);
/** Another tab of the same browser. */
const openTab = (browser: Browser, fetch: Fetch = browser.request) =>
  createOfflineClient({ fetch, indexedDB: browser.factory, now: () => clock, automatic: false });
/** A door that is shut until it is opened. */
function makeGate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}
const tea = (n = 0) => ({ item: `tea ${n}`, amountPaise: 1000 + n });
const code = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (err: unknown) => (err instanceof OfflineError ? err.code : String(err)),
  );

/** Everything the browser has on disk, as text and numbers. */
async function dump(factory: IDBFactory): Promise<string> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = factory.open('flicker-offline');
    open.onsuccess = () => resolve(open.result as unknown as IDBDatabase);
    open.onerror = () => reject(open.error);
  });
  const out: unknown[] = [];
  for (const name of db.objectStoreNames) {
    out.push(
      await new Promise((resolve) => {
        const all = db.transaction(name).objectStore(name).getAll();
        all.onsuccess = () => resolve([name, all.result]);
      }),
    );
  }
  db.close();
  return JSON.stringify(out, (_, v: unknown) =>
    v instanceof ArrayBuffer ? Buffer.from(v).toString('latin1') : v,
  );
}

let shop: Shop;
let till: Browser;
let tillId: string;

beforeEach(async () => {
  clock = START;
  docks = { shop: true };
  devicesMade = 0;
  trouble = undefined;
  tries = 0;
  saved.length = 0;
  logs.length = 0;
  app = makeServer();
  shop = await makeShop();
  till = makeBrowser();
  tillId = await till.becomeDeviceOf(shop);
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const browser of browsers.splice(0)) browser.reopen();
});

describe('nothing is lost or doubled', () => {
  test('offline, save, close the browser, reopen, reconnect: one of each', async () => {
    await till.signIn(shop.people.cashier);
    till.net.up = false;
    const ids: string[] = [];
    for (let i = 0; i < 60; i++) {
      clock += 1000;
      ids.push((await till.client.save('shop.sale.add', tea(i))).id);
    }
    await till.client.sync();
    expect(till.client.status()).toMatchObject({ online: false, waiting: 60 });

    till.reopen();
    await till.client.refresh();
    expect(till.client.status()).toMatchObject({ device: 'ready', waiting: 60 });
    expect(await sales(shop)).toEqual([]);

    // Nobody has entered a PIN again: the device alone may send what it holds.
    till.net.up = true;
    await till.client.refresh();
    expect(till.client.status()).toMatchObject({ online: true, waiting: 0, stuck: 0 });
    const rows = await sales(shop);
    expect(rows.map((r) => r['id'])).toEqual(ids);
    expect(rows.every((r) => r['staff_id'] === shop.people.cashier.id)).toBe(true);
    expect((rows[59]?.['made_at'] as Date).getTime()).toBe(START + 60_000);
    // Sent in three requests, and the other docks were told.
    expect(saved).toEqual([shop.tenantId, shop.tenantId, shop.tenantId]);

    await till.client.refresh();
    expect(await sales(shop)).toHaveLength(60);
  });

  test('an answer that never arrives does not double anything', async () => {
    await till.signIn(shop.people.cashier);
    till.net.loseNextAnswer = true;
    await till.client.save('shop.sale.add', tea());
    await till.client.sync();
    expect(await sales(shop)).toHaveLength(1);
    expect(till.client.status()).toMatchObject({ online: false, waiting: 1 });
    till.reopen();
    await till.client.sync();
    expect(till.client.status()).toMatchObject({ online: true, waiting: 0 });
    expect(await sales(shop)).toHaveLength(1);
  });

  test('two tabs sending at the same moment', async () => {
    await till.signIn(shop.people.cashier);
    for (let i = 0; i < 10; i++) await till.client.save('shop.sale.add', tea(i));
    const second = createOfflineClient({
      fetch: till.request,
      indexedDB: till.factory,
      now: () => clock,
      automatic: false,
    });
    await Promise.all([till.client.sync(), second.sync()]);
    second.close();
    expect(await sales(shop)).toHaveLength(10);
    expect((await till.client.records()).map((r) => r.outcome?.status)).toEqual(
      Array(10).fill('saved'),
    );
  });

  test('the same id twice: one record, and different content is refused', async () => {
    await till.signIn(shop.people.cashier);
    const id = randomUUID();
    await Promise.all([
      till.client.save('shop.sale.add', tea(), { id }),
      till.client.save('shop.sale.add', tea(), { id }),
    ]);
    expect(await till.client.records()).toHaveLength(1);
    expect(await code(till.client.save('shop.sale.add', tea(2), { id }))).toBe('ID_IN_USE');
    await till.client.sync();

    // Another device that uses the same id never overwrites the first record.
    const other = makeBrowser();
    await other.becomeDeviceOf(shop);
    await other.signIn(shop.people.waiter);
    await other.client.save('shop.sale.add', tea(3), { id });
    await other.client.sync();
    expect(other.client.status()).toMatchObject({ waiting: 0, stuck: 1 });
    expect(await sales(shop)).toMatchObject([{ id, item: 'tea 0' }]);
  });

  test('a busy database holds the queue in order; a broken record does not', async () => {
    await till.signIn(shop.people.cashier);
    await till.client.save('shop.sale.add', tea(1));
    await till.client.save('shop.sale.add', { item: 'broken', amountPaise: 1 });
    await till.client.save('shop.sale.add', { item: 'bad query', amountPaise: 1 });
    await till.client.save('shop.sale.add', { item: 'busy', amountPaise: 1 });
    await till.client.save('shop.sale.add', tea(2));
    await till.client.sync();
    expect((await till.client.records()).map((r) => r.outcome?.status ?? r.state)).toEqual([
      'saved',
      'held',
      'held',
      'waiting',
      'waiting',
    ]);
    // What a failed record did is undone, and the record itself is kept.
    expect((await sales(shop)).map((r) => r['item'])).toEqual(['tea 1']);
    expect((await arrivals(shop)).filter((r) => r['reason'] === 'failed')).toHaveLength(2);
  });

  test('a saved record is never reported as not saved', async () => {
    await till.signIn(shop.people.cashier);
    till.net.up = false;
    const stop = till.client.subscribe(() => {
      throw new Error('a mistake in a screen');
    });
    expect(await code(till.client.save('shop.sale.add', tea(1)))).toBe('no error');
    stop();

    // The record is written, and then the browser's storage fails.
    const add = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (
      this: IDBObjectStore,
      value: unknown,
    ) {
      const request = this.add(value);
      vi.spyOn(IDBObjectStore.prototype, 'count').mockImplementation(() => {
        throw new DOMException('Internal error', 'UnknownError');
      });
      vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(() => {
        throw new DOMException('Internal error', 'UnknownError');
      });
      return request;
    } as never);
    expect(await code(till.client.save('shop.sale.add', tea(2)))).toBe('no error');
    expect(add).toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(await till.client.records()).toHaveLength(2);
  });

  test('a full disk refuses new records and still sends all the old ones, once each', async () => {
    await till.signIn(shop.people.cashier);
    till.net.up = false;
    for (let i = 0; i < 40; i++) await till.client.save('shop.sale.add', tea(i));
    till.net.up = true;
    const full = () => {
      throw new DOMException('Full', 'QuotaExceededError');
    };
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(full);
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(full);
    expect(await code(till.client.save('shop.sale.add', tea(99)))).toBe('STORAGE_FULL');
    till.net.paths.length = 0;
    await till.client.refresh();
    expect(await sales(shop)).toHaveLength(40);
    expect(till.net.paths.filter((p) => p === '/api/sync')).toHaveLength(2);
    // Not written down yet, so still counted, but not sent again and again.
    expect(till.client.status()).toMatchObject({ online: true, waiting: 40 });
    await till.client.refresh();
    expect(till.net.paths.filter((p) => p === '/api/sync')).toHaveLength(2);

    vi.restoreAllMocks();
    await till.client.refresh();
    expect(till.client.status()).toMatchObject({ waiting: 0, stuck: 0 });
    expect(await sales(shop)).toHaveLength(40);
  });

  test('a disk that is really full says so, in each of the ways a browser reports it', async () => {
    await till.signIn(shop.people.cashier);
    till.net.up = false;
    await till.client.save('shop.sale.add', tea(1));
    const quota = () => new DOMException('Full', 'QuotaExceededError');

    // The transaction ends by itself: the request says only AbortError, the transaction why.
    const { add } = IDBObjectStore.prototype;
    const aborts = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
      this: IDBObjectStore,
      ...args
    ) {
      const request = add.apply(this, args);
      const tx = this.transaction as unknown as { _abort(name: string): void };
      queueMicrotask(() => {
        tx._abort('QuotaExceededError');
      });
      return request;
    });
    expect(await code(till.client.save('shop.sale.add', tea(2)))).toBe('STORAGE_FULL');
    aborts.mockRestore();

    // After that the database itself does not open any more.
    till.client.close();
    const opens = vi.spyOn(till.factory, 'open').mockImplementation(() => {
      const request = { error: quota() } as unknown as ReturnType<IDBFactory['open']>;
      queueMicrotask(() => request.onerror?.(new Event('error') as never));
      return request;
    });
    expect(await code(till.client.save('shop.sale.add', tea(2)))).toBe('STORAGE_FULL');
    opens.mockRestore();

    // Nothing was half saved, and with room again it works at once.
    till.reopen();
    await till.client.signInOffline({ ...shop.people.cashier, staffId: shop.people.cashier.id });
    await till.client.save('shop.sale.add', tea(3));
    expect((await till.client.records()).map((r) => r.body)).toEqual([tea(1), tea(3)]);
  });

  test('a refused record that someone has seen stays, and no longer asks for attention', async () => {
    await till.signIn(shop.people.cashier);
    const { id } = await till.client.save('shop.sale.add', tea(1));
    await till.client.sync();
    // The same id with something else in it, from a device that was put back from an old copy.
    const other = makeBrowser();
    await other.becomeDeviceOf(shop);
    await other.signIn(shop.people.cashier);
    await other.client.save('shop.sale.add', tea(2), { id });
    await other.client.sync();
    expect(other.client.status()).toMatchObject({ waiting: 0, stuck: 1 });
    await other.client.markSeen(id);
    expect(other.client.status()).toMatchObject({ waiting: 0, stuck: 0, leftBehind: 0 });
    expect(await other.client.records()).toMatchObject([{ id, state: 'seen', body: tea(2) }]);
    // A record that still waits cannot be waved away.
    other.net.up = false;
    const waiting = await other.client.save('shop.sale.add', tea(3));
    await other.client.markSeen(waiting.id);
    expect(other.client.status()).toMatchObject({ waiting: 1 });
  });

  test('an answer kept in memory is never taken for the answer to another record', async () => {
    await till.signIn(shop.people.cashier);
    await till.client.save('shop.sale.add', tea(1));
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    await till.client.sync();
    vi.restoreAllMocks();
    expect(till.client.status().waiting).toBe(1);

    // Someone clears the browser to make room while the app is open, so the numbers start again.
    await new Promise<void>((resolve, reject) => {
      const request = till.factory.deleteDatabase('flicker-offline');
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error ?? new Error('Not deleted'));
    });
    await till.signIn(shop.people.cashier);
    await till.client.save('shop.sale.add', tea(2));
    await till.client.sync();
    expect((await sales(shop)).map((r) => r['item'])).toEqual(['tea 1', 'tea 2']);
    expect(await till.client.records()).toMatchObject([{ body: tea(2), state: 'sent' }]);
  });

  test('records that a server could not read for a moment arrive later', async () => {
    await till.signIn(shop.people.cashier);
    let older = true;
    const tab = openTab(till, async (input, init) =>
      older && input === '/api/sync'
        ? new Response('{"error":{"code":"VALIDATION_FAILED"}}', { status: 400 })
        : till.request(input, init),
    );
    for (let i = 0; i < 3; i++) await till.client.save('shop.sale.add', tea(i));
    await tab.refresh();
    expect(tab.status()).toMatchObject({ waiting: 0, stuck: 3 });
    older = false;
    await tab.refresh();
    expect(tab.status()).toMatchObject({ stuck: 3 });
    clock += 16 * MINUTE;
    await tab.refresh();
    expect(tab.status()).toMatchObject({ waiting: 0, stuck: 0 });
    expect((await sales(shop)).map((r) => r['item'])).toEqual(['tea 0', 'tea 1', 'tea 2']);

    // A new start of the app does not wait for that.
    older = true;
    await till.signIn(shop.people.cashier);
    await till.client.save('shop.sale.add', tea(3));
    await tab.sync();
    expect(tab.status()).toMatchObject({ stuck: 1 });
    tab.close();
    till.reopen();
    await till.client.refresh();
    expect(await sales(shop)).toHaveLength(4);
  });

  test('a connection to the database that is cut holds nothing back for a manager', async () => {
    await till.signIn(shop.people.cashier);
    for (let i = 0; i < 3; i++) await till.client.save('shop.sale.add', tea(i));
    trouble = 'cut';
    await till.client.sync();
    expect(await arrivals(shop)).toEqual([]);
    expect(till.client.status()).toMatchObject({ online: true, waiting: 3, stuck: 0 });
    await till.client.sync();
    expect((await arrivals(shop)).map((r) => r['status'])).toEqual(Array(3).fill('saved'));
    expect(await sales(shop)).toHaveLength(3);
  });

  test('a slow record is tried again, and one that is always slow blocks nobody', async () => {
    await till.signIn(shop.people.cashier);
    const slow = { item: 'slow', amountPaise: 1 };
    const outcomes = async () =>
      (await till.client.records()).map((r) => r.outcome?.status ?? r.state);
    await till.client.save('shop.sale.add', slow);
    trouble = 'slow';
    await till.client.sync();
    expect(await outcomes()).toEqual(['waiting']);
    trouble = undefined;
    await till.client.sync();
    expect(await outcomes()).toEqual(['saved']);

    tries = 0;
    trouble = 'slow';
    await till.client.save('shop.sale.add', slow);
    await till.client.save('shop.sale.add', tea());
    await till.client.sync();
    await till.client.sync();
    expect(await outcomes()).toEqual(['saved', 'waiting', 'waiting']);
    await till.client.sync();
    expect(await outcomes()).toEqual(['saved', 'held', 'saved']);
    expect(tries).toBe(3);
  });

  test('says no when a record cannot be saved', async () => {
    expect(await code(till.client.save('shop.sale.add', tea()))).toBe('NOT_SET_UP');
    await till.signIn(shop.people.cashier);
    const huge = { item: 'x'.repeat(50_000), amountPaise: 1 };
    expect(await code(till.client.save('shop.sale.add', huge))).toBe('TOO_LARGE');
    till.client.lock();
    expect(await code(till.client.save('shop.sale.add', tea()))).toBe('PIN_REQUIRED');
    expect(await till.client.records()).toEqual([]);
  });

  test('large records are split over requests, and one the server cannot read blocks nobody', async () => {
    await till.signIn(shop.people.cashier);
    till.net.up = false;
    for (let i = 0; i < 4; i++) {
      await till.client.save('shop.sale.add', { item: 'y'.repeat(30_000), amountPaise: i });
    }
    await till.client.save('Not A Kind', {});
    await till.client.save('shop.sale.add', tea());
    till.net.up = true;
    await till.client.sync();
    // The long names break the dock's own limit, so they are held, not lost.
    expect((await till.client.records()).map((r) => r.outcome)).toEqual([
      ...Array(4).fill({ status: 'held', reason: 'invalid' }),
      { status: 'refused', reason: 'unreadable' },
      { status: 'saved' },
    ]);
    expect((await arrivals(shop)).map((r) => String(r['body']).length > 30_000)).toContain(true);
  });
});

describe('rights are checked again on arrival', () => {
  const heldAs = async () =>
    (await arrivals(shop)).map((r) => [r['status'], r['reason'], r['body'] !== null]);

  async function saveOffline(role: StaffRole = 'waiter', kind = 'shop.sale.add') {
    await till.signIn(shop.people[role]);
    till.net.up = false;
    await till.client.save(kind, kind === 'shop.sale.add' ? tea() : {});
    till.net.up = true;
  }

  test.each([
    ['person_left', `UPDATE staff SET active = false WHERE tenant_id = $1 AND role = 'waiter'`],
    [
      'pin_changed',
      `UPDATE staff SET pin_hash = 'v1$new$new' WHERE tenant_id = $1 AND role = 'waiter'`,
    ],
    ['not_allowed', `UPDATE staff SET role = 'kitchen' WHERE tenant_id = $1 AND role = 'waiter'`],
  ])('%s: held, not saved and not lost', async (reason, change) => {
    await saveOffline();
    await superuser(change, [shop.tenantId]);
    await till.client.sync();
    expect(await heldAs()).toEqual([['held', reason, true]]);
    expect(await sales(shop)).toEqual([]);
    expect(till.client.status().waiting).toBe(0);
  });

  test('a role without the right, and a dock switched off meanwhile', async () => {
    await saveOffline('waiter', 'shop.money.reverse');
    await till.client.sync();
    expect(await heldAs()).toEqual([['held', 'not_allowed', true]]);
    await till.client.save('shop.sale.add', tea());
    docks = { shop: false };
    await till.client.sync();
    expect((await heldAs()).map((h) => h[1]).sort()).toEqual(['dock_off', 'not_allowed']);
    await till.client.refresh();
    expect(await code(till.client.save('shop.sale.add', tea()))).toBe('DOCK_OFF');
  });

  test('a dock that became read-only takes what was made before, and what finishes something', async () => {
    mayBegins.length = 0;
    shopWasOn.length = 0;
    await saveOffline();
    clock += 60_000;
    await till.client.save('shop.sale.add', { ...tea(), item: 'late' });
    await till.client.save('shop.sale.settle', {});
    clock += 1;
    docks = { shop: { readOnlySince: new Date(clock) } };
    clock += 60_000;
    // Still without the internet, so it does not know yet.
    await till.client.save('shop.sale.add', { ...tea(), item: 'after' });
    await till.client.save('shop.sale.settle', {});
    await till.client.sync();
    expect((await heldAs()).map((h) => h[1] ?? h[0]).sort()).toEqual([
      'read_only',
      'saved',
      'saved',
      'saved',
      'saved',
    ]);
    expect((await sales(shop)).map((s) => s['item'])).not.toContain('after');
    expect(mayBegins).toEqual([true, false]);
    // A record is told of the docks as they were when it was made.
    expect(shopWasOn).toEqual([true, false]);
    // Now it knows: nothing new, but what is open can be finished without the internet too.
    await till.client.refresh();
    till.net.up = false;
    expect(await code(till.client.save('shop.sale.add', tea()))).toBe('DOCK_OFF');
    await till.client.save('shop.sale.settle', {});
    till.net.up = true;
    await till.client.sync();
    expect((await heldAs()).filter((h) => h[0] === 'saved')).toHaveLength(5);
    // Paid: what was held is still there, and can be taken after all.
    docks = { shop: true };
    expect((await heldAs()).filter((h) => h[0] === 'held')).toEqual([['held', 'read_only', true]]);
  });

  test('a made-up or borrowed pass is not believed', async () => {
    await saveOffline();
    await till.client.sync();
    const send = (record: Record<string, unknown>, tenantId = shop.tenantId) =>
      till.post('/api/sync', {
        tenantId,
        records: [
          {
            id: randomUUID(),
            kind: 'shop.sale.add',
            madeAt: new Date(clock).toISOString(),
            pass: 'v1.e30.x',
            body: JSON.stringify(tea()),
            ...record,
          },
        ],
      });
    const first = async (res: Response) =>
      ((await res.json()) as { results: { status: string; reason?: string }[] }).results[0];
    expect(await first(await send({}))).toMatchObject({ status: 'held', reason: 'person_unknown' });

    // A real pass from another restaurant.
    const otherShop = await makeShop();
    const other = makeBrowser();
    await other.becomeDeviceOf(otherShop);
    const res = await other.post('/api/staff-session', {
      staffId: otherShop.people.owner.id,
      pin: otherShop.people.owner.pin,
    });
    expect(res.status).toBe(201);
    const { pass } = (await (await other.post('/api/offline/start', undefined)).json()) as {
      pass: string;
    };
    expect(await first(await send({ pass }))).toMatchObject({ status: 'refused' });
    expect(await arrivals(otherShop)).toEqual([]);

    // The device's cookie decides the restaurant, whatever the request says.
    expect((await send({}, otherShop.tenantId)).status).toBe(409);
    // Without a device nothing is taken in.
    expect((await makeBrowser().post('/api/sync', {})).status).toBe(401);
    expect(await sales(shop)).toHaveLength(1);
  });

  test('a time outside the pass is held', async () => {
    await till.signIn(shop.people.waiter);
    await till.client.save('shop.sale.add', tea());
    // The server's clock is an hour behind what the device wrote.
    clock -= 60 * MINUTE;
    await till.client.sync();
    expect(await heldAs()).toEqual([['held', 'wrong_time', true]]);
  });

  test('a removed device: its records can no longer be read here, or sent', async () => {
    await saveOffline();
    await superuser(`UPDATE devices SET revoked_at = now() WHERE id = $1`, [tillId]);
    await till.client.refresh();
    expect(till.client.status()).toMatchObject({ device: 'removed', waiting: 0, leftBehind: 1 });
    expect(await code(till.client.records())).toBe('NOT_SET_UP');
    expect(await code(till.client.people())).toBe('NOT_SET_UP');

    // Set up again for the same restaurant, the record opens and arrives. A manager decides.
    await till.becomeDeviceOf(shop);
    await till.signIn(shop.people.waiter);
    await till.client.sync();
    expect(await heldAs()).toEqual([['held', 'device_removed', true]]);
  });
});

describe('approvals', () => {
  const discount = { item: 'thali', amountPaise: 9000, discountPaise: 1000 };

  test("a manager's PIN on the cashier's screen, without the internet", async () => {
    await till.signIn(shop.people.manager);
    await till.signIn(shop.people.cashier);
    till.net.up = false;
    const { id: staffId, pin } = shop.people.manager;
    const approval = await till.client.approve({ staffId, pin, action: 'discounts.give' });
    await till.client.save('shop.sale.add', discount, { approval });
    await till.client.save('shop.sale.add', discount);
    till.net.up = true;
    await till.client.sync();
    expect((await till.client.records()).map((r) => r.outcome)).toEqual([
      { status: 'saved' },
      { status: 'held', reason: 'approval_missing' },
    ]);
    expect(await sales(shop)).toMatchObject([
      { staff_id: shop.people.cashier.id, approved_by: staffId },
    ]);
    // Only the record that was applied is in the log.
    const who = [shop.people.cashier.id, tillId, staffId];
    expect(await activity(shop)).toEqual([
      ['staff.approval_given', ...who, { for: 'discounts.give', synced: true }],
      ['discounts.give', ...who, {}],
    ]);
  });

  test('someone without the right cannot approve, on the device or on the server', async () => {
    await till.signIn(shop.people.waiter);
    await till.signIn(shop.people.cashier);
    const { id: staffId, pin } = shop.people.waiter;
    const input = { staffId, pin, action: 'discounts.give' };
    expect(await code(till.client.approve(input))).toBe('NOT_ALLOWED');
    till.net.up = false;
    expect(await code(till.client.approve(input))).toBe('NOT_ALLOWED');
    const forged = await till.client.approve({ ...input, action: 'orders.take' });
    till.net.up = true;
    await till.client.save('shop.sale.add', discount, { approval: forged });
    await till.client.sync();
    expect((await arrivals(shop))[0]).toMatchObject({ reason: 'approval_missing' });
  });
});

describe('an approval that the dock asks for itself', () => {
  const body = { item: 'gone', free: false };
  const cashier = () => shop.people.cashier.id;

  test('comes from the PIN in the record, or the maker who may alone, and is logged', async () => {
    const { id: managerId, pin } = shop.people.manager;
    await till.signIn(shop.people.manager);
    await till.signIn(shop.people.cashier);
    till.net.up = false;
    const action = 'orders.cancel_accepted';
    const approval = await till.client.approve({ staffId: managerId, pin, action });
    await till.client.save('shop.sale.cancel', body, { approval });
    // It needed nobody after all: then nothing is said of the PIN.
    const unused = await till.client.approve({ staffId: managerId, pin, action });
    await till.client.save('shop.sale.cancel', { ...body, free: true }, { approval: unused });
    till.net.up = true;
    await till.client.sync();
    expect((await sales(shop)).map((r) => r['approved_by'])).toEqual([managerId, null]);
    const who = [cashier(), tillId];
    expect(await activity(shop)).toEqual([
      ['staff.approval_given', ...who, managerId, { for: action, synced: true }],
      ['shop.cancelled', ...who, managerId, {}],
      ['shop.cancelled', ...who, null, {}],
    ]);

    await till.signIn(shop.people.manager);
    await till.client.save('shop.sale.cancel', body);
    await till.client.sync();
    expect((await sales(shop))[2]).toMatchObject({ staff_id: managerId, approved_by: managerId });
    expect((await activity(shop)).slice(3)).toEqual([
      ['shop.cancelled', managerId, tillId, null, {}],
    ]);
  });

  test('without one it is held with nothing done, and a manager may accept it', async () => {
    await till.signIn(shop.people.cashier);
    await till.client.save('shop.sale.cancel', body);
    await till.client.sync();
    const [row] = await arrivals(shop);
    expect(row).toMatchObject({ status: 'held', reason: 'approval_missing' });
    expect(await sales(shop)).toEqual([]);
    await till.signIn(shop.people.manager);
    const res = await till.post(`/api/sync/records/${String(row?.['id'])}/decide`, {
      decision: 'accept',
    });
    expect(await res.json()).toMatchObject({ status: 'saved' });
    expect(await sales(shop)).toMatchObject([
      { staff_id: cashier(), approved_by: shop.people.manager.id },
    ]);
  });
});

describe('with internet the server checks the PIN', () => {
  /** Wrong, and the device alone would take it for the right one. */
  async function lookalike(person: { id: string; pin: string }): Promise<string> {
    const right = await pinCheck(shop.tenantId, person.id, person.pin);
    for (let n = 1000; ; n++) {
      const pin = String(n);
      if (pin !== person.pin && (await pinCheck(shop.tenantId, person.id, pin)) === right) {
        return pin;
      }
    }
  }

  test('for an approval, also by a manager who never used this device', async () => {
    const { id: staffId, pin } = shop.people.manager;
    await till.signIn(shop.people.cashier);
    const ask = { staffId, action: 'discounts.give' };
    const discount = { item: 'thali', amountPaise: 9000, discountPaise: 1000 };
    const approval = await till.client.approve({ ...ask, pin });
    await till.client.save('shop.sale.add', discount, { approval });
    await till.client.sync();
    expect(await sales(shop)).toMatchObject([{ approved_by: staffId }]);

    await till.signIn(shop.people.manager);
    const wrong = await lookalike(shop.people.manager);
    expect(await code(till.client.approve({ ...ask, pin: wrong }))).toBe('PIN_INCORRECT');
    // A server that cannot answer is the same as none.
    till.net.up = false;
    expect(await code(till.client.approve({ ...ask, pin: wrong }))).toBe('no error');
  });

  test('an approval is for one action on one record, for minutes, and not a sign-in', async () => {
    const { id: staffId, pin } = shop.people.manager;
    await till.signIn(shop.people.cashier);
    const { pass: own } = (await (await till.post('/api/offline/start', {})).json()) as {
      pass: string;
    };
    const discount = { item: 'thali', amountPaise: 9000, discountPaise: 1000 };
    const give = (action = 'discounts.give', recordId = randomUUID()) =>
      till.client.approve({ staffId, pin, action, recordId });
    const send = async (record: { id: string; pass: string; approvalPass?: string }) => {
      const madeAt = new Date(clock).toISOString();
      const whole = { kind: 'shop.sale.add', madeAt, body: JSON.stringify(discount), ...record };
      const res = await till.post('/api/sync', { tenantId: shop.tenantId, records: [whole] });
      return ((await res.json()) as { results: { reason?: string; status: string }[] }).results[0];
    };
    const approval = await give();
    const { pass } = approval;
    expect(await send({ id: randomUUID(), pass })).toMatchObject({ reason: 'person_unknown' });
    const missing = { status: 'held', reason: 'approval_missing' };
    expect(await send({ id: randomUUID(), pass: own, approvalPass: pass })).toMatchObject(missing);
    const other = await give('bills.void');
    expect(await send({ id: other.recordId, pass: own, approvalPass: other.pass })).toMatchObject(
      missing,
    );
    clock += 6 * MINUTE;
    const late = await give();
    clock += 6 * MINUTE;
    expect(await send({ id: late.recordId, pass: own, approvalPass: late.pass })).toMatchObject(
      missing,
    );
    expect(await sales(shop)).toEqual([]);

    // The app says so before anything is saved.
    await till.signIn(shop.people.cashier);
    const save = (extra: object) => code(till.client.save('shop.sale.add', discount, extra));
    expect(await save({ approval })).toBe('APPROVAL_EXPIRED');
    expect(await save({ approval, id: randomUUID() })).toBe('NOT_ALLOWED');
    expect(await till.client.records()).toEqual([]);

    // Made in time and sent days later is fine.
    const fresh = await give();
    till.net.up = false;
    expect(await save({ approval: fresh })).toBe('no error');
    clock += 3 * DAY;
    till.net.up = true;
    await till.client.sync();
    expect(await sales(shop)).toMatchObject([{ id: fresh.recordId, approved_by: staffId }]);
  });

  test('for a sign-in, which is then a sign-in on the server too', async () => {
    const { id: staffId, pin } = shop.people.manager;
    await till.signIn(shop.people.manager);
    till.reopen();
    const wrong = await lookalike(shop.people.manager);
    expect(await code(till.client.signInOffline({ staffId, pin: wrong }))).toBe('PIN_INCORRECT');
    expect(await till.client.person()).toBeUndefined();
    expect(await till.client.signInOffline({ staffId, pin })).toMatchObject({ staffId });
    expect((await till.request('/api/staff-session', {})).status).toBe(200);
  });

  test('and a manager removed here, or a wrong device, gets no approval', async () => {
    const { id: staffId, pin } = shop.people.manager;
    await till.signIn(shop.people.cashier);
    const ask = { staffId, pin, action: 'discounts.give', recordId: randomUUID() };
    const other = await makeShop();
    const theirs = { ...ask, staffId: other.people.manager.id };
    expect(await code(till.client.approve(theirs))).toBe('PIN_INCORRECT');
    const noDevice = makeBrowser();
    expect((await noDevice.post('/api/offline/approve', ask)).status).toBe(401);
    await superuser(`UPDATE staff SET active = false WHERE id = $1`, [staffId]);
    expect(await code(till.client.approve(ask))).toBe('PIN_INCORRECT');
  });
});

describe('conflicts are shown to staff', () => {
  const list = async (browser: Browser) =>
    (await (await browser.request('/api/sync/records', {})).json()) as {
      mayDecide: boolean;
      records: { id: string; reason: string; body: string }[];
    };
  const decide = async (id: string, decision: string) => {
    const res = await till.post(`/api/sync/records/${id}/decide`, { decision });
    return { http: res.status, ...((await res.json()) as object) };
  };

  test('a manager accepts, dismisses, or has seen it; others only look', async () => {
    await till.signIn(shop.people.waiter);
    const ids: string[] = [];
    for (const item of ['sold out', 'sold out', 'paid twice']) {
      ids.push((await till.client.save('shop.sale.add', { item, amountPaise: 5 })).id);
    }
    await till.client.sync();
    await till.client.refresh();
    expect(till.client.status().attention).toBe(3);
    // Money that was really taken is saved, and flagged.
    expect((await sales(shop)).map((r) => r['item'])).toEqual(['paid twice']);

    const [accepted = '', dismissed = '', seen = ''] = ids;
    const seenByWaiter = await list(till);
    expect([seenByWaiter.mayDecide, seenByWaiter.records.length]).toEqual([false, 3]);
    expect(await decide(accepted, 'accept')).toMatchObject({ http: 403 });

    await till.signIn(shop.people.kitchen);
    expect((await list(till)).records).toEqual([]);

    await till.signIn(shop.people.manager);
    expect((await list(till)).records.map((r) => r.reason).sort()).toEqual([
      'paid_twice',
      'sold_out',
      'sold_out',
    ]);
    // A tap that is sent twice counts once.
    expect(await Promise.all([decide(accepted, 'accept'), decide(accepted, 'accept')])).toEqual([
      { http: 200, id: accepted, status: 'saved' },
      { http: 200, id: accepted, status: 'saved' },
    ]);
    expect(await decide(dismissed, 'dismiss')).toMatchObject({ status: 'dismissed' });
    expect(await decide(dismissed, 'accept')).toMatchObject({ status: 'dismissed' });
    expect(await decide(seen, 'seen')).toMatchObject({ status: 'saved' });
    expect(await decide(randomUUID(), 'accept')).toMatchObject({ http: 404 });

    expect(await sales(shop)).toMatchObject(
      [
        { item: 'paid twice', approved_by: null },
        { item: 'sold out', id: accepted, approved_by: shop.people.manager.id },
      ].sort((a, b) => a.item.localeCompare(b.item)),
    );
    expect((await list(till)).records).toEqual([]);
    const who = [shop.people.manager.id, tillId, null];
    const about = { kind: 'shop.sale.add', reason: 'sold_out' };
    expect(await activity(shop)).toEqual([
      ['sync.accepted', ...who, about],
      ['sync.dismissed', ...who, about],
      ['sync.seen', ...who, { ...about, reason: 'paid_twice' }],
    ]);
    // What was dismissed is still there to look up.
    const rows = await arrivals(shop);
    expect(rows.find((r) => r['id'] === dismissed)).toMatchObject({
      decided_by: shop.people.manager.id,
      body: JSON.stringify({ item: 'sold out', amountPaise: 5 }),
    });
  });

  test('another restaurant can neither see nor decide it', async () => {
    await till.signIn(shop.people.waiter);
    const { id } = await till.client.save('shop.sale.add', { item: 'sold out', amountPaise: 5 });
    await till.client.sync();
    const otherShop = await makeShop();
    const other = makeBrowser();
    await other.becomeDeviceOf(otherShop);
    await other.signIn(otherShop.people.manager);
    expect((await list(other)).records).toEqual([]);
    const res = await other.post(`/api/sync/records/${id}/decide`, { decision: 'accept' });
    expect(res.status).toBe(404);
    expect(other.client.status().attention).toBe(0);
  });
});

describe('what a screen of one person loaded', () => {
  const cashier = () => shop.people.cashier.id;
  const waiter = () => shop.people.waiter.id;

  test('is theirs alone, and is not kept under the next person’s name', async () => {
    await till.signIn(shop.people.cashier);
    await till.client.saveView(cashier(), 'orders:menu', ['tea']);
    expect(await till.client.readView(cashier(), 'orders:menu')).toEqual({
      value: ['tea'],
      savedAt: START,
    });
    await till.signIn(shop.people.waiter);
    expect(await till.client.readView(waiter(), 'orders:menu')).toBeUndefined();
    // An answer for the cashier that arrives after the waiter's PIN.
    expect(await code(till.client.saveView(cashier(), 'orders:menu', ['late']))).toBe(
      'PIN_REQUIRED',
    );
    expect(await code(till.client.readView(cashier(), 'orders:menu'))).toBe('PIN_REQUIRED');
    till.net.up = false;
    const { id, pin } = shop.people.cashier;
    await till.client.signInOffline({ staffId: id, pin });
    expect(await till.client.readView(id, 'orders:menu')).toMatchObject({ value: ['tea'] });
  });

  test('goes with a new role, and with the device', async () => {
    const copies = async () => (await dump(till.factory)).split('view/').length - 1;
    await till.signIn(shop.people.cashier);
    await till.client.saveView(cashier(), 'orders:menu', ['tea']);
    expect(await copies()).toBe(1);
    await superuser(`UPDATE staff SET role = 'waiter' WHERE id = $1`, [cashier()]);
    await till.client.refresh();
    expect(await copies()).toBe(0);
    expect(await till.client.readView(cashier(), 'orders:menu')).toBeUndefined();
    await till.client.saveView(cashier(), 'orders:menu', ['tea']);
    await superuser(`UPDATE devices SET revoked_at = now() WHERE id = $1`, [tillId]);
    await till.client.refresh();
    expect(till.client.status().device).toBe('removed');
    expect(await copies()).toBe(0);
  });

  test('a record from their screen is never saved for the next person', async () => {
    await till.signIn(shop.people.cashier);
    await till.signIn(shop.people.waiter);
    const late = till.client.save('shop.sale.add', tea(1), { as: cashier() });
    expect(await code(late)).toBe('PIN_REQUIRED');
    till.client.lock();
    expect(await code(till.client.save('shop.sale.add', tea(1), { as: waiter() }))).toBe(
      'PIN_REQUIRED',
    );
    expect(await till.client.records()).toEqual([]);
  });
});

test('two tabs that count on from one number never get the same', async () => {
  await till.signIn(shop.people.cashier);
  const tabs = [till.client, openTab(till), openTab(till)];
  const next = (tab: OfflineClient) => tab.changeCopy<number>('last', (n = 0) => n + 1);
  const given = await Promise.all([...tabs, ...tabs, ...tabs].map(next));
  expect(given.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  for (const tab of tabs.slice(1)) tab.close();
});

describe('one restaurant after another in the same browser', () => {
  test('a window of the restaurant before saves nothing in the new one', async () => {
    const [mine, other] = [await makeShop(), await makeShop()];
    const till = makeBrowser();
    await till.becomeDeviceOf(mine);
    await till.signIn(mine.people.cashier);
    till.net.up = false;
    const { id } = await till.client.save('shop.sale.add', tea(1));
    till.net.up = true;

    // Another window sets the browser up for a different restaurant. This one stays open.
    await till.becomeDeviceOf(other);
    const tab = openTab(till);
    const { id: staffId, pin } = other.people.owner;
    expect((await till.post('/api/staff-session', { staffId, pin })).status).toBe(201);
    await tab.signedIn({ staffId, pin });
    expect(await code(till.client.save('shop.sale.add', tea(2)))).toBe('NOT_THIS_RESTAURANT');
    await tab.save('shop.sale.add', tea(3));
    await tab.sync();
    await till.client.sync();
    expect(await sales(other)).toMatchObject([{ item: 'tea 3' }]);
    expect(await sales(mine)).toEqual([]);
    tab.close();

    // What was made in the first one is sent there once the browser belongs to it again.
    await till.becomeDeviceOf(mine);
    await till.signIn(mine.people.cashier);
    await till.client.sync();
    expect(await sales(mine)).toMatchObject([{ id, item: 'tea 1' }]);
    expect(await sales(other)).toHaveLength(1);
  });

  test('the first one’s data cannot be read, and its unsent records are not lost', async () => {
    await till.signIn(shop.people.cashier);
    await till.client.saveCopy('menu', { dish: 'secret-recipe' });
    expect(await till.client.readCopy('menu')).toEqual({ dish: 'secret-recipe' });
    till.net.up = false;
    const { id } = await till.client.save('shop.sale.add', { item: 'secret-item', amountPaise: 7 });
    till.net.up = true;

    const otherShop = await makeShop();
    await till.becomeDeviceOf(otherShop);
    await till.signIn(otherShop.people.owner);
    await till.client.sync();
    expect(await till.client.readCopy('menu')).toBeUndefined();
    expect(await till.client.records()).toEqual([]);
    expect((await till.client.people()).map((p) => p.staffId)).toEqual([otherShop.people.owner.id]);
    expect(till.client.status()).toMatchObject({ waiting: 0, leftBehind: 1 });
    const { id: staffId, pin } = shop.people.cashier;
    expect(await code(till.client.signInOffline({ staffId, pin }))).toBe('PIN_INCORRECT');
    till.net.up = false;
    expect(await code(till.client.signInOffline({ staffId, pin }))).toBe('NOT_KNOWN_HERE');
    till.net.up = true;
    const disk = await dump(till.factory);
    // The record is there, but sealed, and no key for it is.
    expect(disk).toContain(id);
    expect(disk).not.toMatch(/secret-item|secret-recipe|The cashier/);
    const stores = Object.fromEntries(JSON.parse(disk) as [string, unknown[]][]) as unknown as {
      device: { keys: object }[];
      outbox: { sealed: { keyId: string } }[];
    };
    expect(stores.outbox).toHaveLength(1);
    expect(Object.keys(stores.device[0]?.keys ?? {})).toHaveLength(1);
    expect(stores.device[0]?.keys).not.toHaveProperty(stores.outbox[0]?.sealed.keyId ?? '');
    expect(await sales(otherShop)).toEqual([]);

    await till.becomeDeviceOf(shop);
    await till.signIn(shop.people.cashier);
    await till.client.sync();
    expect(await sales(shop)).toMatchObject([{ id, item: 'secret-item' }]);
  });

  test('a late answer for the first one leaves the second one alone', async () => {
    await till.signIn(shop.people.cashier);
    const gate = makeGate();
    const asked = makeGate();
    const tab = openTab(till, async (input, init) => {
      const res = await till.request(input, init);
      asked.open();
      await gate.opened;
      return res;
    });
    await superuser(`UPDATE devices SET revoked_at = now() WHERE id = $1`, [tillId]);
    const late = tab.refresh();
    await asked.opened;
    const other = await makeShop();
    await till.becomeDeviceOf(other);
    await till.signIn(other.people.cashier);
    gate.open();
    await late;
    expect(tab.status().device).toBe('ready');
    tab.close();
    expect(await code(till.client.save('shop.sale.add', tea()))).toBe('no error');
    await till.client.sync();
    expect(await sales(other)).toHaveLength(1);
  });

  test('nothing on the disk is readable text while in use either', async () => {
    await till.signIn(shop.people.cashier);
    await till.client.saveCopy('menu', { dish: 'secret-recipe' });
    await till.client.save('shop.sale.add', { item: 'secret-item', amountPaise: 7 });
    const disk = await dump(till.factory);
    expect(disk).not.toMatch(/secret-item|secret-recipe|The cashier|"4826"/);
  });
});

describe('PINs without the internet', () => {
  /** A PIN that is wrong and is also noticed: one wrong PIN in 256 is not. */
  async function wrongPin(person: { id: string; pin: string }): Promise<string> {
    const right = await pinCheck(shop.tenantId, person.id, person.pin);
    for (let n = 1000; ; n++) {
      if ((await pinCheck(shop.tenantId, person.id, String(n))) !== right) return String(n);
    }
  }

  test('what the device keeps fits dozens of PINs, and is the same on every device', async () => {
    const { id, pin } = shop.people.manager;
    const kept = await pinCheck(shop.tenantId, id, pin);
    let fits = 0;
    for (let n = 0; n < 10_000; n++) {
      if ((await pinCheck(shop.tenantId, id, String(n).padStart(4, '0'))) === kept) fits++;
    }
    expect(fits).toBeGreaterThan(15);
    expect(fits).toBeLessThan(80);
  });

  test('works after a restart for people who used this device, and nobody else', async () => {
    await till.signIn(shop.people.cashier);
    till.reopen();
    till.net.up = false;
    expect(await till.client.person()).toBeUndefined();
    const { id: staffId, pin } = shop.people.cashier;
    expect(await till.client.signInOffline({ staffId, pin })).toMatchObject({
      name: 'The cashier',
      role: 'cashier',
    });
    await till.client.save('shop.sale.add', tea());
    const owner = { staffId: shop.people.owner.id, pin: shop.people.owner.pin };
    expect(await code(till.client.signInOffline(owner))).toBe('NOT_KNOWN_HERE');
    till.net.up = true;
    await till.client.sync();
    expect(await sales(shop)).toHaveLength(1);
  });

  // When the free daily requests are used up, Cloudflare answers every /api address with its own
  // page: error 1027, or the app's first page if a site is set to "fail open" (infra/edge/README.md).
  test.each([429, 200])(
    'staff carry on while a web page answers %i instead of us',
    async (status) => {
      await till.signIn(shop.people.cashier);
      till.reopen();
      let spent = true;
      const page = () =>
        new Response('<!doctype html><title>Error 1027</title>', {
          status,
          headers: { 'content-type': 'text/html' },
        });
      const tab = openTab(till, async (path, init) => (spent ? page() : till.request(path, init)));
      try {
        const { id: staffId, pin } = shop.people.cashier;
        await tab.signInOffline({ staffId, pin });
        await tab.save('shop.sale.add', tea());
        await tab.sync();
        expect(tab.status()).toMatchObject({ online: false, waiting: 1 });
        expect(await sales(shop)).toHaveLength(0);

        spent = false;
        await tab.sync();
        await tab.sync();
        expect(tab.status()).toMatchObject({ online: true, waiting: 0 });
        expect(await sales(shop)).toHaveLength(1);
      } finally {
        tab.close();
      }
    },
  );

  test('five wrong PINs lock, also when sent together and after a restart', async () => {
    await till.signIn(shop.people.cashier);
    till.net.up = false;
    const { id: staffId, pin } = shop.people.cashier;
    const wrong = { staffId, pin: await wrongPin(shop.people.cashier) };
    const tries = await Promise.all(
      Array.from({ length: 7 }, () => code(till.client.signInOffline(wrong))),
    );
    expect(tries.sort()).toEqual([
      ...Array(4).fill('PIN_INCORRECT'),
      ...Array(3).fill('PIN_LOCKED'),
    ]);
    till.reopen();
    expect(await code(till.client.signInOffline({ staffId, pin }))).toBe('PIN_LOCKED');
    // Setting the clock back does not help, waiting does.
    clock -= DAY;
    expect(await code(till.client.signInOffline({ staffId, pin }))).toBe('PIN_LOCKED');
    clock += DAY + 5 * MINUTE;
    expect(await till.client.signInOffline({ staffId, pin })).toMatchObject({ staffId });
  });

  test('ten wrong PINs in all, whatever the clock says, and then only the server helps', async () => {
    await till.signIn(shop.people.cashier);
    await till.signIn(shop.people.manager);
    till.net.up = false;
    const { id: staffId, pin } = shop.people.manager;
    const wrong = { staffId, pin: await wrongPin(shop.people.manager) };
    const action = 'discounts.give';
    for (let n = 1; n <= 9; n++) {
      expect(await code(till.client.approve({ ...wrong, action }))).toMatch(/INCORRECT|LOCKED/);
      clock += DAY / 24;
      // The right PIN in between ends the lock, but the wrong ones stay counted.
      if (n % 4 === 0) await till.client.signInOffline({ staffId, pin });
    }
    expect(await code(till.client.approve({ ...wrong, action }))).toBe('PIN_NEEDS_INTERNET');
    clock += 3 * DAY;
    till.reopen();
    expect(await code(till.client.signInOffline({ staffId, pin }))).toBe('PIN_NEEDS_INTERNET');
    // Others are not affected.
    const { id, pin: theirs } = shop.people.cashier;
    await till.client.signInOffline({ staffId: id, pin: theirs });

    till.net.up = true;
    await till.client.signInOffline({ staffId, pin });
    till.net.up = false;
    expect(await till.client.signInOffline({ staffId, pin })).toMatchObject({ staffId });
  });

  test('a refresh in another tab does not remove someone who just signed in', async () => {
    await till.signIn(shop.people.cashier);
    clock += 14 * DAY + MINUTE;
    const gate = makeGate();
    const reading = makeGate();
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'decrypt').mockImplementationOnce(async (...args) => {
      reading.open();
      await gate.opened;
      return decrypt(...args);
    });
    const tab = openTab(till);
    const late = tab.refresh();
    await reading.opened;
    await till.signIn(shop.people.cashier);
    gate.open();
    await late;
    tab.close();
    vi.restoreAllMocks();
    expect(await till.client.people()).toHaveLength(1);
    till.net.up = false;
    const { id: staffId, pin } = shop.people.cashier;
    expect(await till.client.signInOffline({ staffId, pin })).toMatchObject({ staffId });
  });

  test('the device locks itself when idle, and a touch does not unlock it', async () => {
    await till.signIn(shop.people.cashier);
    clock += 4 * MINUTE;
    till.client.touch();
    clock += 4 * MINUTE;
    expect(await till.client.person()).toBeDefined();
    clock += 5 * MINUTE;
    till.client.touch();
    expect(await till.client.person()).toBeUndefined();
    expect(await code(till.client.save('shop.sale.add', tea()))).toBe('PIN_REQUIRED');
  });

  test('on the next contact, people who left or have a new PIN are forgotten', async () => {
    for (const role of ['cashier', 'waiter', 'kitchen'] as const) {
      await till.signIn(shop.people[role]);
    }
    await superuser(`UPDATE staff SET active = false WHERE id = $1`, [shop.people.waiter.id]);
    await superuser(`UPDATE staff SET pin_hash = 'v1$a$b' WHERE id = $1`, [shop.people.cashier.id]);
    await superuser(`UPDATE staff SET role = 'manager' WHERE id = $1`, [shop.people.kitchen.id]);
    expect(await till.client.people()).toHaveLength(3);
    await till.client.refresh();
    expect(await till.client.people()).toMatchObject([
      { staffId: shop.people.kitchen.id, role: 'manager' },
    ]);
  });
});

test('the feature list lasts 14 days, with a warning, and what was saved still goes out', async () => {
  await till.signIn(shop.people.cashier);
  till.net.up = false;
  await till.client.save('shop.sale.add', tea());
  const { id: staffId, pin } = shop.people.cashier;
  const features = async () => {
    await till.client.refresh();
    const { state, daysLeft } = till.client.status().features;
    return [state, daysLeft];
  };
  clock = START + 9 * DAY;
  expect(await features()).toEqual(['fresh', 5]);
  clock = START + 10 * DAY;
  expect(await features()).toEqual(['ending', 4]);
  clock = START + 14 * DAY - MINUTE;
  await till.client.signInOffline({ staffId, pin });
  await till.client.save('shop.sale.add', tea(1));
  clock = START + 14 * DAY;
  expect(await features()).toEqual(['expired', 0]);
  expect(await code(till.client.save('shop.sale.add', tea(2)))).toBe('PIN_REQUIRED');
  expect(await code(till.client.signInOffline({ staffId, pin }))).toBe('NOT_KNOWN_HERE');
  // Setting the clock back does not start it again.
  clock = START;
  expect(await code(till.client.signInOffline({ staffId, pin }))).toBe('NOT_KNOWN_HERE');

  clock = START + 20 * DAY;
  till.net.up = true;
  expect(await features()).toEqual(['fresh', 14]);
  expect(till.client.status().waiting).toBe(0);
  expect(await sales(shop)).toHaveLength(2);
});

test('a device with a wrong clock writes the right time', async () => {
  const real = clock;
  const wrong = createOfflineClient({
    fetch: till.request,
    indexedDB: till.factory,
    now: () => real - 400 * DAY,
    automatic: false,
  });
  const { id: staffId, pin } = shop.people.cashier;
  await till.post('/api/staff-session', { staffId, pin });
  await wrong.signedIn({ staffId, pin });
  await wrong.save('shop.sale.add', tea());
  await wrong.sync();
  wrong.close();
  expect((await sales(shop)).map((r) => (r['made_at'] as Date).getTime())).toEqual([real]);
});

test('logs hold no names, items, PINs or passes', async () => {
  await till.signIn(shop.people.cashier);
  await till.client.save('shop.sale.add', { item: 'marker-item', amountPaise: 1 });
  await till.client.save('shop.sale.add', { item: 'broken', amountPaise: 1 });
  await till.client.sync();
  expect(logs.length).toBeGreaterThan(0);
  expect(logs.join('\n')).not.toMatch(/marker-item|The cashier|"4826"|v1\.ey/);
});

test('a kind must name its dock and be registered once', () => {
  expect(() => defineSyncKind({ ...sale, kind: 'other.sale.add' })).toThrow('must start with');
  const options = {
    databases: { control: controlDb, data: dataDb },
    auth: { readSession: async () => null, endSession: async () => undefined },
    secret: SECRET,
    dockStates: async () => ({}),
  };
  expect(() => createOfflineService({ ...options, kinds: [sale, sale] })).toThrow('Duplicate');
});
