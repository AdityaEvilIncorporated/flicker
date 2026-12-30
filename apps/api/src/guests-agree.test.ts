import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { ordersDock } from '@flicker/dock-orders';
import { qrDock } from '@flicker/dock-qr';
import { mountDocks } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { menuCalls } from '@flicker/schemas';
import { fakeMenu, sample } from '@flicker/schemas/testing';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

/**
 * The real Orders and QR ordering together (T-086): a waiter adds a dish in Orders to an order that
 * came by QR, and the guests and the staff answer at the same moment.
 */
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const DOCKS = ['menu', 'orders', 'qr'];
let world: ReturnType<typeof createTestRestaurants>;

beforeAll(() => {
  world = createTestRestaurants(cluster);
  const diners = createDinerService({
    databases: world.databases,
    secret: 'unit-test-placeholder-only-value-not-real',
  });
  diners.mount(world.app, { openDocks: () => Promise.resolve(DOCKS) });
  const menu = standInDock({
    id: 'menu',
    number: 1,
    contract: menuCalls,
    calls: fakeMenu().calls,
  });
  mountDocks(world.app, [menu, ordersDock, qrDock], {
    controlDb: world.databases.control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
    diners,
  });
});
afterAll(() => world.close());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = { status: number; body: any };

async function openTable() {
  const place = await world.restaurant();
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    for (const dock of DOCKS) {
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, true, true)`,
        [place.tenantId, dock],
      );
    }
  });
  const till = await place.till('waiter');
  const staff = async (method: string, path: string, body?: object, id?: string) => {
    const res = await till.send(method, `/api/docks${path}`, body, id);
    return { status: res.status, body: await res.json() } as Answer;
  };
  const made = await place.owner.send('POST', '/api/docks/qr/places', {
    id: randomUUID(),
    kind: 'table',
    name: 'T1',
    section: null,
  });
  const { code } = ((await made.json()) as { code: { code: string } }).code;

  let cookie = '';
  const request = async (path: string, body: object): Promise<Answer> => {
    const res = await world.app.request(path, {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        cookie,
        'content-type': 'application/json',
        'x-record-id': randomUUID(),
      },
      body: JSON.stringify(body),
    });
    const set = res.headers.getSetCookie().map((h) => h.split(';')[0] ?? '');
    if (set.length > 0) cookie = set.join('; ');
    return { status: res.status, body: await res.json() };
  };
  const { visitId } = (await request('/api/visits', { code })).body;
  const phone = (path: string, body: object = {}) =>
    request(`/api/visits/${visitId}/docks/qr${path}`, body);
  return { staff, phone };
}

const dosa = (count = 1) => ({
  lineId: randomUUID(),
  itemId: sample.dosa,
  variantId: null,
  choices: [],
  amount: { unit: 'piece', count },
  note: null,
});

async function orderByQr({ staff, phone }: Awaited<ReturnType<typeof openTable>>) {
  const orderId = randomUUID();
  expect((await phone('/cart/items', { item: dosa() })).status).toBeLessThan(300);
  expect((await phone('/cart/send', { orderId })).status).toBeLessThan(300);
  const accepted = await staff('POST', `/qr/orders/${orderId}/accept`, {});
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  const read = async () => (await staff('GET', `/orders/orders/${orderId}`)).body.order;
  const add = async (id: string = randomUUID()) => {
    const body = { lines: [dosa(2)], totalPaise: 24_000 };
    const res = await staff('POST', `/orders/orders/${orderId}/lines`, body, id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return { id, order: res.body.order };
  };
  return { orderId, read, add, path: `/orders/${orderId}/changes` };
}

test('a dish added in Orders goes on only with the guests’ yes', async () => {
  const table = await openTable();
  const { read, add, path } = await orderByQr(table);
  const { id, order } = await add();
  expect(order).toMatchObject({ totalPaise: 12_000, guests: { waiting: [{ changeId: id }] } });
  expect(order.lines).toHaveLength(1);
  expect((await table.phone(`${path}/${id}/agree`)).status).toBe(200);
  expect(await read()).toMatchObject({ totalPaise: 36_000, guests: { waiting: [] } });
});

test('guests answer while staff confirm or take back: one clear result', async () => {
  const table = await openTable();
  const { staff, phone } = table;
  const seen = new Set<string>();
  let expected = 12_000;
  const { read, add, path } = await orderByQr(table);
  for (let round = 0; round < 24; round++) {
    const { id } = await add();
    const guest = round % 2 === 0 ? 'decline' : 'agree';
    const waiter = round % 4 < 2 ? 'confirm' : 'withdraw';
    const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const [mine, theirs] = await Promise.all([
      later(round % 3 === 0 ? 4 : 0).then(() => phone(`${path}/${id}/${guest}`)),
      later(round % 3 === 1 ? 4 : 0).then(() => staff('POST', `/qr${path}/${id}/${waiter}`, {})),
    ]);
    // Exactly one was first. The other is told what was decided.
    expect([mine.status, theirs.status].sort(), `round ${round}`).toEqual([200, 409]);
    const [won, late] = mine.status === 200 ? [guest, theirs] : [waiter, mine];
    const word = {
      agree: 'agreed',
      decline: 'declined',
      confirm: 'confirmed_at_table',
      withdraw: 'withdrawn',
    }[won];
    expect(late.body).toMatchObject({ reason: 'already_decided', decision: word });
    if (won === 'agree' || won === 'confirm') expected += 24_000;
    expect(await read()).toMatchObject({ totalPaise: expected, guests: { waiting: [] } });
    seen.add(mine.status === 200 ? 'guests' : 'staff');
  }
  // Both sides won at times, or this tried nothing.
  expect(seen).toEqual(new Set(['guests', 'staff']));
});

test('the same dish sent twice at once is asked once', async () => {
  const table = await openTable();
  const { orderId, read } = await orderByQr(table);
  const id = randomUUID();
  const body = { lines: [dosa()], totalPaise: 12_000 };
  const send = () => table.staff('POST', `/orders/orders/${orderId}/lines`, body, id);
  const all = await Promise.all([send(), send(), send()]);
  expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
  const { guests, totalPaise } = await read();
  expect(guests.waiting).toHaveLength(1);
  expect(totalPaise).toBe(12_000);
});
