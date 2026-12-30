import { randomUUID } from 'node:crypto';
import { withClient } from '@flicker/db/testing';
import { sample, sampleTables } from '@flicker/schemas/testing';
import { expect, test, vi } from 'vitest';
import { qrWorld } from './world';

/**
 * The old app's acceptance tests for QR ordering, on these routes, with the same results (D-018). The
 * one on the size of the menu needs the real Menu and is in `apps/api/src/qr-release.test.ts`. What
 * changed or was dropped, and why, is in the pull request of T-047.
 */
vi.setConfig({ testTimeout: 30_000 });
const world = qrWorld();

const dish = (itemId: string, count = 1) => ({
  lineId: randomUUID(),
  itemId,
  variantId: null,
  choices: [],
  amount: { unit: 'piece' as const, count },
  note: 'no onion',
});

/** A restaurant with Tables, and the printed code of its first table. */
async function restaurant() {
  const shop = await world.restaurant(['menu', 'tables']);
  const { codes } = await shop.owner.ok('POST', '/places/codes', { placeIds: [sampleTables.t1] });
  const code = codes[0].code as string;
  return {
    shop,
    waiter: await shop.till('waiter'),
    code,
    scan: () => shop.phone().openVisit(code),
  };
}
type Phone = Awaited<ReturnType<Awaited<ReturnType<typeof restaurant>>['scan']>>;

async function place(phone: Phone, itemId: string = sample.dosa) {
  await phone.ok('POST', '/cart/items', { item: dish(itemId) });
  const orderId = randomUUID();
  return { orderId, sent: await phone.call('POST', '/cart/send', { orderId }) };
}
const seenBy = async (phone: Phone, orderId: string) =>
  (await phone.ok('GET', '/orders')).orders.find((o: { orderId: string }) => o.orderId === orderId);

test('the menu behind a code shows restaurant, table and stock; an unknown code is 404', async () => {
  const shop = await world.restaurant(['menu']);
  const { code } = await shop.createPlace('table', 'T1');
  world.menu.edit(sample.coffee, { soldOut: true });
  const { status, body } = await shop.phone().request('GET', `/api/public/${code}`);
  expect(status).toBe(200);
  expect(body.restaurant.name).toBeTruthy();
  const phone = await shop.phone().openVisit(code);
  const { cart } = await phone.ok('GET', '/cart');
  expect(cart.placeName).toBe('T1');
  const { categories } = await phone.ok('GET', '/menu');
  const items = categories.flatMap((c: { items: object[] }) => c.items) as {
    itemId: string;
    soldOut: boolean;
  }[];
  expect(items.find((i) => i.itemId === sample.coffee)?.soldOut).toBe(true);
  expect(items.find((i) => i.itemId === sample.dosa)?.soldOut).toBe(false);

  const bad = await shop.phone().request('GET', '/api/public/NOPE1');
  expect(bad.status).toBe(404);
  expect((await shop.phone().request('POST', '/api/visits', { code: 'NOPE1' })).status).toBe(404);
});

test('orders are placed, accepted and rejected; a sixth waiting order is refused', async () => {
  const { waiter, scan } = await restaurant();
  const phone = await scan();
  const party = async () => {
    const floor = await world.tables.calls.listTables({});
    return floor.ok ? floor.value.tables[0]?.sittingId : undefined;
  };
  const first = await place(phone);
  expect(first.sent.status).toBe(201);
  expect(first.sent.body.order.status).toBe('waiting');
  const waiting = await waiter.ok('GET', '/orders?status=waiting');
  expect(waiting.orders.map((o: { orderId: string }) => o.orderId)).toEqual([first.orderId]);
  // Nothing has reached the kitchen yet, and the table is free.
  expect(await party()).toBeNull();

  const second = await place(phone);
  for (let i = 0; i < 3; i++) expect((await place(phone)).sent.status).toBe(201);
  const { sent: sixth } = await place(phone);
  expect(sixth.status).toBe(409);
  expect(sixth.body).toMatchObject({ reason: 'waiting_limit_reached', limit: 5 });

  await waiter.ok('POST', `/orders/${first.orderId}/accept`, {});
  expect(await party()).toEqual(expect.any(String));
  expect(await seenBy(phone, first.orderId)).toMatchObject({ status: 'accepted' });
  await waiter.ok('POST', `/orders/${second.orderId}/reject`, { reason: 'Kitchen closed' });
  expect(await seenBy(phone, second.orderId)).toMatchObject({ status: 'rejected' });
});

test('while staff take no orders, the menu says so and an order is refused', async () => {
  // Changed: staff pause ordering. The old app also stopped when no till had been heard for 120 s.
  const { shop, scan } = await restaurant();
  const phone = await scan();
  await shop.owner.ok('PUT', '/service', { paused: true });
  expect((await phone.ok('GET', '/state')).service.paused).toBe(true);
  const { sent } = await place(phone);
  expect(sent.status).toBe(409);
  expect(sent.body.reason).toBe('orders_paused');
  await shop.owner.ok('PUT', '/service', { paused: false });
  await phone.ok('POST', '/cart/send', { orderId: randomUUID() });
});

test('a suspended restaurant takes no orders by QR, until it is active again', async () => {
  const { shop, code, scan } = await restaurant();
  const phone = await scan();
  const before = await place(phone);
  const become = (status: string) =>
    withClient(world.cluster.url('postgres', 'control'), (c) =>
      c.query('UPDATE tenants SET status = $2 WHERE id = $1', [shop.tenantId, status]),
    );
  await become('suspended');
  expect((await shop.phone().request('GET', `/api/public/${code}`)).status).toBe(404);
  expect((await shop.phone().request('POST', '/api/visits', { code })).status).toBe(404);
  expect((await phone.call('GET', '/menu')).status).toBe(401);
  expect((await phone.call('POST', '/cart/send', { orderId: randomUUID() })).status).toBe(401);

  await become('active');
  const again = await scan();
  expect((await again.ok('GET', '/orders')).orders).toMatchObject([
    { orderId: before.orderId, status: 'waiting' },
  ]);
});

test('the owner gets the code of a table to print, and a waiter cannot make one', async () => {
  // Changed: the server gives the code, and the owner's screen draws and prints it (`qr-staff.spec.ts`).
  const { shop, waiter, code } = await restaurant();
  const placeIds = [sampleTables.t1];
  const { codes } = await shop.owner.ok('POST', '/places/codes', { placeIds });
  expect(codes[0].code).toBe(code);
  expect((await waiter.call('POST', '/places/codes', { placeIds })).status).toBe(403);
});
