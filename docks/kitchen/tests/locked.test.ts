import { expect, test, vi } from 'vitest';
import { kitchenWorld, line, NOON } from './world';

/** What a kitchen screen shows while it is locked (T-072). */

vi.setConfig({ testTimeout: 20_000 });
const world = kitchenWorld();

const LOCKED = '/api/locked/docks/kitchen';

/** A marked tablet on which the owner signed in, and which then locked. */
async function lockedTablet(place: Awaited<ReturnType<typeof world.restaurant>>) {
  const tablet = await place.till('owner', 'Kitchen tablet');
  await place.owner.send('PATCH', `/api/devices/${tablet.id}`, { kitchenScreen: true });
  await tablet.send('POST', '/api/staff-session/lock', {});
  const read = async (path: string) => {
    const res = await tablet.send('GET', path);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as any };
  };
  return { ...tablet, read };
}

/** Every field name in an answer, however deep. */
const fields = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap(fields)
    : typeof value === 'object' && value !== null
      ? Object.entries(value).flatMap(([key, inner]) => [key, ...fields(inner)])
      : [];

test('it reads the same tickets as the board, and only what a cook needs of them', async () => {
  world.clock.now = NOON;
  const place = await world.restaurant();
  const tablet = await lockedTablet(place);
  await place.kitchen.type('T4', [{ name: 'Masala Dosa', note: 'Less oil' }, 'Kesari Bath']);
  const { itemId } = await place.kitchen.item('Masala Dosa');
  await place.kitchen.call('POST', '/items/problem', {
    itemIds: [itemId],
    problem: { note: 'No butter left' },
  });
  const bar = await place.kitchen.station('Bar');
  await place.kitchen.type('T5', [{ name: 'Lime Soda', stationId: bar }]);
  const order = { orderId: crypto.randomUUID(), ticketId: crypto.randomUUID() };
  await place.ask().takeTicket({
    changeId: order.ticketId,
    ...order,
    label: 'Parcel A7',
    note: null,
    lines: [
      line({ name: 'Set Dosa', itemId: crypto.randomUUID(), categoryId: crypto.randomUUID() }),
    ],
  });

  const { status, body } = await tablet.read(`${LOCKED}/board`);
  expect(status).toBe(200);
  const open = await place.kitchen.board();
  expect(body.tickets.map((k: { ticketId: string }) => k.ticketId)).toEqual(
    open.map((k) => k.ticketId),
  );
  expect(body.total).toBe(3);
  // Nothing may be added here without asking whether a passer-by may read it.
  expect([...new Set(fields(body))].sort()).toEqual(
    [
      ...['now', 'total', 'next', 'stations', 'tickets', 'items'],
      ...['id', 'name', 'screen', 'main', 'openTickets'],
      ...['ticketId', 'number', 'practice', 'mark', 'orderId', 'label', 'stationId', 'stationName'],
      ...[
        'note',
        'reason',
        'sentAt',
        'itemId',
        'lineId',
        'part',
        'variantName',
        'comboName',
        'choices',
      ],
      ...['unit', 'quantity', 'course', 'held', 'state', 'dueAt', 'problem', 'at'],
    ].sort(),
  );
  const atBar = await tablet.read(`${LOCKED}/board?station=${bar}`);
  expect(atBar.body.tickets.map((k: { label: string }) => k.label)).toEqual(['T5']);
  const first = await tablet.read(`${LOCKED}/board?limit=1`);
  const second = await tablet.read(`${LOCKED}/board?limit=1&after=${first.body.next}`);
  expect(second.body.tickets[0].ticketId).toBe(open[1]?.ticketId);
});

test('it reads nothing else and changes nothing', async () => {
  const place = await world.restaurant();
  const tablet = await lockedTablet(place);
  await place.kitchen.type('T4', ['Masala Dosa']);
  const item = await place.kitchen.item('Masala Dosa');
  for (const path of ['done', 'to-tell', 'slips', 'stations', 'routing', `orders/${item.lineId}`]) {
    expect((await tablet.read(`${LOCKED}/${path}`)).status, path).toBe(404);
    expect((await tablet.read(`/api/docks/kitchen/${path}`)).status, path).toBe(401);
  }
  const move = { to: 'preparing', items: [{ itemId: item.itemId, from: 'new' }] };
  expect((await tablet.send('POST', '/api/docks/kitchen/items/move', move)).status).toBe(401);
  expect((await tablet.send('POST', `${LOCKED}/items/move`, move)).status).toBe(404);
  expect((await tablet.send('POST', `${LOCKED}/board`, move)).status).toBe(404);
  expect((await place.kitchen.item('Masala Dosa')).state).toBe('new');
  expect((await tablet.send('POST', '/api/export', {})).status).toBe(401);
  for (const path of ['/api/docks/switches', '/api/staff', '/api/docks/menu/x']) {
    expect((await tablet.read(path)).status, path).toBe(401);
  }
});

test('a device without the mark, a removed one and a stopped person read nothing', async () => {
  const place = await world.restaurant();
  await place.kitchen.type('T4', ['Masala Dosa']);
  const till = await place.till('waiter', 'Till');
  expect((await till.send('GET', `${LOCKED}/board`)).status).toBe(401);
  expect((await place.owner.send('GET', `${LOCKED}/board`)).status).toBe(401);

  const tablet = await lockedTablet(place);
  const status = async () => (await tablet.read(`${LOCKED}/board`)).status;
  expect(await status()).toBe(200);
  const mark = (kitchenScreen: boolean) =>
    place.owner.send('PATCH', `/api/devices/${tablet.id}`, { kitchenScreen });
  await mark(false);
  expect(await status()).toBe(401);
  await mark(true);
  expect(await status()).toBe(200);
  await tablet.send('POST', '/api/staff-session', {
    staffId: place.people.waiter,
    pin: world.get().pins.waiter,
  });
  await tablet.send('POST', '/api/staff-session/lock', {});
  await place.owner.send('PATCH', `/api/staff/${place.people.waiter}`, { active: false });
  expect(await status()).toBe(401);
  await place.owner.send('PATCH', `/api/staff/${place.people.waiter}`, { active: true });
  await place.owner.send('POST', `/api/devices/${tablet.id}/remove`, {});
  expect(await status()).toBe(401);
});

test('it shows nothing while Kitchen is off, and never another restaurant', async () => {
  const [a, b] = [await world.restaurant(), await world.restaurant()];
  const tablet = await lockedTablet(a);
  await a.kitchen.type('Ours', ['Masala Dosa']);
  await b.kitchen.type('Theirs', ['Their Dish']);
  const [theirs] = await b.kitchen.board();
  const seen = await tablet.read(`${LOCKED}/board`);
  expect(JSON.stringify(seen.body)).toContain('Ours');
  expect(JSON.stringify(seen.body)).not.toContain('Their');
  expect((await tablet.read(`${LOCKED}/board?after=${theirs?.ticketId}`)).status).toBe(404);
  expect((await tablet.read(`${LOCKED}/board?station=${b.tenantId}`)).status).toBe(404);
  await world.setSwitch(a.tenantId, 'kitchen', false);
  expect((await tablet.read(`${LOCKED}/board`)).status).toBe(403);
});
