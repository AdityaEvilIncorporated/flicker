import { randomUUID } from 'node:crypto';
import { sampleTables } from '@flicker/schemas/testing';
import { describe, expect, test, vi } from 'vitest';
import { orderInput, orderLine, ordersWorld, TODAY } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = ordersWorld();

const offline = (changes: object = {}) => ({
  channel: 'parcel',
  note: null,
  place: null,
  token: { day: TODAY, letter: 'A', number: 1 },
  lines: [orderLine()],
  ...changes,
});
const held = (reason: string) => ({ reason });

async function shopWithTill(others: readonly string[] = []) {
  const shop = await world.restaurant(others);
  const till = await shop.till('waiter', 'One');
  const token = await till.token();
  return { shop, till, token };
}

describe('an order taken without internet', () => {
  test('keeps its time, token and prices, and waits for its payment', async () => {
    const { shop, till, token } = await shopWithTill(['menu']);
    const id = randomUUID();
    const madeAt = new Date('2026-12-28T05:00:00Z');
    const line = orderLine({ itemId: randomUUID(), categoryId: randomUUID(), name: 'Gone' });
    const body = offline({ token: { ...token, number: 7 }, lines: [line] });
    expect(await shop.sync('add', till.deviceId, body, { id, madeAt })).toBe('saved');
    expect(await till.read(id)).toMatchObject({
      stage: 'waiting',
      token: 'A-7',
      madeOffline: true,
      placedAt: madeAt.toISOString(),
      totalPaise: 5_000,
    });
    // With internet again, the device goes on from there.
    expect((await till.token()).number).toBe(8);

    const extra = { orderId: id, lines: [orderLine({ name: 'Bun' })] };
    for (let i = 0; i < 2; i++) {
      expect(await shop.sync('add_lines', till.deviceId, extra)).toBe('saved');
    }
    const paid = { orderId: id, amountPaise: 10_000 };
    expect(await shop.sync('mark_paid', till.deviceId, paid)).toBe('saved');
    const step = { orderId: id, stage: 'collected' };
    expect(await shop.sync('set_stage', till.deviceId, step)).toBe('saved');
    expect(await till.read(id)).toMatchObject({ stage: 'collected', markedPaid: true });
  });

  test('the same order from two devices, and once more with internet, is one order', async () => {
    const { shop, till, token } = await shopWithTill();
    const other = await shop.till('waiter', 'Two');
    const id = randomUUID();
    const body = offline({ token });
    const both = [till.deviceId, other.deviceId, till.deviceId].map((device) =>
      shop.sync('add', device, body, { id }),
    );
    expect(await Promise.all(both)).toEqual(['saved', 'saved', 'saved']);
    const typedLine = {
      lineId: body.lines[0]?.lineId,
      typed: { name: 'Tea', unitPaise: 5_000, taxClass: 'gst_5' },
      amount: { unit: 'piece', count: 1 },
      note: null,
    };
    const online = orderInput({ id, channel: 'parcel', lines: [typedLine], token });
    expect((await till.ok('/orders', online)).token).toBe('A-1');
    expect((await till.call('GET', '/orders')).body.total).toBe(1);

    // Another order with that id is not lost: a manager looks at it.
    const mistake = shop.sync('add', till.deviceId, offline({ lines: [orderLine()] }), { id });
    await expect(mistake).rejects.toMatchObject(held('id_used'));
  });

  test('a copy from another device comes first: saved the same, and a real clash still shows', async () => {
    const { shop, till, token } = await shopWithTill();
    const other = await shop.till('waiter', 'Two');
    const id = randomUUID();
    const body = offline({ token });
    expect(await shop.sync('add', other.deviceId, body, { id })).toBe('saved');
    expect(await shop.sync('add', till.deviceId, body, { id })).toBe('saved');
    expect(await till.read(id)).toMatchObject({ token: 'A-1', tokenDoubtful: false });
    expect((await till.token()).number).toBe(2);

    const clash = offline({ token });
    expect(await shop.sync('add', till.deviceId, clash)).toBe('token_twice');
    // No device was ever given this letter.
    const unknown = offline({ token: { ...token, letter: 'ZZ' } });
    expect(await shop.sync('add', till.deviceId, unknown)).toBe('token_twice');
  });

  test('two devices never give out the same token, and a clash is kept and shown', async () => {
    const { shop, till, token } = await shopWithTill();
    const other = await shop.till('waiter', 'Two');
    const letters = [token.letter, (await other.token()).letter];
    expect(new Set(letters).size).toBe(2);

    // Only a device whose data was put back from an old copy can do this.
    const [first, second] = [randomUUID(), randomUUID()];
    expect(await shop.sync('add', till.deviceId, offline({ token }), { id: first })).toBe('saved');
    expect(await shop.sync('add', till.deviceId, offline({ token }), { id: second })).toBe(
      'token_twice',
    );
    expect([await till.read(first), await till.read(second)]).toMatchObject([
      { token: 'A-1', tokenDoubtful: false },
      { token: 'A-1', tokenDoubtful: true },
    ]);
  });

  test('its table was freed: a manager decides, and it can still be saved', async () => {
    const { shop, till } = await shopWithTill(['tables']);
    const table = { tableId: sampleTables.t1, sittingId: randomUUID() };
    const seated = await till.ok('/orders', orderInput({ table }));
    const { place } = seated;
    const id = randomUUID();
    const body = offline({ channel: 'dine_in', token: null, place });
    expect(await shop.sync('add', till.deviceId, body, { id })).toBe('saved');
    expect(await till.read(id)).toMatchObject({ stage: 'accepted', kind: 'table', token: null });

    world.fakes().tables.free(table.sittingId);
    await shop.hear('tables.sitting.ended', table.sittingId);
    const late = { ...body, lines: [orderLine()] };
    const lateId = randomUUID();
    await expect(shop.sync('add', till.deviceId, late, { id: lateId })).rejects.toMatchObject(
      held('table_closed'),
    );
    expect((await till.call('GET', `/orders/${lateId}`)).status).toBe(404);
    expect(await shop.sync('add', till.deviceId, late, { id: lateId, accepted: true })).toBe(
      'saved',
    );
    const more = { orderId: id, lines: [orderLine()] };
    await expect(shop.sync('add_lines', till.deviceId, more)).rejects.toMatchObject(
      held('table_closed'),
    );
    expect(await shop.sync('add_lines', till.deviceId, more, { accepted: true })).toBe('saved');
    // It left the open orders with the party. Now there is something to pay again.
    const reopened = await till.read(id);
    expect(reopened).toMatchObject({ closedAt: null, markedPaid: false, totalPaise: 10_000 });
    expect(reopened.lines).toHaveLength(2);
    const { body: open } = await till.call('GET', '/orders');
    expect(open.orders.map((o: { orderId: string }) => o.orderId)).toContain(id);
    // The party's other order stays as it was left.
    expect((await till.read(seated.orderId)).closedAt).not.toBeNull();

    const wrongChannel = { ...body, channel: 'parcel' };
    await expect(shop.sync('add', till.deviceId, wrongChannel)).rejects.toThrow();
  });
});

