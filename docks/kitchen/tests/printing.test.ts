import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { kitchenWorld, line, NOON, priced, typed } from './world';

/** Slips go to the Printing dock, here a pretend one. */
vi.setConfig({ testTimeout: 30_000 });
const world = kitchenWorld();
beforeEach(() => {
  world.clock.now = NOON;
  world.printing.setSwitch('on');
  world.printing.setWish('always');
  world.printing.setPrinter(true);
  world.paper();
});

const says = () => world.paper().map((s) => s.says);
const change = () => ({ changeId: randomUUID() });
async function takeOrder(lines: ReturnType<typeof priced>[], more: object = {}) {
  const orderId = randomUUID();
  const answer = await world.orders.calls.takeOrder({
    ...change(),
    ...{ orderId, channel: 'dine_in' as const, note: null, lines },
    place: { kind: 'table', placeId: randomUUID(), name: 'T4', sittingId: randomUUID() },
    ...more,
  });
  expect(answer.ok).toBe(true);
  return orderId;
}
const cancelLine = (orderId: string, lineId: string) =>
  world.orders.calls.cancelLine({
    ...change(),
    ...{ orderId, lineId, reason: 'Too slow', approvalId: randomUUID() },
  });
const accepted = 'orders.order.accepted' as const;

describe('a station with slips on', () => {
  test('prints what is new, added, cancelled, held and started, each once', async () => {
    const place = await world.restaurant();
    await place.print();
    const { kitchen } = place;
    const { orderId, lineIds } = await kitchen.type('T4', [
      'Idli',
      { name: 'Meals', course: 2, hold: true },
    ]);
    const [first, ...more] = world.paper();
    expect(more).toEqual([]);
    expect(first).toMatchObject({
      says: 'new T4: Idli, Meals',
      thingId: orderId,
      asked: false,
      copy: false,
      madeOffline: false,
      practice: false,
      customerId: null,
      content: {
        place: { kind: 'label', name: 'T4' },
        // With one station, its name says nothing.
        station: null,
        lines: [{ heldCourse: null }, { heldCourse: 2 }],
      },
    });
    await kitchen.type('', ['Vada'], { to: { orderId } });
    await kitchen.ok('POST', `/orders/${orderId}/release`, { course: 2 });
    await kitchen.ok('POST', `/orders/${orderId}/cancel`, {
      lineIds: [lineIds[0]],
      reason: 'Too slow',
    });
    const rest = world.paper();
    expect(rest.map((s) => s.says)).toEqual([
      'added T4: Vada',
      'released T4: Meals',
      'cancelled T4: Idli',
    ]);
    expect(rest[2]?.content.reason).toBe('Too slow');
    // Nobody has to print them from here.
    expect((await kitchen.ok('GET', '/slips')).slips).toEqual([]);
    expect((await kitchen.ok('GET', '/to-tell')).total).toBe(0);
  });

  test('gets only its own dishes, and one without slips gets none', async () => {
    const place = await world.restaurant();
    await place.print({ slip: false });
    const { kitchen } = place;
    const tandoor = await kitchen.station('Tandoor', { slip: true });
    const drinks = await kitchen.station('Drinks', { slip: true, screen: false });
    const { orderId } = await kitchen.type('T4', [
      'Idli',
      { name: 'Naan', stationId: tandoor },
      { name: 'Chai', stationId: drinks },
    ]);
    const slips = world.paper();
    expect(slips.map((s) => [s.says, s.content.station, s.thingId, s.partId]).sort()).toEqual([
      ['new T4: Chai', 'Drinks', orderId, drinks],
      ['new T4: Naan', 'Tandoor', orderId, tandoor],
    ]);
  });

  test('a practice order says so', async () => {
    const place = await world.restaurant();
    await place.print();
    await place.kitchen.type('', ['Idli'], { to: { practice: true } });
    expect(world.paper()).toMatchObject([{ practice: true, content: { number: 0 } }]);
  });
});

