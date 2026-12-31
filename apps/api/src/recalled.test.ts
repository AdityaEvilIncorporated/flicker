import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { startDockWorld, type DockWorld } from '../e2e/dock-world';
import { dish, openRestaurant, scan, type Browser } from '../e2e/qr-client';

/** A wrong "Served" that a cook takes back (T-118), with the real server passing on the messages. */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let world: DockWorld;
let base: string;
beforeAll(async () => {
  world = await startDockWorld(0);
  base = `http://127.0.0.1:${world.api.port}`;
});
afterAll(() => world.stop());

const [QR, ORDERS, KITCHEN] = ['/api/docks/qr', '/api/docks/orders', '/api/docks/kitchen'];
// Not too often: a person may ask the server only so many times a minute.
const SOON = { timeout: 15_000, interval: 250 };

async function open(docks: string[]) {
  const shop = await openRestaurant(world, base, docks, { tables: 2, dishes: 2 });
  const [table, item] = [shop.tables[0], shop.items[0]];
  if (table === undefined || item === undefined) throw new Error('Nothing to order');
  return { ...shop, waiter: await shop.waiter(), table, item };
}

const itemOf = async (who: Browser, orderId: string) => {
  const { tickets } = await who.ok('GET', `${KITCHEN}/orders/${orderId}`);
  return tickets[0]?.items[0] as { itemId: string; state: string } | undefined;
};
async function move(cook: Browser, orderId: string, to: string) {
  const item = await itemOf(cook, orderId);
  if (item === undefined) throw new Error('The kitchen does not have it');
  const items = [{ itemId: item.itemId, from: item.state }];
  return cook.ok('POST', `${KITCHEN}/items/move`, { to, items });
}

test('the order opens again, also when taken back at once, and stays closed once it is paid', async () => {
  const { owner: cook, waiter, table, item } = await open(['orders', 'tables', 'kitchen']);
  const stageOf = async (id: string) =>
    (await waiter.ok('GET', `${ORDERS}/orders/${id}`)).order.stage;
  const take = async (sittingId: string) => {
    const id = randomUUID();
    await waiter.ok('POST', `${ORDERS}/orders`, {
      ...{ id, channel: 'dine_in', note: null, lines: [dish(item.id)], totalPaise: item.paise },
      table: { tableId: table.id, sittingId },
    });
    await expect.poll(async () => (await itemOf(cook, id))?.state, SOON).toBe('new');
    return id;
  };
  const sittingId = randomUUID();
  const id = await take(sittingId);
  await move(cook, id, 'served');
  await expect.poll(() => stageOf(id), SOON).toBe('served');
  expect(await move(cook, id, 'ready')).toEqual({ state: 'ready' });
  await expect.poll(() => stageOf(id), SOON).toBe('ready');
  await waiter.ok('POST', `${ORDERS}/orders/${id}/lines`, {
    ...{ lines: [dish(item.id)], totalPaise: item.paise },
  });

  // Twice in a row, before anybody has heard of the first.
  const quick = await take(sittingId);
  await move(cook, quick, 'served');
  await move(cook, quick, 'preparing');
  await expect.poll(() => stageOf(quick), SOON).toBe('preparing');
  // Time for a message that would clear it from the board.
  await new Promise((done) => setTimeout(done, 1_500));
  expect(await itemOf(cook, quick)).toMatchObject({ state: 'preparing' });
  expect(await stageOf(quick)).toBe('preparing');

  // A waiter's own tap counts again after that.
  await waiter.ok('POST', `${ORDERS}/orders/${quick}/stage`, { stage: 'served' });
  await expect.poll(async () => (await itemOf(cook, quick))?.state, SOON).toBe('served');

  await waiter.ok('POST', `${ORDERS}/orders/${quick}/paid`, { totalPaise: item.paise });
  expect(await move(cook, quick, 'ready')).toEqual({ state: 'ready', orderClosed: true });
  await new Promise((done) => setTimeout(done, 1_500));
  expect(await stageOf(quick)).toBe('served');
  expect(await itemOf(cook, quick)).toMatchObject({ state: 'ready' });
});

test('an order that QR ordering keeps opens again as well', async () => {
  const { owner: cook, waiter, table, item } = await open(['tables', 'kitchen']);
  const phone = await scan(base, table.code, '203.0.113.7');
  await phone.post('/cart/items', { item: dish(item.id) });
  const orderId = randomUUID();
  await phone.post('/cart/send', { orderId });
  await waiter.ok('POST', `${QR}/orders/${orderId}/accept`, {});
  const stage = async () => (await waiter.ok('GET', `${QR}/orders/${orderId}`)).order.stage;
  await expect.poll(async () => (await itemOf(cook, orderId))?.state, SOON).toBe('new');
  await move(cook, orderId, 'served');
  await waiter.ok('PATCH', `${QR}/orders/${orderId}/stage`, { stage: 'served' });
  await move(cook, orderId, 'ready');
  await expect.poll(stage, SOON).toBe('ready');
});
