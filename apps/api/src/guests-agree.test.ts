import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { ordersDock } from '@flicker/dock-orders';
import { qrDock } from '@flicker/dock-qr';
import { tablesDock } from '@flicker/dock-tables';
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
/** Holds Menu's next price: `asked` is called when it is wanted, and it is given after `go`. */
let holdPrice: { readonly asked: () => void; readonly go: Promise<undefined> } | undefined;

beforeAll(() => {
  world = createTestRestaurants(cluster);
  const diners = createDinerService({
    databases: world.databases,
    secret: 'unit-test-placeholder-only-value-not-real',
  });
  diners.mount(world.app, { openDocks: () => Promise.resolve([...DOCKS, 'tables']) });
  const { calls } = fakeMenu();
  const menu = standInDock({
    id: 'menu',
    number: 1,
    contract: menuCalls,
    calls: {
      ...calls,
      async priceItems(input) {
        const held = holdPrice;
        holdPrice = undefined;
        held?.asked();
        await held?.go;
        return calls.priceItems(input);
      },
    },
  });
  mountDocks(world.app, [menu, ordersDock, qrDock, tablesDock], {
    controlDb: world.databases.control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
    diners,
  });
});
afterAll(() => world.close());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = { status: number; body: any };

async function openTable({ tablesOn = false } = {}) {
  const place = await world.restaurant();
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    for (const dock of tablesOn ? [...DOCKS, 'tables'] : DOCKS) {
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
  const owner = async (path: string, body: object) => {
    const res = await place.owner.send('POST', `/api/docks${path}`, body);
    const answer = (await res.json()) as Answer['body'];
    expect(res.status, JSON.stringify(answer)).toBeLessThan(300);
    return answer;
  };
  const tableIds = [randomUUID(), randomUUID()] as const;
  let code: string;
  if (tablesOn) {
    const tables = tableIds.map((id, i) => ({ id, name: `T${i + 1}`, sectionId: null, seats: 4 }));
    await owner('/tables/tables', { id: randomUUID(), tables });
    ({ code } = (await owner('/qr/places/codes', { placeIds: [tableIds[0]] })).codes[0]);
  } else {
    const spot = { id: tableIds[0], kind: 'table', name: 'T1', section: null };
    ({ code } = (await owner('/qr/places', spot)).code);
  }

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
  return { tenantId: place.tenantId, tableIds, owner, staff, phone };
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

test.each(['paid', 'cancelled'])(
  '%s while a dish is added: nothing is left to answer',
  async (how) => {
    const table = await openTable();
    const { orderId, read } = await orderByQr(table);
    const asked = Promise.withResolvers<undefined>();
    const go = Promise.withResolvers<undefined>();
    holdPrice = { asked: () => asked.resolve(undefined), go: go.promise };
    const body = { lines: [dosa(2)], totalPaise: 24_000 };
    const adding = table.staff('POST', `/orders/orders/${orderId}/lines`, body);
    await asked.promise;
    const path = `/orders/orders/${orderId}`;
    if (how === 'paid') await table.owner(`${path}/paid`, { totalPaise: 12_000 });
    else await table.owner(`${path}/cancel`, { reason: 'They left' });
    go.resolve(undefined);
    const res = await adding;
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.refusal.reason).toBe(how === 'paid' ? 'order_paid' : 'order_closed');
    const { body: seen } = await table.staff('GET', `/qr/orders/${orderId}`);
    expect(seen.order.changes).toEqual([]);
    expect((await read()).lines).toHaveLength(1);
  },
);

/** Two parties made one. The one that joined has the lower id, so it is locked first. */
async function joinedParty() {
  const table = await openTable({ tablesOn: true });
  const { staff, tableIds } = table;
  const [joined = '', main = ''] = [randomUUID(), randomUUID()].sort();
  for (const [id, tableId] of [
    [main, tableIds[0]],
    [joined, tableIds[1]],
  ]) {
    const seated = await staff('POST', '/tables/sittings', { id, tableIds: [tableId], guests: 2 });
    expect(seated.status, JSON.stringify(seated.body)).toBeLessThan(300);
  }
  const order = await orderByQr(table);
  const merged = await staff('POST', `/tables/sittings/${joined}/merge`, { into: main });
  expect(merged.status, JSON.stringify(merged.body)).toBeLessThan(300);
  return { ...table, ...order, main, joined };
}

test('a joined party is locked in the same order as by the guests’ phones', async () => {
  const { tenantId, add, read, main, joined } = await joinedParty();
  const lock = (sittingId: string) => `hashtextextended('sitting:${tenantId}:${sittingId}', 0)`;
  await withClient(cluster.url('postgres', 'data'), async (c) => {
    // Someone else has the first of the two, so the waiter waits for it.
    await c.query(`BEGIN; SELECT pg_advisory_xact_lock(${lock(joined)})`);
    const adding = add();
    await expect
      .poll(async () => {
        const { rows } = await c.query(
          `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
        );
        return rows.length;
      })
      .toBe(1);
    // Holding the second meanwhile would make a ring with a phone, which takes them in this order.
    const { rows } = await c.query<{ free: boolean }>(
      `SELECT pg_try_advisory_xact_lock(${lock(main)}) AS free`,
    );
    await c.query('COMMIT');
    await adding;
    expect(rows).toEqual([{ free: true }]);
  });
  expect((await read()).guests.waiting).toHaveLength(1);
});

test('a waiter adds to a joined party while its phone answers: both go through', async () => {
  const { phone, add, read, path } = await joinedParty();
  let { id } = await add();
  for (let round = 0; round < 12; round++) {
    const [next, agreed] = await Promise.all([add(), phone(`${path}/${id}/agree`)]);
    expect(agreed.status, JSON.stringify(agreed.body)).toBe(200);
    ({ id } = next);
  }
  const now = await read();
  expect(now).toMatchObject({ totalPaise: 12_000 + 12 * 24_000 });
  expect(now.lines).toHaveLength(13);
  expect(now.guests.waiting).toMatchObject([{ changeId: id }]);
});
