import { createHmac, randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { sql } from 'drizzle-orm';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { deriveKey, hashToken } from '../devices/credentials';
import { createOfflineClient, OfflineError, type OfflineClient } from '../offline/client';
import { createOfflineService, defineSyncKind } from '../offline/server';
import { createStationApp } from '../src/app';
import { createLogger } from '../src/logger';
import { createStaffService, type StaffRole } from '../staff';
import { hashPin } from '../staff/pin';
import {
  createCollector,
  createQr,
  defineQrKind,
  defineQrRequest,
  QrError,
  requestCodes,
  type Preview,
  type Scanned,
} from './index';

// Devices without the internet that only see each other's codes, then the real routes and Postgres.
vi.setConfig({ testTimeout: 20_000 });
vi.stubGlobal('IDBKeyRange', IDBKeyRange);

const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const SECRET = 'unit-test-placeholder-only-value-not-real';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-12-28T10:00:00Z');

let controlDb: Database;
let dataDb: Database;
let clock = START;
let docks: Record<string, boolean>;
let devicesMade = 0;

const superuser = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'data'), async (c) => (await c.query(text, values)).rows);

beforeAll(async () => {
  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'), { max: 10 });
  // Stand in for a dock's tables. No ON CONFLICT anywhere: a second arrival would be an error.
  await withClient(cluster.url('flicker_owner', 'data'), (c) =>
    c.query(`
      CREATE TABLE dk_shop_orders (
        tenant_id uuid NOT NULL, id uuid NOT NULL, item text NOT NULL, price bigint,
        staff_id uuid NOT NULL, approved_by uuid, PRIMARY KEY (tenant_id, id));
      CREATE TABLE dk_shop_ready (
        tenant_id uuid NOT NULL, id uuid NOT NULL, order_id uuid NOT NULL,
        PRIMARY KEY (tenant_id, id),
        FOREIGN KEY (tenant_id, order_id) REFERENCES dk_shop_orders (tenant_id, id));
      SELECT app.protect('dk_shop_orders'), app.protect('dk_shop_ready');
      GRANT SELECT, INSERT ON dk_shop_orders, dk_shop_ready TO flicker_app;`),
  );
});
afterAll(async () => {
  await Promise.allSettled([controlDb.close(), dataDb.close()]);
});

const orderBody = z.strictObject({
  item: z.string().max(4000),
  /** Set when it is not the menu's price. */
  pricePaise: z.int().min(0).optional(),
});
const readyBody = z.strictObject({ orderId: z.uuid() });
const syncKinds = [
  defineSyncKind({
    kind: 'shop.order.add',
    dockId: 'shop',
    permission: 'orders.take',
    body: orderBody,
    approval: (b) => (b.pricePaise === undefined ? undefined : 'prices.override'),
    async save({ tx, session, record, staffId, approvedBy }, b) {
      await tx.execute(sql`
        INSERT INTO dk_shop_orders (tenant_id, id, item, price, staff_id, approved_by)
        VALUES (${session.tenantId}, ${record.id}, ${b.item}, ${b.pricePaise ?? null}, ${staffId},
                ${approvedBy ?? null})`);
      return undefined;
    },
  }),
  defineSyncKind({
    kind: 'shop.order.ready',
    dockId: 'shop',
    permission: 'orders.take',
    body: readyBody,
    async save({ tx, session, record }, b) {
      await tx.execute(sql`INSERT INTO dk_shop_ready (tenant_id, id, order_id)
        VALUES (${session.tenantId}, ${record.id}, ${b.orderId})`);
      return undefined;
    },
  }),
];
const orderKind = defineQrKind({
  kind: 'shop.order.add',
  body: orderBody,
  view: (b) => ({ title: 'Order', lines: [{ text: b.item }] }),
  approval: (b) =>
    b.pricePaise === undefined
      ? undefined
      : { action: 'prices.override', text: `${b.item} at ${b.pricePaise / 100}` },
});
const readyKind = defineQrKind({
  kind: 'shop.order.ready',
  body: readyBody,
  view: () => ({ title: 'Ready', lines: [] }),
});
const dinerOrder = defineQrRequest({
  kind: 'shop.order.request',
  body: z.strictObject({ item: z.string().max(100), discount: z.boolean().optional() }),
  toRecord: async (b, { read }) => {
    const prices = await read<Readonly<Record<string, number>>>('/prices');
    const totalPaise = prices?.[b.item];
    if (b.item === 'Sold out tea') throw new QrError('NOT_POSSIBLE', 'Tea is sold out.');
    return {
      kind: 'shop.order.add',
      body: { item: b.item, ...(b.discount === true ? { pricePaise: 1 } : {}) },
      ...(totalPaise === undefined
        ? {}
        : { view: { title: 'Order', lines: [{ text: b.item }], totalPaise } }),
    };
  },
});

