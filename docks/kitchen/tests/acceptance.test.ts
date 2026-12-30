import { randomUUID } from 'node:crypto';
import { beforeEach, expect, test, vi } from 'vitest';
import { kitchenWorld, line, NOON } from './world';

/**
 * The old app's acceptance tests for the kitchen, on these routes, with the same results (D-018).
 * Where a result differs, a comment says why. What a person sees, the live board among it, is
 * apps/web/e2e/docks/kitchen.spec.ts, and working without internet, which the old app did through a
 * PC in the restaurant, is offline-kitchen.spec.ts beside it.
 */
vi.setConfig({ testTimeout: 30_000 });
const world = kitchenWorld();
beforeEach(() => {
  world.clock.now = NOON;
});

/** A kitchen whose drinks are made at the bar, and an order as Orders sends it. */
async function kitchenWithBar() {
  const place = await world.restaurant();
  const bar = await place.kitchen.station('Bar', { targetMinutes: 5 });
  const menu = await place.kitchen.ok('GET', '/routing');
  const drinks: string = menu.categories[1].id;
  await place.kitchen.ok('PUT', '/routing', {
    routes: [{ kind: 'category', targetId: drinks, stationId: bar }],
  });
  const curry = (changes: object = {}) => line({ name: 'Chicken Curry', ...changes });
  const lassi = () => line({ name: 'Sweet Lassi', itemId: randomUUID(), categoryId: drinks });
  const send = async (lines: ReturnType<typeof line>[], orderId: string = randomUUID()) => {
    const ticket = { ticketId: randomUUID(), orderId, label: 'K1', note: null, lines };
    const taken = await place.ask().takeTicket({ changeId: randomUUID(), ...ticket });
    expect(taken.ok).toBe(true);
    return orderId;
  };
  const cook = await place.cook();
  return { place, bar, drinks, curry, lassi, send, cook };
}

test('an item without a station of its own goes to the main one', async () => {
  const { place, send, curry, cook } = await kitchenWithBar();
  await send([curry({ itemId: randomUUID(), categoryId: randomUUID() })]);
  expect(await cook.board()).toMatchObject([{ stationId: place.tenantId, stationName: 'Kitchen' }]);
});

test('stations: a category goes to one, only a manager changes them, and it is logged', async () => {
  const { place, bar, drinks, cook } = await kitchenWithBar();
  const { categories } = await place.kitchen.ok('GET', '/routing');
  expect(categories.find((c: { id: string }) => c.id === drinks).stationId).toBe(bar);
  const to = (stationId: string) => ({
    routes: [{ kind: 'category', targetId: drinks, stationId }],
  });
  // Was 422 with a sentence. Here a refusal is 409 with a code, and the screen says the words.
  const wrong = await place.kitchen.call('PUT', '/routing', to(randomUUID()));
  expect([wrong.status, wrong.body.refusal.reason]).toEqual([409, 'station_gone']);
  const waiter = place.as(await place.till('waiter'));
  for (const person of [waiter, cook]) {
    expect((await person.call('PUT', '/routing', to(bar))).status).toBe(403);
  }
  // Was a list saved as a whole, refused without the kitchen in it. Here the main one cannot go.
  const gone = await place.kitchen.call('POST', `/stations/${place.tenantId}/archive`);
  expect([gone.status, gone.body.refusal.reason]).toEqual([409, 'main_station']);
  const log = await world.superuser<{ action: string }>(
    `SELECT action FROM activity_log WHERE tenant_id = $1 AND action LIKE 'kitchen.%'`,
    [place.tenantId],
  );
  expect(log.map((l) => l.action)).toContain('kitchen.routing_changed');
});

test('one send is a ticket for each station, with the note, and more later is a ticket of its own', async () => {
  const { bar, send, curry, lassi, cook, place } = await kitchenWithBar();
  const two = { amount: { unit: 'piece', count: 2 }, note: 'extra hot' };
  const orderId = await send([lassi(), curry(two)]);
  const kitchen = await cook.board(`?station=${place.tenantId}`);
  expect(kitchen).toMatchObject([
    {
      stationName: 'Kitchen',
      items: [{ name: 'Chicken Curry', quantity: 2, note: 'extra hot', state: 'new', late: false }],
    },
  ]);
  const atBar = await cook.board(`?station=${bar}`);
  expect(atBar).toMatchObject([{ stationName: 'Bar', items: [{ name: 'Sweet Lassi' }] }]);
  // Was one number for each station. The plan gives one to the whole message, so that the cooks at
  // two stations and the waiter say the same one.
  expect(atBar[0]?.number).toBe(kitchen[0]?.number);

  await send(
    [curry({ name: 'Butter Naan', choices: [{ name: 'Extra butter', count: 1 }] })],
    orderId,
  );
  const added = (await cook.board()).find((k) => k.mark === 'added');
  expect(added?.number).toBe((kitchen[0]?.number ?? 0) + 1);
  expect(added?.items).toMatchObject([
    { name: 'Butter Naan', choices: [{ name: 'Extra butter' }] },
  ]);
  expect((await cook.call('GET', `/board?station=${randomUUID()}`)).status).toBe(404);
});