describe('an order for a table, taken without internet', () => {
  const atTable = (tableId: string, sittingId: string = randomUUID()) =>
    offline({
      channel: 'dine_in',
      token: null,
      place: { kind: 'table', placeId: tableId, name: 'T1', sittingId },
      lines: [orderLine()],
    });

  test('seats the party that the device found there, once', async () => {
    const { shop, till } = await shopWithTill(['tables']);
    const sittingId = randomUUID();
    const [first, second] = [randomUUID(), randomUUID()];
    const add = (
      id: ReturnType<typeof randomUUID>,
      body: object = atTable(sampleTables.t1, sittingId),
    ) => shop.sync('add', till.deviceId, body, { id });
    const body = atTable(sampleTables.t1, sittingId);
    expect(await add(first, body)).toBe('saved');
    expect(await add(first, body)).toBe('saved');
    expect(await add(second)).toBe('saved');
    for (const id of [first, second]) {
      expect((await till.read(id)).place).toMatchObject({ placeId: sampleTables.t1, sittingId });
    }
    const there = world.fakes().tables.calls.readSitting({
      by: { kind: 'table', tableId: sampleTables.t1 },
    });
    expect(await there).toMatchObject({ value: { sitting: { sittingId } } });
  });

  test('joins the party that others seated there meanwhile, and says so', async () => {
    const { shop, till } = await shopWithTill(['tables']);
    const table = { tableId: sampleTables.t1, sittingId: randomUUID() };
    await till.ok('/orders', orderInput({ table }));
    const id = randomUUID();
    expect(await shop.sync('add', till.deviceId, atTable(sampleTables.t1), { id })).toBe(
      'table_taken',
    );
    expect((await till.read(id)).place?.sittingId).toBe(table.sittingId);
  });

  test('follows a party that moved before the message about it arrived', async () => {
    const { shop, till } = await shopWithTill(['tables']);
    const table = { tableId: sampleTables.t1, sittingId: randomUUID() };
    await till.ok('/orders', orderInput({ table }));
    world.fakes().tables.move(table.sittingId, sampleTables.t2);
    const id = randomUUID();
    const body = atTable(sampleTables.t1, table.sittingId);
    expect(await shop.sync('add', till.deviceId, body, { id })).toBe('saved');
    expect((await till.read(id)).place).toMatchObject({ placeId: sampleTables.t2, name: 'T2' });
  });

  test('waits for a manager if the party has left or the table is gone', async () => {
    const { shop, till } = await shopWithTill(['tables']);
    const table = { tableId: sampleTables.t1, sittingId: randomUUID() };
    await till.ok('/orders', orderInput({ table }));
    world.fakes().tables.free(table.sittingId);
    for (const [body, reason] of [
      [atTable(sampleTables.t1, table.sittingId), 'table_closed'],
      [atTable(randomUUID()), 'table_not_found'],
    ] as const) {
      const id = randomUUID();
      const send = (accepted: boolean) => shop.sync('add', till.deviceId, body, { id, accepted });
      await expect(send(false)).rejects.toMatchObject(held(reason));
      expect((await till.call('GET', `/orders/${id}`)).status).toBe(404);
      expect(await send(true)).toBe('saved');
      expect((await till.read(id)).place?.name).toBe('T1');
    }
  });
});