const logs: string[] = [];
function makeServer() {
  const server = createStationApp({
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
  createStaffService(options).mount(server);
  createOfflineService({ ...options, kinds: syncKinds, dockStates: async () => docks }).mount(
    server,
  );
  return server;
}
let app: ReturnType<typeof makeServer>;

interface Shop {
  tenantId: string;
  outletId: string;
  people: Record<StaffRole, { id: string; pin: string }>;
}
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

const open: OfflineClient[] = [];
/** A phone of the shop, with these people signed in there, the last one now, and no internet. */
async function makePhone(shop: Shop, ...roles: StaffRole[]) {
  const jar = new Map<string, string>();
  const net = { up: true, skew: 0, sent: [] as string[] };
  const request: typeof fetch = async (input, init) => {
    if (!net.up) throw new TypeError('Failed to fetch');
    const headers = new Headers(init?.headers);
    headers.set('origin', ORIGIN);
    headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    if (String(input) === '/api/sync') net.sent.push(String(init?.body));
    const res = await app.request(String(input), { ...init, headers });
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      if (value === '') jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
  const client = createOfflineClient({
    fetch: request,
    indexedDB: new IDBFactory(),
    now: () => clock + net.skew,
    automatic: false,
  });
  open.push(client);
  const qr = createQr({
    offline: client,
    kinds: [orderKind, readyKind],
    requests: [dinerOrder],
    read: async <A>() => ({ 'Priced tea': 4_000 }) as A,
  });
  /** Sets this browser up as a device of a shop, with these people. */
  async function moveTo(shop: Shop, ...roles: StaffRole[]) {
    net.up = true;
    jar.clear();
    const deviceId = randomUUID();
    const letters = 'ABCDEFGH';
    const series = `${letters[devicesMade % 8]}${letters[Math.floor(devicesMade / 8) % 8]}`;
    devicesMade += 1;
    await superuser(
      `INSERT INTO devices (tenant_id, id, outlet_id, name, bill_series, token_hash)
     VALUES ($1, $2, $3, $4, $5, $6)`,
      [shop.tenantId, deviceId, shop.outletId, `Phone ${deviceId}`, series, hashToken('token')],
    );
    const cookie = `${shop.tenantId}.${deviceId}.token`;
    const signature = createHmac('sha256', deriveKey(SECRET, 'device-cookie')).update(cookie);
    jar.set('__Host-flicker.device', `${cookie}.${signature.digest('base64url')}`);
    for (const role of roles) {
      const { id: staffId, pin } = shop.people[role];
      const res = await request('/api/staff-session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-record-id': randomUUID() },
        body: JSON.stringify({ staffId, pin }),
      });
      expect(res.status).toBe(201);
      await client.signedIn({ staffId, pin });
    }
    net.up = false;
    return deviceId;
  }
  const deviceId = await moveTo(shop, ...roles);
  const phone = {
    deviceId,
    moveTo,
    client,
    qr,
    net,
    async order(item = 'tea', pricePaise?: number) {
      const body = { item, ...(pricePaise !== undefined ? { pricePaise } : {}) };
      return (await client.save('shop.order.add', body)).id;
    },
    async connect() {
      net.up = true;
      await client.sync();
      net.up = false;
    },
    outcomes: async () => (await client.records()).map((r) => r.outcome),
  };
  return phone;
}
type Phone = Awaited<ReturnType<typeof makePhone>>;

/** What the camera sees, put back together. */
async function scan(codes: readonly string[]): Promise<Scanned> {
  const add = createCollector();
  for (const code of codes) {
    const step = await add(code);
    if (step.state === 'done') return step.scanned;
  }
  throw new Error('Not complete');
}
const show = async (from: Phone, to: Phone, ...ids: string[]) =>
  to.qr.read(await scan(await from.qr.send(ids)));
const askFor = async (to: Phone, id: string, body: unknown) =>
  to.qr.read(await scan(await requestCodes({ id, kind: 'shop.order.request', body })));

const orders = (shop: Shop) =>
  superuser(`SELECT id, item, staff_id, approved_by FROM dk_shop_orders WHERE tenant_id = $1`, [
    shop.tenantId,
  ]) as Promise<Record<string, unknown>[]>;
const arrivals = (shop: Shop) =>
  superuser(`SELECT * FROM sync_records WHERE tenant_id = $1`, [shop.tenantId]) as Promise<
    Record<string, unknown>[]
  >;
const code = (work: Promise<unknown>) =>
  work.then(
    () => 'no error',
    (err: unknown) =>
      err instanceof OfflineError || err instanceof QrError ? err.code : String(err),
  );

let shop: Shop;
let waiter: Phone;
let counter: Phone;

beforeEach(async () => {
  clock = START;
  docks = { shop: true };
  devicesMade = 0;
  logs.length = 0;
  app = makeServer();
  shop = await makeShop();
  waiter = await makePhone(shop, 'waiter');
  counter = await makePhone(shop, 'manager', 'cashier');
});
afterEach(() => {
  for (const client of open.splice(0)) client.close();
});

describe('from one device to another', () => {
  test('nothing is saved before it is accepted, and then it arrives once', async () => {
    const ids = [await waiter.order('dosa'), await waiter.order('coffee')];
    const preview = await show(waiter, counter, ...[...ids].reverse());
    expect(preview).toMatchObject({ source: 'staff', from: 'The waiter', needsManager: false });
    // In the order they were made.
    expect(preview.items.map((i) => [i.id, i.view.lines[0]?.text, i.here])).toEqual([
      [ids[0], 'dosa', false],
      [ids[1], 'coffee', false],
    ]);
    expect(await counter.client.records()).toEqual([]);

    expect(await counter.qr.accept(preview)).toEqual({ added: ids });
    expect(await counter.client.records('shop.order.add')).toMatchObject([
      { id: ids[0], body: { item: 'dosa' }, staffId: shop.people.waiter.id, received: true },
      { id: ids[1], received: true },
    ]);

    // Whoever has internet first brings it, and the other changes nothing.
    await counter.connect();
    await waiter.connect();
    expect(await counter.outcomes()).toEqual([{ status: 'saved' }, { status: 'saved' }]);
    expect(await waiter.outcomes()).toEqual([{ status: 'saved' }, { status: 'saved' }]);
    const found = await orders(shop);
    expect(found).toHaveLength(2);
    expect(found.map((o) => o['staff_id'])).toEqual(Array(2).fill(shop.people.waiter.id));
    expect((await arrivals(shop)).map((r) => r['device_id'])).toEqual(
      Array(2).fill(waiter.deviceId),
    );
  });

  test('both devices at the same moment', async () => {
    const id = await waiter.order();
    await counter.qr.accept(await show(waiter, counter, id));
    await Promise.all([waiter.connect(), counter.connect()]);
    expect(await orders(shop)).toHaveLength(1);
    expect(await counter.outcomes()).toEqual([{ status: 'saved' }]);
    expect(await waiter.outcomes()).toEqual([{ status: 'saved' }]);
  });

  test('scanning twice changes nothing: at once, later, after sending, and on the own device', async () => {
    const id = await waiter.order();
    const first = await show(waiter, counter, id);
    const second = await show(waiter, counter, id);
    expect(await counter.qr.accept(first)).toEqual({ added: [id] });
    expect(await counter.qr.accept(first)).toEqual({ added: [] });
    expect(await counter.qr.accept(second)).toEqual({ added: [] });
    await counter.connect();
    const again = await show(waiter, counter, id);
    expect(again.items[0]?.here).toBe(true);
    expect(await counter.qr.accept(again)).toEqual({ added: [] });
    expect(await counter.client.records()).toHaveLength(1);
    expect((await show(waiter, waiter, id)).items[0]?.here).toBe(true);
    expect(await orders(shop)).toHaveLength(1);
  });

  test('part of a set may be here already', async () => {
    const a = await waiter.order('a');
    await counter.qr.accept(await show(waiter, counter, a));
    const b = await waiter.order('b');
    const preview = await show(waiter, counter, a, b);
    expect(preview.items.map((i) => i.here)).toEqual([true, false]);
    expect(await counter.qr.accept(preview)).toEqual({ added: [b] });
  });

  test('on to a third device, which may be the first with internet', async () => {
    const kitchen = await makePhone(shop, 'kitchen');
    const id = await waiter.order();
    await counter.qr.accept(await show(waiter, counter, id));
    await kitchen.qr.accept(await show(counter, kitchen, id));
    await kitchen.connect();
    expect(await kitchen.outcomes()).toEqual([{ status: 'saved' }]);
    expect(await orders(shop)).toMatchObject([{ id, staff_id: shop.people.waiter.id }]);
  });

  test('a large set takes several codes, and too large a one is refused before anything is shown', async () => {
    const ids: string[] = [];
    for (let n = 0; n < 12; n++) ids.push(await waiter.order(`${n} ${randomUUID().repeat(4)}`));
    const codes = await waiter.qr.send(ids);
    expect(codes.length).toBeGreaterThan(3);
    const preview = await counter.qr.read(await scan([...codes].reverse()));
    expect((await counter.qr.accept(preview)).added).toEqual(ids);

    const noise = () => Array.from({ length: 100 }, () => randomUUID()).join('');
    const large = [await waiter.order(noise()), await waiter.order(noise())];
    for (let n = 0; n < 8; n++) large.push(await waiter.order(noise()));
    expect(await code(waiter.qr.send(large))).toBe('TOO_LARGE');
    expect(await code(waiter.qr.send([]))).toBe('TOO_LARGE');
  });

  test('a record whose order comes later from elsewhere sorts itself out', async () => {
    const orderId = await waiter.order();
    const { id: readyId } = await waiter.client.save('shop.order.ready', { orderId });
    await counter.qr.accept(await show(waiter, counter, readyId));
    await counter.connect();
    expect(await counter.outcomes()).toEqual([{ status: 'held', reason: 'missing_record' }]);
    await waiter.connect();
    expect(await waiter.outcomes()).toEqual([{ status: 'saved' }, { status: 'saved' }]);
    expect((await arrivals(shop)).map((r) => [r['status'], r['body']])).toEqual([
      ['saved', null],
      ['saved', null],
    ]);
  });
});

describe('sealed for one restaurant', () => {
  test("another restaurant's device, and a changed code, open nothing", async () => {
    const other = await makePhone(await makeShop(), 'manager');
    const id = await waiter.order();
    const scanned = await scan(await waiter.qr.send([id]));
    expect(await code(other.qr.read(scanned))).toBe('NOT_THIS_RESTAURANT');
    expect(await other.client.records()).toEqual([]);
    for (const at of [0, 10, 40, scanned.bytes.length - 1]) {
      const bytes = Uint8Array.from(scanned.bytes);
      bytes[at] = (bytes[at] ?? 0) ^ 1;
      expect(await code(counter.qr.read({ ...scanned, bytes })), `byte ${at}`).toBe(
        'NOT_THIS_RESTAURANT',
      );
    }
    expect(await code(counter.qr.read({ content: 'sealed', bytes: Uint8Array.from([1, 2]) }))).toBe(
      'NOT_THIS_RESTAURANT',
    );
    // A diner's code cannot pass as one from staff, nor the other way round.
    expect(await code(counter.qr.read({ ...scanned, content: 'request' }))).toBe('UNREADABLE');
    expect(await code(counter.qr.read(scanned))).toBe('no error');
  });

  test('a preview is worth nothing once the browser belongs to another restaurant', async () => {
    const staff = await show(waiter, counter, await waiter.order());
    const diner = await askFor(counter, randomUUID(), { item: 'dosa' });
    await counter.moveTo(await makeShop(), 'cashier');
    expect(await code(counter.qr.accept(staff))).toBe('NOT_THIS_RESTAURANT');
    expect(await code(counter.qr.accept(diner))).toBe('NOT_THIS_RESTAURANT');
    expect(await counter.client.records()).toEqual([]);
  });

  test('nothing in the codes can be read by a passer-by', async () => {
    const id = await waiter.order('secret dosa');
    const { bytes } = await scan(await waiter.qr.send([id]));
    const text = Buffer.from(bytes).toString('latin1');
    for (const word of ['dosa', 'waiter', shop.tenantId, id]) expect(text).not.toContain(word);
  });

  test("the waiter's pass stays on the waiter's phone", async () => {
    const id = await waiter.order();
    await counter.qr.accept(await show(waiter, counter, id));
    await waiter.connect();
    await counter.connect();
    const passes = (phone: Phone) =>
      phone.net.sent.flatMap((body) =>
        (JSON.parse(body) as { records: { pass: string }[] }).records.map((r) => r.pass),
      );
    const [own = ''] = passes(waiter);
    const [handed = ''] = passes(counter);
    expect(own).toMatch(/^v1\./);
    expect(handed).toMatch(/^r1\./);
    expect(handed).not.toContain(own.split('.')[2]);

    // What came with the record is good for that record only, unchanged.
    const [whole = ''] = counter.net.sent;
    const sent = JSON.parse(whole) as { tenantId: string; records: Record<string, string>[] };
    const [record = {}] = sent.records;
    const send = async (change: Record<string, string>) => {
      counter.net.up = true;
      const { deriveKey: derive } = await import('../devices/credentials');
      const cookie = `${shop.tenantId}.${counter.deviceId}.token`;
      const sign = createHmac('sha256', derive(SECRET, 'device-cookie')).update(cookie);
      const res = await app.request('/api/sync', {
        method: 'POST',
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          'x-record-id': randomUUID(),
          cookie: `__Host-flicker.device=${cookie}.${sign.digest('base64url')}`,
        },
        body: JSON.stringify({ ...sent, records: [{ ...record, ...change }] }),
      });
      return ((await res.json()) as { results: object[] }).results[0];
    };
    expect(await send({})).toMatchObject({ status: 'saved' });
    const unknown = { status: 'held', reason: 'person_unknown' };
    expect(await send({ id: randomUUID() })).toMatchObject(unknown);
    const body = JSON.stringify({ item: 'caviar' });
    expect(await send({ id: randomUUID(), body })).toMatchObject(unknown);
    expect(await orders(shop)).toHaveLength(1);
  });

  test('an old code is refused, also when a clock is wrong, and a new one works', async () => {
    const id = await waiter.order();
    const old = await scan(await waiter.qr.send([id]));
    clock += 11 * HOUR;
    expect(await code(counter.qr.read(old))).toBe('no error');
    clock += 2 * HOUR;
    expect(await code(counter.qr.read(old))).toBe('CODE_TOO_OLD');
    const { id: staffId, pin } = shop.people.waiter;
    await waiter.client.signInOffline({ staffId, pin });
    expect(await code(show(waiter, counter, id))).toBe('no error');
    waiter.net.skew = 13 * HOUR;
    await waiter.client.signInOffline({ staffId, pin });
    expect(await code(show(waiter, counter, id))).toBe('CODE_TOO_OLD');
  });

  test('a device that was removed gets nothing in by way of another', async () => {
    const id = await waiter.order();
    const preview = await show(waiter, counter, id);
    await superuser(`UPDATE devices SET revoked_at = now() WHERE id = $1`, [waiter.deviceId]);
    await counter.qr.accept(preview);
    await counter.connect();
    expect(await counter.outcomes()).toEqual([{ status: 'held', reason: 'device_removed' }]);
    expect(await orders(shop)).toEqual([]);
  });
});