test('New, Preparing, Ready, Served, with a stale tap refused and a wrong one put right', async () => {
  const { place, send, curry, cook } = await kitchenWithBar();
  const own = curry();
  const orderId = await send([own]);
  const item = () => cook.item('Chicken Curry');
  const first = await item();
  expect((await cook.move('preparing', [first])).status).toBe(200);
  // Was refused. Two cooks who tap the same step mean the same, so the second is told it is done.
  expect((await cook.move('preparing', [first])).status).toBe(200);
  expect((await cook.move('ready', [await item()])).status).toBe(200);
  const stale = await cook.move('new', [{ ...first, state: 'preparing' }]);
  expect([stale.status, stale.body.refusal.reason]).toEqual([409, 'moved_by_someone']);
  // What the waiter's order screen asks.
  expect(await place.states(orderId)).toEqual({ [own.lineId]: 'ready' });

  expect((await cook.move('preparing', [await item()])).status).toBe(200);
  expect(await place.states(orderId)).toEqual({ [own.lineId]: 'preparing' });
  await cook.move('ready', [await item()]);
  const ready = await item();
  expect((await cook.move('served', [ready])).status).toBe(200);
  expect(await cook.board()).toEqual([]);
  const again = await cook.move('preparing', [ready]);
  expect(again.status).toBe(409);
  expect((await cook.call('POST', '/items/move', { to: 'ready', items: [] })).status).toBe(400);
});

test('a cancelled item is a ticket at its station with the reason, cleared with one tap', async () => {
  const { place, bar, send, curry, lassi, cook } = await kitchenWithBar();
  const drink = lassi();
  const orderId = await send([drink, curry()]);
  await place.ask().cancelLines({
    changeId: randomUUID(),
    orderId,
    lineIds: [drink.lineId],
    reason: 'Guest left',
  });
  const atBar = await cook.board(`?station=${bar}`);
  // Was beside the first ticket with the item struck out. Nothing is left to make on that one, so it
  // has left the board, and the cancellation says it all.
  expect(atBar).toMatchObject([
    {
      mark: 'cancelled',
      reason: 'Guest left',
      items: [{ name: 'Sweet Lassi', state: 'cancelled' }],
    },
  ]);
  expect(await cook.board(`?station=${place.tenantId}`)).toHaveLength(1);
  await cook.ok('POST', '/tickets/seen', { ticketIds: [atBar[0]?.ticketId] });
  expect(await cook.board(`?station=${bar}`)).toEqual([]);
});

test('late by the server’s clock after the station’s minutes, and never once ready', async () => {
  const { place, send, curry, cook } = await kitchenWithBar();
  await place.kitchen.ok('PATCH', `/stations/${place.tenantId}`, { targetMinutes: 10 });
  await send([curry()]);
  const item = () => cook.item('Chicken Curry');
  world.wait(9);
  expect((await item()).late).toBe(false);
  world.wait(1.1);
  expect((await item()).late).toBe(true);
  await cook.move('preparing', [await item()]);
  expect((await item()).late).toBe(true);
  await cook.move('ready', [await item()]);
  expect((await item()).late).toBe(false);
});

test('roles: the cook has the kitchen and no more, the others see it and do not cook', async () => {
  const { place, send, curry, cook } = await kitchenWithBar();
  await send([curry()]);
  const waiter = place.as(await place.till('waiter'));
  // Was closed to them. A waiter now sees what is ready and says when it was served. A cashier too:
  // see the browser test.
  const item = await waiter.item('Chicken Curry');
  expect((await waiter.move('preparing', [item])).status).toBe(403);
  const seen = await waiter.call('POST', '/tickets/seen', { ticketIds: [randomUUID()] });
  expect(seen.status).toBe(403);
  expect((await cook.call('POST', '/stations', {})).status).toBe(403);
  expect((await place.kitchen.board()).length).toBe(1);
});

test('each restaurant has its own tickets', async () => {
  const [ours, theirs] = [await kitchenWithBar(), await kitchenWithBar()];
  await ours.send([ours.curry()]);
  const item = await ours.cook.item('Chicken Curry');
  expect(await theirs.cook.board()).toEqual([]);
  expect((await theirs.cook.move('preparing', [item])).status).toBe(404);
  expect((await ours.cook.item('Chicken Curry')).state).toBe('new');
});
