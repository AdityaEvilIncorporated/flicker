import { randomUUID } from 'node:crypto';
import type { CallerIdentity, DockState } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import { createEventDispatcher, sendEvent } from '@flicker/station/events';
import { fakeKitchen } from '@flicker/schemas/testing';
import { ordersEvents, type KitchenCalls } from '@flicker/schemas';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { kitchenWorld, line, NOON, priced } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = kitchenWorld();
beforeEach(() => {
  world.clock.now = NOON;
  world.orders.setSwitch('on');
  world.menu.setSwitch('on');
});

const change = () => ({ changeId: randomUUID() });
const ticket = (orderId: string, lines: ReturnType<typeof line>[], label = 'T4') => ({
  ...change(),
  ticketId: randomUUID(),
  orderId,
  label,
  note: null,
  lines,
});

/** An order in the pretend Orders, as staff accepted it. */
async function takeOrder(lines: ReturnType<typeof priced>[], more: object = {}) {
  const orderId = randomUUID();
  const answer = await world.orders.calls.takeOrder({
    ...change(),
    orderId,
    channel: 'dine_in',
    place: { kind: 'table', placeId: randomUUID(), name: 'T4', sittingId: randomUUID() },
    note: null,
    lines,
    ...more,
  });
  expect(answer.ok).toBe(true);
  return orderId;
}
const cancelLine = (orderId: string, lineId: string, reason = 'Too slow') =>
  world.orders.calls.cancelLine({
    ...change(),
    orderId,
    lineId,
    reason,
    approvalId: randomUUID(),
  });