describe('what a manager must approve', () => {
  const manager = () => ({ staffId: shop.people.manager.id, pin: shop.people.manager.pin });
  const accept = async (preview: Preview) =>
    counter.qr.accept(preview, await counter.qr.approve(preview, manager()));

  test('is not accepted without the PIN, and nothing else in the set is either', async () => {
    const ids = [await waiter.order('tea'), await waiter.order('coffee', 4000)];
    const preview = await show(waiter, counter, ...ids);
    expect(preview.needsManager).toBe(true);
    expect(preview.items.map((i) => i.needs)).toEqual([
      undefined,
      { action: 'prices.override', text: 'coffee at 40' },
    ]);
    expect(await code(counter.qr.accept(preview))).toBe('APPROVAL_NEEDED');
    const { waiter: other } = shop.people;
    const wrong = counter.qr.approve(preview, { staffId: other.id, pin: other.pin });
    expect(await code(wrong)).toBe('NOT_KNOWN_HERE');
    const elsewhere = await counter.client.approve({ ...manager(), action: 'prices.override' });
    expect(await code(counter.qr.accept(preview, [elsewhere]))).toBe('APPROVAL_NEEDED');
    expect(await counter.client.records()).toEqual([]);

    expect(await accept(preview)).toEqual({ added: ids });
    await counter.connect();
    expect(await counter.outcomes()).toEqual([{ status: 'saved' }, { status: 'saved' }]);
    expect(await orders(shop)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: ids[1], approved_by: shop.people.manager.id }),
      ]),
    );
  });

  test('also counts hours after the record was made, with and without internet', async () => {
    const a = await waiter.order('a', 1);
    const b = await waiter.order('b', 1);
    clock += 5 * HOUR;
    // The manager uses this phone for the first time only now.
    const late = await makePhone(shop, 'manager', 'cashier');
    for (const [id, up] of [
      [a, false],
      [b, true],
    ] as const) {
      const { id: staffId, pin } = shop.people.waiter;
      await waiter.client.signInOffline({ staffId, pin });
      const preview = await show(waiter, late, id);
      late.net.up = up;
      await late.qr.accept(preview, await late.qr.approve(preview, manager()));
    }
    await late.connect();
    expect(await late.outcomes()).toEqual([{ status: 'saved' }, { status: 'saved' }]);
  });

  test('is settled by the copy with the PIN when the other copy came first', async () => {
    const id = await waiter.order('coffee', 4000);
    await accept(await show(waiter, counter, id));
    await waiter.connect();
    expect(await waiter.outcomes()).toEqual([{ status: 'held', reason: 'approval_missing' }]);
    expect(await orders(shop)).toEqual([]);
    await counter.connect();
    expect(await counter.outcomes()).toEqual([{ status: 'saved' }]);
    expect(await orders(shop)).toMatchObject([
      { id, staff_id: shop.people.waiter.id, approved_by: shop.people.manager.id },
    ]);
  });

  test('but not when a manager decided against it in the meantime', async () => {
    const id = await waiter.order('coffee', 4000);
    await accept(await show(waiter, counter, id));
    await waiter.connect();
    await superuser(
      `UPDATE sync_records SET status = 'dismissed', decided_by = $2, decided_at = now() WHERE id = $1`,
      [id, shop.people.manager.id],
    );
    await counter.connect();
    expect(await counter.outcomes()).toMatchObject([{ status: 'dismissed' }]);
    expect(await orders(shop)).toEqual([]);
  });

  test('needs no PIN when a manager is the one who accepts', async () => {
    const boss = await makePhone(shop, 'manager');
    const id = await waiter.order('coffee', 4000);
    const preview = await show(waiter, boss, id);
    expect(preview.needsManager).toBe(false);
    await boss.qr.accept(preview);
    await boss.connect();
    expect(await orders(shop)).toMatchObject([{ id, approved_by: shop.people.manager.id }]);
  });

  test('an approval from a third device is not enough, though its record still arrives', async () => {
    const kitchen = await makePhone(shop, 'kitchen');
    const id = await waiter.order('coffee', 4000);
    await accept(await show(waiter, counter, id));
    // The approval is not passed on, so the kitchen needs its own.
    const preview = await show(counter, kitchen, id);
    expect(preview.needsManager).toBe(true);
    expect(await code(kitchen.qr.accept(preview))).toBe('APPROVAL_NEEDED');
  });
});