describe('an order that arrives twice or late', () => {
  test('is asked for under the same names, so it prints once', async () => {
    const place = await world.restaurant();
    await place.print();
    const lines = [priced({ name: 'Idli' })];
    const orderId = await takeOrder(lines);
    const same = line({ lineId: lines[0]?.lineId ?? '', name: 'Idli' });
    await Promise.all([
      place.hear(accepted, orderId),
      place.hear('orders.order.lines_added', orderId),
      place.ask().takeTicket({
        ...change(),
        ...{ ticketId: randomUUID(), orderId, label: 'T4', note: null, lines: [same] },
      }),
    ]);
    await place.hear(accepted, orderId);
    expect(says()).toEqual(['new T4: Idli']);
  });

  test('made by a device in two steps, it is two slips, as that device printed them', async () => {
    const place = await world.restaurant();
    await place.print();
    const orderId = await takeOrder([priced({ name: 'Idli' })]);
    const more = change();
    await world.orders.calls.addLines({ ...more, orderId, lines: [priced({ name: 'Vada' })] });
    world.orders.madeOffline(orderId);
    await place.hear(accepted, orderId);
    const slips = world.paper();
    // On screen it is one ticket.
    expect(await place.kitchen.board()).toHaveLength(1);
    expect(slips.map((s) => [s.says, s.thingId, s.partId, s.madeOffline]).sort()).toEqual([
      ['new T4: Idli', orderId, place.tenantId, true],
      ['new T4: Vada', more.changeId, place.tenantId, true],
    ]);
  });

  test('typed on a device without internet, and sent again', async () => {
    const place = await world.restaurant();
    await place.print();
    const id = randomUUID();
    const body = { to: { label: 'T9' }, note: null, lines: [typed({ name: 'Idli' })] };
    expect(await place.sync('ticket.add', body, { id })).toBe('saved');
    expect(await place.sync('ticket.add', body, { id })).toBe('saved');
    expect(world.paper()).toMatchObject([
      { says: 'new T9: Idli', thingId: id, partId: place.tenantId, madeOffline: true },
    ]);
  });

  test('only what the kitchen got is cancelled on paper', async () => {
    const place = await world.restaurant();
    await place.print();
    const [idli, vada] = [priced({ name: 'Idli' }), priced({ name: 'Vada' })];
    const orderId = await takeOrder([idli, vada]);
    await cancelLine(orderId, idli.lineId);
    await place.hear(accepted, orderId);
    expect(says()).toEqual(['new T4: Vada']);
    await cancelLine(orderId, vada.lineId);
    await place.hear('orders.order.line_cancelled', orderId);
    await place.hear('orders.order.line_cancelled', orderId);
    expect(says()).toEqual(['cancelled T4: Vada']);
  });
});

describe('without paper the order goes on', () => {
  test('with Printing off nothing changes: slips wait as before and nobody is told', async () => {
    const place = await world.restaurant();
    const { kitchen, tenantId } = place;
    await kitchen.ok('PATCH', `/stations/${tenantId}`, { slip: true });
    const { orderId, lineIds } = await kitchen.type('T4', ['इडली']);
    await kitchen.ok('POST', `/orders/${orderId}/cancel`, { lineIds, reason: 'No' });
    expect(says()).toEqual([]);
    const { slips } = await kitchen.ok('GET', '/slips');
    expect(slips.map((s: { ticket: { mark: string } }) => s.ticket.mark).sort()).toEqual([
      'cancelled',
      'new',
    ]);
    expect((await kitchen.ok('GET', '/to-tell')).total).toBe(0);
    await kitchen.ok('POST', `/tickets/${slips[0].ticket.ticketId}/copy`);
    expect((await kitchen.ok('GET', '/slips')).slips).toHaveLength(3);
  });

  test.each([
    ['refuses', () => world.printing.refuseNext('outlet_needed')],
    ['breaks', () => world.printing.answerNext('print', { ok: true, value: 'nonsense' } as never)],
  ])('when Printing %s, staff are told to tell the kitchen', async (_, spoil) => {
    const place = await world.restaurant();
    await place.print({ screen: false, slip: true });
    spoil();
    await place.kitchen.type('T4', ['Idli']);
    const list = await place.kitchen.ok('GET', '/to-tell');
    expect(list.tickets).toMatchObject([
      { label: 'T4', slipProblem: 'no_slip', items: [{ name: 'Idli' }] },
    ]);
    // It is still there for whoever can print it.
    expect((await place.kitchen.ok('GET', '/slips')).slips).toHaveLength(1);
    await place.kitchen.ok('POST', '/tickets/told', { ticketIds: [list.tickets[0].ticketId] });
    expect((await place.kitchen.ok('GET', '/to-tell')).total).toBe(0);
  });

  test('when the restaurant wants no kitchen slips, that is no fault', async () => {
    const place = await world.restaurant();
    await place.print();
    world.printing.setWish('never');
    await place.kitchen.type('T4', ['इडली']);
    expect((await place.kitchen.ok('GET', '/to-tell')).total).toBe(0);
  });
});

test('a name the printer cannot write is on the list of what to tell the kitchen', async () => {
  const place = await world.restaurant();
  await place.print();
  const { kitchen } = place;
  const { orderId } = await kitchen.type('T4', ['मसाला डोसा']);
  await kitchen.type('T5', ['Idli']);
  expect((await kitchen.ok('GET', '/to-tell')).tickets).toMatchObject([
    { orderId, slipProblem: 'names', items: [{ name: 'मसाला डोसा' }] },
  ]);
  expect(world.paper()[0]?.content.lines[0]?.name).toBe('मसाला डोसा');
});

