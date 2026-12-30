import { randomUUID } from 'node:crypto';
import { sample } from '@flicker/schemas/testing';
import { expect, test, vi } from 'vitest';
import { qrWorld } from './world';

/** A diner's order that reached a waiter's device as a code, and came to the server from there. */
vi.setConfig({ testTimeout: 60_000 });
const world = qrWorld();

const dish = (itemId: string, name: string, count = 1, lineId: string = randomUUID()) => ({
  item: {
    lineId,
    itemId,
    variantId: null as string | null,
    choices: [],
    amount: { unit: 'piece' as const, count },
    note: null,
  },
  name,
});
const dosa = (count = 1, lineId?: string) => dish(sample.dosa, 'Masala Dosa', count, lineId);
const combo = (count = 1) => dish(sample.combo, 'Combo', count);
type Dish = ReturnType<typeof dish>;

async function table() {
  const shop = await world.restaurant(['menu']);
  const place = await shop.createPlace('table', 'T4');
  const phone = await shop.phone().openVisit(place.code);
  const waiter = await shop.till('waiter');
  const body = (dishes: readonly Dish[], more: object = {}) => ({
    code: place.code,
    visitId: phone.visitId,
    note: null,
    placeName: 'T4',
    items: dishes.map(({ item, name }) => ({ ...item, name })),
    ...more,
  });
  const orders = async () => (await phone.ok('GET', '/orders')).orders;
  const cart = async () => (await phone.ok('GET', '/cart')).cart.items;
  return { shop, place, phone, waiter, body, orders, cart, scan: shop.scan };
}

test('a scanned order waits for a yes at the price of the server, and a second scan adds nothing', async () => {
  const { phone, waiter, body, orders, cart, scan, shop } = await table();
  const inCart = dosa(1);
  await phone.ok('POST', '/cart/items', { item: inCart.item });
  // Changed and added to without internet: the server's cart does not know it yet.
  const changed = dosa(2, inCart.item.lineId);
  const added = combo();
  const id = randomUUID();
  const sent = body([changed, added], { note: 'Less spicy' });
  expect(await scan(waiter.staffId, sent, { id })).toBe('saved');

  const [order] = await orders();
  expect(order).toMatchObject({
    orderId: id,
    status: 'waiting',
    totalPaise: 38_000,
    note: 'Less spicy',
  });
  expect(order.lines).toHaveLength(2);
  expect(await cart()).toEqual([]);
  expect(await shop.events('qr.order.sent')).toEqual([id]);

  // The same record again, the same dishes under another id, and the phone catching up.
  expect(await scan(waiter.staffId, sent, { id })).toBe('saved');
  expect(await scan(waiter.staffId, sent)).toBe('saved');
  await phone.call('POST', '/cart/items', { item: added.item });
  expect(await cart()).toEqual([]);
  expect((await phone.call('POST', '/cart/send', { orderId: randomUUID() })).status).toBe(409);
  expect(await orders()).toHaveLength(1);
  expect(await shop.events('qr.order.sent')).toEqual([id]);

  await waiter.ok('POST', `/orders/${id}/accept`, {});
  expect(await scan(waiter.staffId, sent)).toBe('saved');
  expect(await orders()).toHaveLength(1);
  const { history } = await waiter.ok('GET', `/orders/${id}`);
  expect(history[0]).toMatchObject({ action: 'sent_offline', actorId: waiter.staffId });
});

test('what the diner sent themselves once the internet was back is not ordered twice', async () => {
  const { phone, waiter, body, orders, scan } = await table();
  const first = dosa(1);
  const second = combo();
  for (const { item } of [first, second]) await phone.ok('POST', '/cart/items', { item });
  await phone.ok('POST', '/cart/send', { orderId: randomUUID() });
  expect(await scan(waiter.staffId, body([first, second]))).toBe('saved');
  expect(await orders()).toHaveLength(1);

  // Only the new dish. The one that is different on the order is left as the diner sent it.
  const more = dosa(3);
  expect(await scan(waiter.staffId, body([dosa(5, first.item.lineId), more]))).toBe(
    'qr_dishes_differ',
  );
  const all = await orders();
  expect(all).toHaveLength(2);
  expect(all[0].lines.map((l: { lineId: string }) => l.lineId)).toEqual([more.item.lineId]);
  expect(all[1].lines).toHaveLength(2);
});

test('what the table took out of its cart meanwhile is not ordered, and staff are told', async () => {
  const { phone, waiter, body, orders, scan } = await table();
  const kept = dosa(1);
  const dropped = combo();
  for (const { item } of [kept, dropped]) await phone.ok('POST', '/cart/items', { item });
  await phone.ok('DELETE', `/cart/items/${dropped.item.lineId}`);
  expect(await scan(waiter.staffId, body([kept, dropped]))).toBe('qr_dishes_differ');
  const [order] = await orders();
  expect(order.lines.map((l: { lineId: string }) => l.lineId)).toEqual([kept.item.lineId]);
});

