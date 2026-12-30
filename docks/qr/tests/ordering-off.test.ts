import { randomUUID } from 'node:crypto';
import { sample } from '@flicker/schemas/testing';
import { afterEach, expect, test, vi } from 'vitest';
import { qrWorld } from './world';

/** Ordering in the app turned off by our team (T-083): only what a diner would send stops. */
vi.setConfig({ testTimeout: 60_000 });
const world = qrWorld();
afterEach(() => world.orderingEverywhere(null));

const dosa = () => ({
  lineId: randomUUID(),
  itemId: sample.dosa,
  variantId: null,
  choices: [],
  amount: { unit: 'piece' as const, count: 1 },
  note: null,
});

async function table() {
  const shop = await world.restaurant(['menu']);
  const place = await shop.createPlace('table', 'T4');
  const phone = await shop.phone().openVisit(place.code);
  const waiter = await shop.till('waiter');
  const scan = (staffId: string, items: ReturnType<typeof dosa>[], stopped: Date | null) =>
    shop.scan(
      staffId,
      {
        code: place.code,
        visitId: phone.visitId,
        note: null,
        placeName: 'T4',
        items: items.map((i) => ({ ...i, name: 'Dosa' })),
      },
      { orderingStoppedAt: stopped },
    );
  const send = (orderId = randomUUID(), requestId = randomUUID()) =>
    phone.call('POST', '/cart/send', { orderId }, requestId);
  const add = () => phone.ok('POST', '/cart/items', { item: dosa() });
  const readPlace = async () => (await shop.phone().readPublic(place.code)).body;
  return { shop, phone, waiter, scan, send, add, place: readPlace };
}
const refused = { status: 409, body: { reason: 'ordering_off' } };

test('no new order, and everything else goes on until it is turned on again', async () => {
  const { shop, phone, waiter, send, add, place } = await table();
  const [first, second, request] = [randomUUID(), randomUUID(), randomUUID()];
  await add();
  expect((await send(first, request)).status).toBe(201);
  await add();
  expect((await send(second)).status).toBe(201);
  await add();
  expect((await phone.ok('GET', '/state')).service.off).toBe(false);
  expect(await place()).toMatchObject({ off: false });

  await shop.ordering(new Date());
  expect(await send()).toMatchObject(refused);
  const state = await phone.ok('GET', '/state');
  expect(state.service).toMatchObject({ off: true, paused: false });
  expect(state.cart.items).toHaveLength(1);
  expect(await place()).toMatchObject({ off: true });
  // The answer to an order that did arrive may have been lost: the phone hears that it has it.
  expect((await send(first, request)).status).toBe(200);

  // The menu, a call, taking a dish out of the cart, and staff with the orders sent before.
  await phone.ok('GET', '/menu');
  await phone.ok('POST', '/calls', { id: randomUUID(), reason: 'water', note: null });
  await phone.ok('DELETE', `/cart/items/${state.cart.items[0].lineId}`);
  await waiter.ok('POST', `/orders/${first}/accept`, {});
  await waiter.ok('PATCH', `/orders/${first}/stage`, { stage: 'preparing' });
  await phone.ok('POST', `/orders/${second}/withdraw`, {});

  await shop.ordering(null);
  await add();
  expect((await send()).status).toBe(201);
});

test('a later order that needs no yes from staff is refused too', async () => {
  const { shop, waiter, send, add } = await table();
  await shop.setting('acceptMode', 'first_order');
  await add();
  const first = randomUUID();
  await send(first);
  await waiter.ok('POST', `/orders/${first}/accept`, {});
  await shop.ordering(new Date());
  await add();
  expect(await send()).toMatchObject(refused);
});

test('one restaurant leaves the others alone; the switch for all stops both', async () => {
  const [a, b] = [await table(), await table()];
  for (const { add } of [a, b]) await add();
  await a.shop.ordering(new Date());
  expect(await a.send()).toMatchObject(refused);
  expect((await b.send()).status).toBe(201);

  await b.add();
  await world.orderingEverywhere(new Date());
  expect(await b.send()).toMatchObject(refused);
  await a.shop.ordering(null);
  expect(await a.send()).toMatchObject(refused);
  await world.orderingEverywhere(null);
  for (const { send } of [a, b]) expect((await send()).status).toBe(201);
});

const before = () => new Date(Date.now() - 60_000);

test('a code scanned again after the stop is the order that exists, not one to take by hand', async () => {
  const { shop, phone, waiter, scan } = await table();
  const dish = dosa();
  expect(await scan(waiter.staffId, [dish], null)).toBe('saved');
  expect(await scan(shop.extraPeople.waiter2, [dish], before())).toBe('saved');
  expect((await phone.ok('GET', '/orders')).orders).toHaveLength(1);
  // A dish that no order has yet is a new order.
  await expect(scan(waiter.staffId, [dish, dosa()], before())).rejects.toMatchObject({
    reason: 'qr_ordering_off',
  });
  expect((await phone.ok('GET', '/orders')).orders).toHaveLength(1);
});

test('a scan after the stop, of dishes the diner had sent before it, adds nothing', async () => {
  const { phone, waiter, scan, send } = await table();
  const dish = dosa();
  await phone.ok('POST', '/cart/items', { item: dish });
  expect((await send()).status).toBe(201);
  expect(await scan(waiter.staffId, [dish], before())).toBe('saved');
  expect((await phone.ok('GET', '/orders')).orders).toHaveLength(1);
});

test('the second of two phones that send one cart hears of the order, also after the stop', async () => {
  const { shop, phone, add } = await table();
  await add();
  const { cart } = await phone.ok('GET', '/cart');
  const send = () =>
    phone.call('POST', '/cart/send', { orderId: randomUUID(), cartVersion: cart.version });
  const first = await send();
  expect(first.status).toBe(201);
  await shop.ordering(new Date());
  const second = await send();
  expect(second.status).toBe(200);
  expect(second.body.order.orderId).toBe(first.body.order.orderId);
});