describe('an order from Orders', () => {
  test('is marked as practice when it is', async () => {
    const place = await world.restaurant();
    const orderId = await takeOrder([priced({ name: 'Idli' })], { place: null });
    world.orders.markPractice(orderId);
    await place.hear('orders.order.accepted', orderId);
    expect(await place.kitchen.board()).toMatchObject([
      { label: 'Practice', number: 0, practice: true },
    ]);
  });

  test('gives one ticket, however often and in whatever way it is told', async () => {
    const place = await world.restaurant();
    const lines = [priced({ name: 'Idli' }), priced({ name: 'Vada' })];
    const orderId = await takeOrder(lines);
    await place.hear('orders.order.accepted', orderId);
    await place.hear('orders.order.accepted', orderId);
    const kitchenLines = lines.map((l) => line({ lineId: l.lineId, name: l.name }));
    expect((await place.ask().takeTicket(ticket(orderId, kitchenLines))).ok).toBe(true);
    expect(await place.kitchen.board()).toMatchObject([
      { mark: 'new', label: 'T4', items: [{ name: 'Idli' }, { name: 'Vada' }] },
    ]);
    expect(await place.sent(orderId)).toEqual(['items_changed']);
  });

  test('while the kitchen is read-only, gives no ticket but still ends one that is open', async () => {
    const place = await world.restaurant();
    const [idli, vada] = [priced({ name: 'Idli' }), priced({ name: 'Vada' })];
    const open = await takeOrder([idli, vada]);
    await place.hear('orders.order.accepted', open);
    const fresh = await takeOrder([priced({ name: 'Dosa' })]);
    await place.hear('orders.order.accepted', fresh, { mayBegin: false });
    await world.orders.calls.addLines({
      ...change(),
      orderId: open,
      lines: [priced({ name: 'Chai' })],
    });
    await place.hear('orders.order.lines_added', open, { mayBegin: false });
    await cancelLine(open, idli.lineId);
    await place.hear('orders.order.line_cancelled', open, { mayBegin: false });
    expect(await place.states(open)).toEqual({ [idli.lineId]: 'cancelled', [vada.lineId]: 'new' });
    expect(await place.states(fresh)).toEqual({});
  });

  test('by event and by call at the same moment is made once', async () => {
    const place = await world.restaurant();
    const lines = [priced({ name: 'Idli' })];
    const orderId = await takeOrder(lines);
    const same = line({ lineId: lines[0]?.lineId ?? '', name: 'Idli' });
    await Promise.all([
      place.hear('orders.order.accepted', orderId),
      place.ask().takeTicket(ticket(orderId, [same])),
      place.hear('orders.order.lines_added', orderId),
      place.ask().takeTicket(ticket(orderId, [same])),
    ]);
    expect(await place.kitchen.board()).toHaveLength(1);
  });

  test('ends in the same state in whatever order its events arrive', async () => {
    const events = [
      'orders.order.accepted',
      'orders.order.lines_added',
      'orders.order.line_cancelled',
    ] as const;
    for (const order of [
      [0, 1, 2],
      [2, 1, 0],
      [1, 2, 0],
    ]) {
      const place = await world.restaurant();
      const [idli, vada, dosa] = ['Idli', 'Vada', 'Dosa'].map((name) => priced({ name }));
      if (!idli || !vada || !dosa) throw new Error('No lines');
      const orderId = await takeOrder([idli, vada]);
      await world.orders.calls.addLines({ ...change(), orderId, lines: [dosa] });
      await cancelLine(orderId, vada.lineId);
      for (const i of order) await place.hear(events[i] ?? events[0], orderId);
      expect(await place.states(orderId)).toEqual({
        [idli.lineId]: 'new',
        [vada.lineId]: 'cancelled',
        [dosa.lineId]: 'new',
      });
      // Vada was gone before the kitchen heard of it, so nobody is told to stop.
      expect((await place.kitchen.board()).map((k) => k.mark)).toEqual(['new']);
    }
  });

  test('added and cancelled lines come as changes of their own', async () => {
    const place = await world.restaurant();
    const idli = priced({ name: 'Idli' });
    const orderId = await takeOrder([idli, priced({ name: 'Vada' })]);
    await place.hear('orders.order.accepted', orderId);
    world.wait(1);
    await world.orders.calls.addLines({
      ...change(),
      orderId,
      lines: [priced({ name: 'Dosa' })],
    });
    await place.hear('orders.order.lines_added', orderId);
    world.wait(1);
    await cancelLine(orderId, idli.lineId, 'Took too long');
    await place.hear('orders.order.line_cancelled', orderId);
    expect(await place.kitchen.board()).toMatchObject([
      { mark: 'new', items: [{ name: 'Idli', state: 'cancelled' }, { name: 'Vada' }] },
      { mark: 'added', items: [{ name: 'Dosa' }] },
      { mark: 'cancelled', reason: 'Took too long', items: [{ name: 'Idli' }] },
    ]);
    // Cancelled where the order is, or it would stay on the bill.
    const here = { lineIds: [idli.lineId], reason: 'No' };
    expect(await place.kitchen.call('POST', `/orders/${orderId}/cancel`, here)).toMatchObject({
      status: 409,
      body: { refusal: { reason: 'not_typed_here' } },
    });
  });

  test('that is cancelled as a whole stops everything', async () => {
    const place = await world.restaurant();
    const lines = [priced({ name: 'Idli' }), priced({ name: 'Vada' })];
    const orderId = await takeOrder(lines);
    await place.hear('orders.order.accepted', orderId);
    world.orders.setStage(orderId, 'cancelled');
    await place.hear('orders.order.cancelled', orderId);
    expect(await place.kitchen.board()).toMatchObject([
      { mark: 'cancelled', reason: 'Order cancelled', items: [{}, {}] },
    ]);
  });

  test('that nobody accepted yet, or that is already handed over, is not made', async () => {
    const place = await world.restaurant();
    for (const stage of ['draft', 'waiting', 'served', 'collected', 'cancelled'] as const) {
      const orderId = await takeOrder([priced()]);
      world.orders.setStage(orderId, stage);
      await place.hear('orders.order.stage_changed', orderId);
      expect(await place.kitchen.board(), stage).toEqual([]);
    }
  });

  test('leaves the board when Orders says it was served, and a moved table has its new name', async () => {
    const place = await world.restaurant();
    const orderId = await takeOrder([priced(), priced({ course: 2, hold: true })]);
    await place.hear('orders.order.accepted', orderId);
    const read = await world.orders.calls.readOrder({ orderId });
    if (!read.ok || read.value.place === null) throw new Error('No place');
    const moved = { ...read.value, place: { ...read.value.place, name: 'T9' } };
    world.orders.answerNext('readOrder', { ok: true, value: moved });
    await place.hear('orders.order.moved', orderId);
    expect(await place.kitchen.board()).toMatchObject([{ label: 'T9' }]);

    world.orders.setStage(orderId, 'served');
    await place.hear('orders.order.stage_changed', orderId);
    expect(await place.kitchen.board()).toEqual([]);
    expect(Object.values(await place.states(orderId))).toEqual(['served', 'served']);
    const before = await place.sent(orderId);
    // Orders may answer our event with one of its own. That must end here.
    await place.hear('orders.order.stage_changed', orderId);
    expect(await place.sent(orderId)).toEqual(before);
  });

  test('put back on the board after it was served stays there when the party moves', async () => {
    const place = await world.restaurant();
    const orderId = await takeOrder([priced({ name: 'Idli' })]);
    await place.hear('orders.order.accepted', orderId);
    await place.kitchen.move('served', [await place.kitchen.item('Idli')]);
    // Orders follows, and for Orders served is the end.
    world.orders.setStage(orderId, 'served');
    await place.hear('orders.order.stage_changed', orderId);
    const { tickets } = await place.kitchen.ok('GET', '/done');
    expect((await place.kitchen.move('preparing', tickets[0].items)).status).toBe(200);

    const read = await world.orders.calls.readOrder({ orderId });
    if (!read.ok || read.value.place === null) throw new Error('No place');
    const moved = { ...read.value, place: { ...read.value.place, name: 'T9' } };
    world.orders.answerNext('readOrder', { ok: true, value: moved });
    await place.hear('orders.order.moved', orderId);
    expect(await place.kitchen.board()).toMatchObject([
      { label: 'T9', items: [{ name: 'Idli', state: 'preparing' }] },
    ]);
  });

  test('taken back by the cook: older news of "Served" clears nothing, a newer one does', async () => {
    const place = await world.restaurant();
    const orderId = await takeOrder([priced({ name: 'Idli' })]);
    await place.hear('orders.order.accepted', orderId);
    await place.kitchen.move('served', [await place.kitchen.item('Idli')]);
    const servedAt = world.clock.now;
    world.wait(1);
    const { tickets } = await place.kitchen.ok('GET', '/done');
    const move = randomUUID();
    for (let i = 0; i < 2; i++) {
      const back = await place.kitchen.move('ready', tickets[0].items, move);
      expect(back).toMatchObject({ status: 200, body: { state: 'ready' } });
      expect(back.body).not.toHaveProperty('orderClosed');
    }
    expect((await place.sent(orderId)).filter((e) => e === 'recalled')).toHaveLength(1);
    // The first news of it, after the cook took it back.
    world.orders.setStage(orderId, 'served', servedAt);
    for (let i = 0; i < 2; i++) await place.hear('orders.order.stage_changed', orderId);
    expect(await place.kitchen.board()).toMatchObject([{ items: [{ state: 'ready' }] }]);
    // Now a waiter carried it out.
    world.wait(1);
    world.orders.setStage(orderId, 'served', world.clock.now);
    await place.hear('orders.order.stage_changed', orderId);
    expect(await place.kitchen.board()).toEqual([]);
    expect((await place.sent(orderId)).filter((e) => e === 'recalled')).toHaveLength(1);
  });

  test('taken back once it is paid and closed: the cook is told', async () => {
    const place = await world.restaurant();
    const orderId = await takeOrder([priced({ name: 'Idli' })]);
    await place.hear('orders.order.accepted', orderId);
    const idli = await place.kitchen.item('Idli');
    await place.kitchen.move('served', [idli]);
    world.orders.setStage(orderId, 'served', world.clock.now);
    world.orders.markPaid(orderId);
    world.wait(1);
    const back = await place.kitchen.move('ready', [{ ...idli, state: 'served' }]);
    expect(back.body).toEqual({ state: 'ready', orderClosed: true });
    expect(await place.kitchen.board()).toHaveLength(1);
  });

  test('has the token as its name when there is no table', async () => {
    const place = await world.restaurant();
    for (const [channel, name] of [
      ['dine_in', /^A-\d+$/],
      ['parcel', /^Parcel A-\d+$/],
      ['delivery', /^Delivery A-\d+$/],
    ] as const) {
      const orderId = await takeOrder([priced()], { channel, place: null });
      await place.hear('orders.order.accepted', orderId);
      const mine = (await place.kitchen.board()).find((k) => k.orderId === orderId);
      expect(mine?.label).toMatch(name);
    }
  });

  test('is not forgotten when Orders does not answer: the event is tried again', async () => {
    const place = await world.restaurant();
    const orderId = await takeOrder([priced()]);
    world.orders.setSwitch('not_approved');
    await expect(place.hear('orders.order.accepted', orderId)).rejects.toThrow('not_available');
    world.orders.setSwitch('off'); // Lookups still answer.
    await place.hear('orders.order.accepted', orderId);
    expect(await place.kitchen.board()).toHaveLength(1);
  });

  test('arrives through the real delivery of events', async () => {
    const place = await world.restaurant();
    const orderId = await takeOrder([priced({ name: 'Idli' })]);
    const { dataDb } = world.get();
    const session = { tenantId: place.tenantId };
    const manifest = { id: 'orders', events: { sends: ordersEvents, consumes: [] } };
    await dataDb.withTenant(session, async (tx) => {
      for (const type of ['orders.order.accepted', 'orders.order.lines_added'] as const) {
        await sendEvent(tx, session, manifest, { type, recordId: orderId, changeId: orderId });
      }
    });
    const dispatcher = createEventDispatcher({
      dataDb,
      consumers: [world.consumer],
      listTenants: async () => [place.tenantId],
      consumerStates: async () => ({ kitchen: 'ready' }),
      callsFor: () => (dockId) => {
        const calls = { orders: world.orders.calls, printing: world.printing.calls };
        return calls[dockId as keyof typeof calls] as never;
      },
      logger: createLogger({ write: () => undefined }),
      sweepMs: 20,
    });
    dispatcher.start();
    try {
      await vi.waitFor(
        async () => {
          const rows = await world.superuser<{ status: string }>(
            `SELECT status FROM event_deliveries WHERE tenant_id = $1 AND status = 'done'`,
            [place.tenantId],
          );
          expect(rows).toHaveLength(2);
        },
        { timeout: 10_000 },
      );
    } finally {
      await dispatcher.stop();
    }
    expect(await place.kitchen.board()).toHaveLength(1);
  });
});