test('a phone whose change comes after the dish was ordered is told so', async () => {
  const { phone, waiter, body, cart, scan } = await table();
  const inCart = dosa(1);
  const { lineId } = inCart.item;
  const path = `/cart/items/${lineId}`;
  await phone.ok('POST', '/cart/items', { item: inCart.item });
  expect(await scan(waiter.staffId, body([inCart]))).toBe('saved');

  const amount = { unit: 'piece', count: 2 };
  for (const answer of [
    await phone.call('DELETE', path),
    await phone.call('PATCH', path, { amount }),
    await phone.call('POST', '/cart/items', { item: { ...inCart.item, amount } }),
  ]) {
    expect([answer.status, answer.body.reason]).toEqual([409, 'already_sent']);
  }
  // As it was ordered is no news, and what never was there is not found.
  expect((await phone.call('POST', '/cart/items', { item: inCart.item })).status).toBe(200);
  expect((await phone.call('DELETE', `/cart/items/${randomUUID()}`)).status).toBe(404);
  expect(await cart()).toEqual([]);
});

test('held for a manager: guests gone, another code, sold out, Menu off', async () => {
  const { shop, place, phone, waiter, body, orders, scan } = await table();
  const refusedAs = (reason: string) => expect.objectContaining({ reason });
  const one = body([dosa(1)]);
  await expect(scan(waiter.staffId, one, { off: ['menu'] })).rejects.toEqual(
    refusedAs('qr_menu_off'),
  );
  await expect(scan(waiter.staffId, { ...one, code: '0123456789abcdef' })).rejects.toEqual(
    refusedAs('qr_code_unknown'),
  );
  await expect(scan(waiter.staffId, { ...one, visitId: randomUUID() })).rejects.toEqual(
    refusedAs('qr_guests_left'),
  );

  const gone = dish(randomUUID(), 'Old dish');
  const fine = dosa(1);
  const mixed = body([gone, fine]);
  await expect(scan(waiter.staffId, mixed)).rejects.toEqual(refusedAs('qr_items_changed'));
  expect(await orders()).toEqual([]);
  // A manager accepts it: what is still on the menu goes on.
  expect(await scan(waiter.staffId, mixed, { accepted: true })).toBe('qr_dishes_left_out');
  expect((await orders())[0].lines).toHaveLength(1);
  await expect(scan(waiter.staffId, body([gone]), { accepted: true })).rejects.toEqual(
    refusedAs('qr_items_changed'),
  );

  await waiter.ok('POST', `/orders/${(await orders())[0].orderId}/reject`, { reason: 'Test' });
  await shop.owner.ok('POST', `/places/${place.placeId}/free`, { confirm: true });
  await expect(scan(waiter.staffId, body([dosa(1)]), { accepted: true })).rejects.toEqual(
    refusedAs('qr_guests_left'),
  );
  expect((await phone.checkVisit()).status).toBe(401);
});

test('ordering in the app turned off: scanned before it goes on, scanned after it is held', async () => {
  const { waiter, body, orders, scan } = await table();
  const ago = (ms: number) => new Date(Date.now() - ms);
  const stopped = { orderingStoppedAt: ago(60_000) };
  for (const accepted of [false, true]) {
    await expect(
      scan(waiter.staffId, body([dosa(1)]), { ...stopped, accepted }),
    ).rejects.toMatchObject({ reason: 'qr_ordering_off' });
  }
  expect(await orders()).toEqual([]);
  expect(await scan(waiter.staffId, body([dosa(1)]), { orderingStoppedAt: ago(-60_000) })).toBe(
    'saved',
  );
  expect(await orders()).toHaveLength(1);
});

test('a code cannot reach another restaurant or take another table’s dishes', async () => {
  const a = await table();
  const b = await table();
  await expect(a.scan(a.waiter.staffId, b.body([dosa(1)]))).rejects.toMatchObject({
    reason: 'qr_code_unknown',
  });
  // A made-up code with the visit of another table, and one with a dish out of its cart.
  const next = await a.shop.createPlace('table', 'T5');
  await expect(
    a.scan(a.waiter.staffId, a.body([dosa(1)], { code: next.code })),
  ).rejects.toMatchObject({ reason: 'qr_guests_left' });
  const other = await a.shop.phone().openVisit(next.code);
  const theirs = dosa(1);
  await other.ok('POST', '/cart/items', { item: theirs.item });
  expect(await a.scan(a.waiter.staffId, a.body([theirs]))).toBe('qr_dishes_differ');
  expect(await a.orders()).toEqual([]);
  expect((await other.ok('GET', '/cart')).cart.items).toHaveLength(1);
});

test('two devices bring the same order at the same moment: one order', async () => {
  const { waiter, shop, body, orders, scan } = await table();
  for (let round = 1; round <= 8; round++) {
    const sent = body([dosa(1), combo()]);
    await Promise.all([scan(waiter.staffId, sent), scan(shop.extraPeople.waiter2, sent)]);
    expect(await orders()).toHaveLength(round);
  }
});

test('what a device keeps to read codes: every working code by name, and the menu', async () => {
  const { shop, place, waiter } = await table();
  const kitchen = await shop.till('kitchen');
  const old = await shop.createPlace('room', 'Old room');
  await shop.owner.ok('POST', `/places/${old.placeId}/archive`, {});
  const kept = await waiter.ok('GET', '/scan');
  expect(kept.places).toEqual([{ code: place.code, name: 'T4' }]);
  expect(kept.categories.length).toBeGreaterThan(0);
  expect((await kitchen.call('GET', '/scan')).status).toBe(403);
});