describe('money and steps saved without internet', () => {
  test('money that was taken is always kept, and what is odd about it is shown', async () => {
    const { shop, till } = await shopWithTill();
    const order = await till.take();
    const pay = (orderId: string, amountPaise: number, id = randomUUID()) =>
      shop.sync('mark_paid', till.deviceId, { orderId, amountPaise }, { id });
    const id = randomUUID();
    expect(await pay(order.orderId, 4_000, id)).toBe('other_amount');
    expect(await pay(order.orderId, 4_000, id)).toBe('saved');
    await expect(pay(order.orderId, 3_000, id)).rejects.toMatchObject(held('id_used'));
    expect(await till.read(order.orderId)).toMatchObject({
      markedPaid: false,
      markedPaidPaise: 4_000,
      stage: 'waiting',
    });
    expect(await pay(order.orderId, 1_000)).toBe('saved');
    expect(await till.read(order.orderId)).toMatchObject({ markedPaid: true, stage: 'accepted' });
    expect(await pay(order.orderId, 5_000)).toBe('paid_twice');
    expect((await till.read(order.orderId)).markedPaidPaise).toBe(10_000);

    const gone = await till.take();
    await till.ok(`/orders/${gone.orderId}/cancel`, { reason: 'Left' });
    expect(await pay(gone.orderId, 5_000)).toBe('paid_cancelled');
    expect((await till.read(gone.orderId)).stage).toBe('cancelled');
  });

  test('pay-first order moves to accepted when cancellation or placement leaves it paid', async () => {
    const { shop, till } = await shopWithTill();
    const pay = (orderId: string, amountPaise: number, id = randomUUID()) =>
      shop.sync('mark_paid', till.deviceId, { orderId, amountPaise }, { id });

    // Waiting with partial payment, then remaining balance is cancelled.
    const two = await till.take({
      lines: [
        {
          lineId: randomUUID(),
          typed: { name: 'Tea', unitPaise: 5_000, taxClass: 'gst_5' },
          amount: { unit: 'piece', count: 1 },
          note: null,
        },
        {
          lineId: randomUUID(),
          typed: { name: 'Bun', unitPaise: 2_500, taxClass: 'gst_5' },
          amount: { unit: 'piece', count: 1 },
          note: null,
        },
      ],
      totalPaise: 7_500,
    });
    expect(await pay(two.orderId, 5_000)).toBe('other_amount');
    expect((await till.read(two.orderId)).stage).toBe('waiting');
    const cancelled = await till.ok(`/orders/${two.orderId}/lines/${two.lines[1]?.lineId}/cancel`, {
      reason: 'Sold out',
    });
    expect(cancelled).toMatchObject({ stage: 'accepted', markedPaid: true, totalPaise: 5_000 });
    expect(await shop.events(two.orderId)).toEqual(['marked_paid', 'accepted']);
    expect((await till.step(cancelled, 'collected')).stage).toBe('collected');

    // Draft paid offline stays quiet until placed, then goes straight to accepted.
    const held = await till.ok('/orders', orderInput({ draft: true }));
    expect(await pay(held.orderId, 5_000)).toBe('saved');
    expect(await till.read(held.orderId)).toMatchObject({ stage: 'draft', markedPaid: true });
    expect(await shop.events(held.orderId)).toEqual([]);
    const placed = await till.ok(`/orders/${held.orderId}/place`, { token: await till.token() });
    expect(placed).toMatchObject({ stage: 'accepted', markedPaid: true });
    expect(await shop.events(held.orderId)).toEqual(['marked_paid', 'accepted']);
    expect((await till.step(placed, 'collected')).stage).toBe('collected');

    // Cancelling a draft with a partial offline payment emits no marked_paid event.
    const abandoned = await till.ok('/orders', orderInput({ draft: true }));
    expect(await pay(abandoned.orderId, 2_000)).toBe('other_amount');
    await till.ok(`/orders/${abandoned.orderId}/cancel`, { reason: 'Changed mind' });
    expect(await shop.events(abandoned.orderId)).toEqual([]);
  });

  test('an order of which all is cancelled is not told to be paid', async () => {
    const { shop, till } = await shopWithTill();
    const order = await till.take();
    const pay = { orderId: order.orderId, amountPaise: 4_000 };
    expect(await shop.sync('mark_paid', till.deviceId, pay)).toBe('other_amount');
    await till.ok(`/orders/${order.orderId}/cancel`, { reason: 'Left' });
    expect(await shop.sync('mark_paid', till.deviceId, pay)).toBe('paid_twice');
    expect(await shop.events(order.orderId)).toEqual([]);
  });

  test('the same table order from two devices is one order, also after the party moved', async () => {
    const { shop, till } = await shopWithTill(['tables']);
    const other = await shop.till('waiter', 'Two');
    const table = { tableId: sampleTables.t1, sittingId: randomUUID() };
    const { place } = await till.ok('/orders', orderInput({ table }));
    const id = randomUUID();
    const body = offline({ channel: 'dine_in', token: null, place });
    expect(await shop.sync('add', till.deviceId, body, { id })).toBe('saved');
    world.fakes().tables.move(table.sittingId, sampleTables.t2);
    await shop.hear('tables.sitting.moved', table.sittingId);
    expect(await shop.sync('add', other.deviceId, body, { id })).toBe('saved');
    expect((await till.call('GET', '/orders')).body.total).toBe(2);
  });

  test('online balance retry after partial offline payment replays only with matching total', async () => {
    const { shop, till } = await shopWithTill();
    const order = await till.take();
    expect(
      await shop.sync('mark_paid', till.deviceId, { orderId: order.orderId, amountPaise: 4_000 }),
    ).toBe('other_amount');
    const changeId = randomUUID();
    const paid = await till.ok(`/orders/${order.orderId}/paid`, { totalPaise: 5_000 }, changeId);
    expect(paid).toMatchObject({ stage: 'accepted', markedPaid: true, markedPaidPaise: 5_000 });
    const replay = await till.call(
      'POST',
      `/orders/${order.orderId}/paid`,
      { totalPaise: 5_000 },
      changeId,
    );
    expect(replay.status).toBe(200);
    expect(replay.headers.get('x-idempotent-replay')).toBe('true');
    expect(
      (await till.refused(`/orders/${order.orderId}/paid`, { totalPaise: 6_000 }, changeId)).reason,
    ).toBe('id_used');
  });

  test('a step whose answer was lost is not done again after someone went back', async () => {
    const { shop, till } = await shopWithTill();
    const order = await till.take();
    await till.pay(order);
    const path = `/orders/${order.orderId}/stage`;
    const { orderId } = order;
    const late = (id: ReturnType<typeof randomUUID>, stage: string) =>
      shop.sync('set_stage', till.deviceId, { orderId, stage }, { id });
    const stages = async () =>
      ((await till.call('GET', `/orders/${orderId}`)).body.stages as { stage: string }[]).map(
        (s) => s.stage,
      );
    // The second tap found it ready already. It is remembered too, and shown once.
    const [first, second] = [randomUUID(), randomUUID()];
    for (const id of [first, second]) await till.ok(path, { stage: 'ready' }, id);
    await till.step(order, 'preparing');
    for (const id of [first, second]) {
      expect(await late(id, 'ready')).toBe('saved');
      expect((await till.read(orderId)).stage).toBe('preparing');
    }
    expect(await stages()).toEqual(['waiting', 'accepted', 'ready', 'preparing']);
    await expect(late(first, 'collected')).rejects.toMatchObject(held('id_used'));
    // Handed over meanwhile: nothing for a manager to decide.
    await till.step(order, 'collected');
    expect(await late(first, 'ready')).toBe('saved');
    expect((await till.read(orderId)).stage).toBe('collected');
  });

  test('what no longer fits is held for a manager', async () => {
    const { shop, till } = await shopWithTill();
    const order = await till.take();
    const step = (orderId: string, stage: string) =>
      shop.sync('set_stage', till.deviceId, { orderId, stage });
    await expect(step(order.orderId, 'collected')).rejects.toMatchObject(held('wrong_step'));
    await till.pay(order);
    expect(await step(order.orderId, 'collected')).toBe('saved');
    expect(await step(order.orderId, 'collected')).toBe('saved');
    await expect(step(order.orderId, 'ready')).rejects.toMatchObject(held('wrong_step'));
    // It arrived before its order did.
    await expect(step(randomUUID(), 'ready')).rejects.toMatchObject(held('missing_record'));
    const late = { orderId: order.orderId, lines: [orderLine()] };
    await expect(shop.sync('add_lines', till.deviceId, late)).rejects.toMatchObject(
      held('order_closed'),
    );
  });
});