describe('a second slip', () => {
  test('is a copy, leaves out what was cancelled since, and is refused when nothing is left', async () => {
    const place = await world.restaurant();
    await place.print();
    const { kitchen } = place;
    const { orderId, lineIds } = await kitchen.type('T4', ['Idli', 'Vada']);
    const [ticket] = await kitchen.board();
    const copy = () => kitchen.call('POST', `/tickets/${ticket?.ticketId}/copy`);
    const cancel = (id: string | undefined) =>
      kitchen.ok('POST', `/orders/${orderId}/cancel`, { lineIds: [id], reason: 'No' });
    await cancel(lineIds[0]);
    world.paper();
    expect((await copy()).status).toBe(200);
    expect(world.paper()).toMatchObject([{ says: 'new T4: Vada', copy: true, asked: true }]);
    await cancel(lineIds[1]);
    const last = await copy();
    expect([last.status, last.body.refusal]).toEqual([409, { reason: 'all_cancelled' }]);
  });

  test('says so when Printing cannot take it', async () => {
    const place = await world.restaurant();
    await place.print();
    await place.kitchen.type('T4', ['Idli']);
    const [ticket] = await place.kitchen.board();
    world.printing.refuseNext('outlet_needed');
    const answer = await place.kitchen.call('POST', `/tickets/${ticket?.ticketId}/copy`);
    expect(answer.body.refusal).toEqual({ reason: 'outlet_needed' });
  });
});

describe('whose printer', () => {
  test('that of the outlet where the order was taken', async () => {
    const place = await world.restaurant();
    await place.print();
    const [here, there] = [randomUUID(), randomUUID()];
    const idli = priced({ name: 'Idli' });
    const orderId = await takeOrder([idli]);
    world.orders.setOutlet(orderId, there);
    await place.hear(accepted, orderId);
    await cancelLine(orderId, idli.lineId);
    await place.hear('orders.order.line_cancelled', orderId);
    const other = await takeOrder([priced({ name: 'Vada' })]);
    world.orders.setOutlet(other, here);
    await place.hear(accepted, other);
    expect(world.paper().map((s) => [s.says, s.outletId])).toEqual([
      ['new T4: Idli', there],
      ['cancelled T4: Idli', there],
      ['new T4: Vada', here],
    ]);
  });

  test('another restaurant, with Printing off, gets nothing on paper', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    await a.print();
    await b.kitchen.ok('PATCH', `/stations/${b.tenantId}`, { slip: true });
    await b.kitchen.type('Theirs', ['Vada']);
    expect(says()).toEqual([]);
    const [ticket] = await b.kitchen.board();
    const path = `/tickets/${ticket?.ticketId}/copy`;
    expect((await a.kitchen.call('POST', path)).status).toBe(404);
    expect(says()).toEqual([]);
  });
});

test('while Kitchen is read-only a cancellation still prints, and nothing new does', async () => {
  const place = await world.restaurant();
  await place.print();
  const idli = priced({ name: 'Idli' });
  const orderId = await takeOrder([idli]);
  await place.hear(accepted, orderId);
  world.paper();
  await world.orders.calls.addLines({ ...change(), orderId, lines: [priced({ name: 'Chai' })] });
  await cancelLine(orderId, idli.lineId);
  await place.hear('orders.order.line_cancelled', orderId, { mayBegin: false });
  expect(says()).toEqual(['cancelled T4: Idli']);
});

test('says whether anything prints, for a station that has only slips on', async () => {
  const place = await world.restaurant();
  const { kitchen, tenantId } = place;
  const reach = async () => {
    const [board, stations] = [
      await kitchen.ok('GET', '/board'),
      await kitchen.ok('GET', '/stations'),
    ];
    expect(board.slips).toBe(stations.slips);
    return stations.slips;
  };
  expect(await reach()).toBe('printed');
  await kitchen.ok('PATCH', `/stations/${tenantId}`, { screen: false, slip: true });
  expect(await reach()).toBe('off');
  await place.print({ slip: true });
  expect(await reach()).toBe('printed');
  world.printing.setPrinter(false);
  expect(await reach()).toBe('no_printer');
  await kitchen.ok('PATCH', `/stations/${tenantId}`, { spoken: true });
  expect(await reach()).toBe('printed');
});

test('a broken Printing leaves the board, the stations and a copy as they are without it', async () => {
  const place = await world.restaurant();
  const { kitchen } = place;
  await place.print({ screen: false, slip: true });
  const { orderId, lineIds } = await kitchen.type('T4', ['Idli']);
  const [slip] = await world.superuser<{ ticket_id: string }>(
    'SELECT ticket_id FROM dk_kitchen_slips WHERE tenant_id = $1',
    [place.tenantId],
  );
  const spoil = () =>
    world.printing.answerNext('readKitchenPrinting', { ok: true, value: 'nonsense' } as never);
  spoil();
  expect(await kitchen.ok('GET', '/board')).toMatchObject({
    slips: 'off',
    stations: [{ openTickets: 1 }],
  });
  spoil();
  expect(await kitchen.ok('GET', '/stations')).toMatchObject({ slips: 'off', stations: [{}] });
  await kitchen.ok('POST', `/orders/${orderId}/cancel`, { lineIds, reason: 'No' });
  spoil();
  await kitchen.ok('POST', `/tickets/${slip?.ticket_id}/copy`);
});