describe("a diner's code", () => {
  test('is unchecked, and accepted in the name of the person who accepts', async () => {
    const id = randomUUID();
    const preview = await askFor(waiter, id, { item: 'dosa' });
    expect(preview).toMatchObject({ source: 'diner', needsManager: false, items: [{ id }] });
    expect(preview.from).toBeUndefined();
    expect(await waiter.client.records()).toEqual([]);
    expect(await waiter.qr.accept(preview)).toEqual({ added: [id] });
    expect(await waiter.qr.accept(preview)).toEqual({ added: [] });
    // Also when the diner changed it, or the menu did.
    const again = await askFor(waiter, id, { item: 'dosa, larger' });
    expect(again.items[0]).toMatchObject({ here: false, clash: true });
    expect(await waiter.qr.accept(again)).toEqual({ added: [] });
    expect((await askFor(waiter, id, { item: 'dosa' })).items[0]).toMatchObject({
      here: true,
      clash: false,
    });
    await waiter.connect();
    expect(await orders(shop)).toMatchObject([
      { id, item: 'dosa', staff_id: shop.people.waiter.id },
    ]);
  });

  test('accepted by two people on two devices is one order', async () => {
    const id = randomUUID();
    await waiter.qr.accept(await askFor(waiter, id, { item: 'dosa' }));
    clock += MINUTE;
    await counter.qr.accept(await askFor(counter, id, { item: 'dosa' }));
    await waiter.connect();
    await counter.connect();
    expect(await waiter.outcomes()).toEqual([{ status: 'saved' }]);
    expect(await counter.outcomes()).toEqual([{ status: 'saved' }]);
    expect(counter.client.status()).toMatchObject({ waiting: 0, stuck: 0 });
    expect(await orders(shop)).toMatchObject([{ id, staff_id: shop.people.waiter.id }]);
  });

  test('accepted differently on two devices: the first counts, the other stays in sight', async () => {
    const id = randomUUID();
    await waiter.qr.accept(await askFor(waiter, id, { item: 'dosa' }));
    await counter.qr.accept(await askFor(counter, id, { item: 'dosa and vada' }));
    await waiter.connect();
    await counter.connect();
    expect(await counter.outcomes()).toEqual([
      { status: 'refused', reason: 'accepted_differently' },
    ]);
    expect(counter.client.status()).toMatchObject({ waiting: 0, stuck: 1 });
    clock += 4 * 24 * HOUR;
    counter.net.up = true;
    await counter.client.refresh();
    expect(await counter.client.records()).toMatchObject([{ id, body: { item: 'dosa and vada' } }]);
    expect(await orders(shop)).toMatchObject([{ id, item: 'dosa' }]);
  });

  test('that both accepted does not stop the rest of a set', async () => {
    const [same, other] = [randomUUID(), randomUUID()];
    for (const [phone, item] of [
      [waiter, 'vada'],
      [counter, 'vada, no onion'],
    ] as const) {
      await phone.qr.accept(await askFor(phone, same, { item: 'dosa' }));
      await phone.qr.accept(await askFor(phone, other, { item }));
      clock += MINUTE;
    }
    const mine = await waiter.order('coffee');
    const preview = await show(waiter, counter, same, other, mine);
    expect(preview.items.map((i) => [i.id, i.here, i.clash])).toEqual([
      [same, true, false],
      [other, false, true],
      [mine, false, false],
    ]);
    expect(await counter.qr.accept(preview)).toEqual({ added: [mine] });
    expect((await counter.client.records()).map((r) => r.body)).toEqual([
      { item: 'dosa' },
      { item: 'vada, no onion' },
      { item: 'coffee' },
    ]);
  });

  test('shows the prices of this device, which the record does not hold', async () => {
    const body = { item: 'Priced tea' };
    const id = randomUUID();
    const codes = await requestCodes({ id, kind: 'shop.order.request', body });
    const preview = await waiter.qr.read(await scan(codes));
    expect(preview.items[0]?.view.totalPaise).toBe(4_000);
    await waiter.qr.accept(preview);
    const saved = (await waiter.client.records()).find((r) => r.id === id);
    expect(saved?.body).toEqual(body);
  });

  test('says in words why an order cannot be taken', async () => {
    const body = { item: 'Sold out tea' };
    const codes = await requestCodes({ id: randomUUID(), kind: 'shop.order.request', body });
    await expect(waiter.qr.read(await scan(codes))).rejects.toMatchObject({
      code: 'NOT_POSSIBLE',
      text: 'Tea is sold out.',
    });
  });

  test('cannot ask for what a manager decides, or for something unknown', async () => {
    const ask = async (kind: string, body: unknown) =>
      code(waiter.qr.read(await scan(await requestCodes({ id: randomUUID(), kind, body }))));
    expect(await ask('shop.order.request', { item: 'dosa', discount: true })).toBe('UNREADABLE');
    expect(await ask('shop.order.request', { item: 'dosa', pricePaise: 1 })).toBe('UNREADABLE');
    // Not even with the name of a record that staff make.
    expect(await ask('shop.order.add', { item: 'dosa' })).toBe('UNKNOWN_KIND');
  });

  test('can be passed on by staff like any other record', async () => {
    const id = randomUUID();
    await waiter.qr.accept(await askFor(waiter, id, { item: 'dosa' }));
    const preview = await show(waiter, counter, id);
    expect(preview.source).toBe('staff');
    await counter.qr.accept(preview);
    await counter.connect();
    await waiter.connect();
    expect(await waiter.outcomes()).toEqual([{ status: 'saved' }]);
    expect(await orders(shop)).toHaveLength(1);
  });
});