describe('what other docks may ask', () => {
  test('a line cancelled before its ticket came is not made', async () => {
    const place = await world.restaurant();
    const [late, wanted] = [line({ name: 'Late' }), line({ name: 'Wanted' })];
    const orderId = randomUUID();
    const stop = { ...change(), orderId, lineIds: [late.lineId], reason: 'No' };
    expect((await place.ask().cancelLines(stop)).ok).toBe(true);
    await place.ask().takeTicket(ticket(orderId, [late, wanted]));
    expect(await place.kitchen.board()).toMatchObject([
      { mark: 'new', items: [{ name: 'Wanted' }] },
    ]);
    expect(await place.states(orderId)).toEqual({
      [late.lineId]: 'cancelled',
      [wanted.lineId]: 'new',
    });
  });

  test('answers as the pretend kitchen does that the others are tested with', async () => {
    const place = await world.restaurant();
    const [order, other] = [randomUUID(), randomUUID()];
    const lines = [line({ course: 1 }), line({ course: 2, hold: true }), line()];
    const [first, second, third] = lines.map((l) => l.lineId);
    if (first === undefined || second === undefined || third === undefined) throw new Error();
    const taken = ticket(order, lines);
    const reason = 'No';
    const steps: ((k: KitchenCalls) => Promise<unknown>)[] = [
      (k) => k.releaseCourse({ changeId: other, orderId: order, course: 2 }),
      (k) => k.takeTicket(taken),
      (k) => k.takeTicket(taken),
      (k) => k.takeTicket({ ...taken, label: 'T5' }),
      (k) => k.takeTicket({ ...taken, changeId: order }),
      (k) => k.takeTicket({ ...taken, changeId: first, orderId: other }),
      (k) => k.cancelLines({ changeId: second, orderId: other, lineIds: [first], reason }),
      (k) => k.releaseCourse({ changeId: third, orderId: order, course: 2 }),
      (k) => k.holdCourse({ changeId: lines[0]?.lineId ?? '', orderId: order, course: 1 }),
      (k) => k.holdCourse({ changeId: order, orderId: order, course: 3 }),
      (k) => k.cancelLines({ changeId: order, orderId: order, lineIds: [third], reason }),
      (k) => k.readItemStates({ orderIds: [order, other] }),
    ];
    const pretend = fakeKitchen();
    const { tenantId, userId } = place;
    const owner = { kind: 'owner', tenantId, role: 'owner', userId } as const;
    const kitchen = place.ask({ kind: 'staff', principal: owner });
    const sorted = (answer: unknown) =>
      JSON.parse(JSON.stringify(answer), (key, value) =>
        key === 'items' || key === 'lineIds'
          ? [...value].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
          : value,
      );
    for (const [i, step] of steps.entries()) {
      const [real, fake] = [await step(kitchen), await step(pretend.calls)];
      expect(sorted(real), `step ${i}`).toEqual(sorted(fake));
    }
  });

  test('a combo goes to the station of each part and is as far as its slowest', async () => {
    const place = await world.restaurant();
    const { kitchen } = place;
    const drinks = await kitchen.station('Drinks');
    const [coffee, meals, hot] = [randomUUID(), randomUUID(), randomUUID()];
    const routes = [
      { kind: 'category', targetId: hot, stationId: drinks },
      { kind: 'item', targetId: meals, stationId: place.tenantId },
    ];
    await kitchen.ok('PUT', '/routing', { routes });
    const combo = line({
      name: 'Lunch',
      itemId: randomUUID(),
      categoryId: randomUUID(),
      amount: { unit: 'piece', count: 2 },
      note: 'Less sugar',
      choices: [{ name: 'Large', count: 1 }],
      parts: [
        { itemId: coffee, categoryId: hot, name: 'Coffee', count: 3 },
        { itemId: meals, categoryId: hot, name: 'Meals', count: 1 },
      ],
    });
    const orderId = randomUUID();
    await place.ask().takeTicket(ticket(orderId, [combo]));
    expect(await kitchen.board(`?station=${drinks}`)).toMatchObject([
      { items: [{ name: 'Coffee', quantity: 6, comboName: 'Lunch', note: 'Less sugar' }] },
    ]);
    const main = await kitchen.board(`?station=${place.tenantId}`);
    expect(main).toMatchObject([
      { items: [{ name: 'Meals', quantity: 2, choices: [{ name: 'Large', count: 1 }] }] },
    ]);
    await kitchen.move('ready', [await kitchen.item('Coffee')]);
    expect(await place.states(orderId)).toEqual({ [combo.lineId]: 'new' });
    await kitchen.move('preparing', [await kitchen.item('Meals')]);
    expect(await place.states(orderId)).toEqual({ [combo.lineId]: 'preparing' });
    expect(await place.sent(orderId)).not.toContain('ready');
    await kitchen.move('ready', [await kitchen.item('Meals')]);
    expect(await place.states(orderId)).toEqual({ [combo.lineId]: 'ready' });
    expect(await place.sent(orderId)).toContain('ready');
  });

  test('the largest order there can be is taken in good time', async () => {
    const place = await world.restaurant();
    const part = () => ({ itemId: randomUUID(), categoryId: randomUUID(), name: 'Part', count: 1 });
    const lines = Array.from({ length: 200 }, () =>
      line({ parts: Array.from({ length: 50 }, part) }),
    );
    const began = Date.now();
    expect((await place.ask().takeTicket(ticket(randomUUID(), lines))).ok).toBe(true);
    // An event handler is stopped after 5 seconds.
    expect(Date.now() - began).toBeLessThan(5_000);
    expect((await place.kitchen.board())[0]?.items).toHaveLength(10_000);
  });

  test('changes are refused while it is off, lookups are not, and roles count', async () => {
    const place = await world.restaurant();
    const orderId = randomUUID();
    const staff = (role: 'waiter' | 'kitchen'): CallerIdentity => ({
      kind: 'staff',
      principal: {
        kind: 'staff',
        tenantId: place.tenantId,
        role,
        staffId: place.people.waiter,
        name: role,
        sessionId: randomUUID(),
        device: {
          tenantId: place.tenantId,
          id: randomUUID(),
          outletId: place.outletId,
          name: 'Till',
          billSeries: 'A',
          idleLockMinutes: 15,
          kitchenScreen: false,
        },
      },
    });
    const visit = { tenantId: place.tenantId, visitId: randomUUID(), placeId: randomUUID() };
    const reasonOf = async (answer: Promise<{ ok: boolean; refusal?: { reason: string } }>) =>
      (await answer).refusal?.reason ?? 'ok';
    const take = (who: CallerIdentity, state: DockState = 'on') =>
      reasonOf(place.ask(who, state).takeTicket(ticket(orderId, [line()])));
    expect(await take(staff('waiter'))).toBe('ok');
    expect(await take(staff('kitchen'))).toBe('not_allowed');
    expect(await take({ kind: 'diner', visit })).toBe('ok');
    expect(await take({ kind: 'event' }, 'off')).toBe('not_available');
    const look = (state: DockState) =>
      reasonOf(place.ask({ kind: 'diner', visit }, state).readItemStates({ orderIds: [orderId] }));
    expect(await look('off')).toBe('ok');
    expect(await look('unapproved')).toBe('not_available');
    const hold = { ...change(), orderId, course: 1 };
    expect(await reasonOf(place.ask({ kind: 'diner', visit }).holdCourse(hold))).toBe(
      'not_allowed',
    );
  });
});