test('needs a signed-in person, a working feature list and the feature itself', async () => {
  const id = await waiter.order();
  const preview = await show(waiter, counter, id);
  counter.client.lock();
  expect(await code(counter.qr.accept(preview))).toBe('PIN_REQUIRED');
  waiter.client.lock();
  expect(await code(waiter.qr.send([id]))).toBe('PIN_REQUIRED');
  docks = { shop: false };
  const off = await makePhone(shop, 'cashier');
  expect(await code(off.qr.accept(preview))).toContain('Not a preview');
  const { id: staffId, pin } = shop.people.waiter;
  await waiter.client.signInOffline({ staffId, pin });
  expect(await code(off.qr.accept(await show(waiter, off, id)))).toBe('DOCK_OFF');
  expect(await off.client.records()).toEqual([]);
});

test('a kind that this app does not know yet is named as such, and nothing is saved', async () => {
  const id = await waiter.order();
  const old = createQr({ offline: counter.client, kinds: [readyKind] });
  expect(await code(old.read(await scan(await waiter.qr.send([id]))))).toBe('UNKNOWN_KIND');
});

test('logs hold no names, items, PINs or passes', async () => {
  const id = await waiter.order('marker-item');
  await counter.qr.accept(await show(waiter, counter, id));
  await counter.connect();
  expect(logs.length).toBeGreaterThan(0);
  expect(logs.join('\n')).not.toMatch(/marker-item|The waiter|6174|r1\.|v1\./);
});