describe('Menu', () => {
  test('keeps what the kitchen marks as sold out, and can be off', async () => {
    const place = await world.restaurant();
    const cook = await place.cook();
    const targetId = randomUUID();
    const mark = () =>
      cook.call('POST', '/sold-out', { targetId, soldOut: true, markedAt: NOON.toISOString() });
    world.menu.answerNext('markSoldOut', { ok: true, value: { targetId, soldOut: true } });
    expect(await mark()).toMatchObject({ status: 200, body: { targetId, soldOut: true } });
    expect(world.menu.asked.at(-1)).toMatchObject({ call: 'markSoldOut', input: { targetId } });
    expect(await mark()).toMatchObject({ status: 409, body: { refusal: { reason: 'not_found' } } });
    await world.setSwitch(place.tenantId, 'menu', false);
    expect(await mark()).toMatchObject({
      status: 409,
      body: { refusal: { reason: 'not_available' } },
    });
    expect(await place.kitchen.ok('GET', '/routing')).toEqual({
      menu: 'not_available',
      categories: [],
    });
  });

  test('is shown with the station of each item', async () => {
    const { kitchen } = await world.restaurant();
    const before = await kitchen.ok('GET', '/routing');
    expect(before.menu).toBe('on');
    const [category] = before.categories;
    const [item] = category.items;
    expect([category.stationId, item.stationId]).toEqual([null, null]);
    const stationId = await kitchen.station('Dosa');
    const set = (to: string | null) =>
      kitchen.ok('PUT', '/routing', {
        routes: [{ kind: 'item', targetId: item.id, stationId: to }],
      });
    await set(stationId);
    expect((await kitchen.ok('GET', '/routing')).categories[0].items[0]).toEqual({
      ...item,
      stationId,
    });
    await kitchen.ok('POST', `/stations/${stationId}/archive`);
    expect((await kitchen.ok('GET', '/routing')).categories[0].items[0].stationId).toBeNull();
  });
});
