import { randomUUID } from 'node:crypto';
import { sample, sampleTables } from '@flicker/schemas/testing';
import { expect, test, vi } from 'vitest';
import { chosen, orderInput, orderLine, ordersWorld, typed } from './world';

/** Dishes that staff add here to an order that came by QR wait for its guests (T-086). */
vi.setConfig({ testTimeout: 30_000 });
const world = ordersWorld();

type Id = ReturnType<typeof randomUUID>;

/** An order at a table. By QR, unless it says otherwise: QR ordering then knows it. */
async function atTable({ byQr = true, others = ['tables', 'qr'] as string[], start = {} } = {}) {
  const shop = await world.restaurant(others);
  const till = await shop.till('waiter');
  const table = { tableId: sampleTables.t1, sittingId: randomUUID() };
  const order = await till.ok('/orders', orderInput({ table, ...start }));
  const { questions } = world.fakes().qr;
  if (byQr) questions.set(order.orderId, []);
  /** What the guests or staff said to the last question. */
  const answer = (status: 'agreed' | 'declined') => {
    const last = questions.get(order.orderId)?.at(-1);
    if (last === undefined) throw new Error('Nothing was asked');
    questions.set(order.orderId, [{ ...last, status }]);
    return last;
  };
  return { shop, till, table, order, answer, asked: () => questions.get(order.orderId) ?? [] };
}

test('a dish waits: not on the order, its total or in the kitchen until they agree', async () => {
  const { shop, till, order, answer, asked } = await atTable();
  expect((await till.read(order.orderId)).guests).toEqual({
    asks: true,
    waiting: [],
    declined: null,
  });
  const line = typed('Vada', 5_000, { course: 2, hold: true });
  const id = randomUUID();
  const before = await shop.events(order.orderId);
  for (let i = 0; i < 2; i++) {
    const answered = await till.add(order, [line], 5_000, id);
    expect(answered).toMatchObject({ totalPaise: 5_000, stage: 'accepted' });
    expect(answered.lines).toHaveLength(1);
    expect(answered.guests?.waiting).toMatchObject([
      { changeId: id, totalPaise: 5_000, lines: [{ name: 'Vada', course: 2, hold: true }] },
    ]);
  }
  expect(asked()).toHaveLength(1);
  expect(await shop.events(order.orderId)).toEqual(before);
  const { body } = await till.call('GET', '/orders');
  expect(body.orders[0].guests.waiting).toHaveLength(1);

  // The yes comes from QR ordering, with the same lines and the same id.
  const { lines } = answer('agreed');
  const given = await shop
    .ask({ kind: 'event' })
    .addLines({ changeId: id, orderId: order.orderId, lines });
  expect(given.ok).toBe(true);
  const now = await till.read(order.orderId);
  expect(now).toMatchObject({ totalPaise: 10_000, guests: { waiting: [], declined: null } });
  expect(now.lines.at(-1)).toMatchObject({ name: 'Vada', course: 2, hold: true });
  expect(await shop.events(order.orderId)).toEqual([...before, 'lines_added']);
  // A late copy of what the waiter sent changes nothing.
  expect((await till.add(order, [line], 5_000, id)).lines).toHaveLength(2);
  expect(asked()).toHaveLength(1);
});

test('a no is shown, a late copy does not ask again, and an id is for one change', async () => {
  const { till, order, answer, asked } = await atTable();
  const line = typed('Vada');
  const id = randomUUID();
  await till.add(order, [line], 5_000, id);
  answer('declined');
  const after = await till.add(order, [line], 5_000, id);
  expect(after.guests).toMatchObject({ waiting: [], declined: { changeId: id } });
  expect(after.totalPaise).toBe(5_000);
  expect(asked()).toHaveLength(1);

  const path = `/orders/${order.orderId}/lines`;
  const other = { lines: [typed('Tea')], totalPaise: 5_000 };
  expect(await till.refused(path, other, id)).toMatchObject({ reason: 'id_used' });
  const changed = {
    lines: [{ ...line, typed: { ...line.typed, name: 'Bun' } }],
    totalPaise: 5_000,
  };
  expect(await till.refused(path, changed)).toMatchObject({ reason: 'id_used' });
  const partly = { lines: [line, typed('Tea')], totalPaise: 10_000 };
  expect(await till.refused(path, partly)).toMatchObject({ reason: 'id_used' });
});

test('sizes and extras go along, so that Menu can be asked again', async () => {
  const { till, order } = await atTable({
    others: ['tables', 'qr', 'menu'],
    start: { lines: [chosen(sample.dosa)], totalPaise: 12_000 },
  });
  const choices = [{ choiceId: sample.cheese, count: 1 }];
  const dosa = chosen(sample.dosa, { choices });
  await till.add(order, [dosa], 15_000);
  const { asked } = world.fakes().qr;
  expect(asked.filter((a) => a.call === 'askGuests').map((a) => a.input)).toMatchObject([
    { lines: [{ linePaise: 15_000 }], picked: [{ lineId: dosa.lineId, variantId: null, choices }] },
  ]);
  // A price that is not the menu's asks nobody.
  const path = `/orders/${order.orderId}/lines`;
  const wrong = { lines: [chosen(sample.dosa)], totalPaise: 1 };
  expect(await till.refused(path, wrong)).toMatchObject({ reason: 'total_changed' });
});

test.each([
  ['did not come by QR', { byQr: false }, 'on'],
  ['came by QR, with QR ordering off', {}, 'off'],
  ['came by QR, with QR ordering not there', {}, 'not_approved'],
] as const)('an order that %s takes a dish at once', async (_, how, state) => {
  const { shop, till, order } = await atTable({
    ...how,
    others: state === 'on' ? ['tables', 'qr'] : ['tables'],
  });
  if (state === 'off') await shop.turn('qr', false);
  const now = await till.add(order, [typed('Vada')], 5_000);
  expect(now).toMatchObject({ totalPaise: 10_000 });
  expect(now.guests?.waiting ?? []).toEqual([]);
  expect(now.guests?.asks ?? false).toBe(false);
  expect(await shop.events(order.orderId)).toContain('lines_added');
});

test('a paid or finished order asks nobody', async () => {
  const { shop, till, order, asked } = await atTable();
  const owner = atTableOwner(order.orderId, till);
  const path = `/orders/${order.orderId}/lines`;
  const more = { lines: [typed('Vada')], totalPaise: 5_000 };
  await owner.pay();
  expect(await till.refused(path, more)).toMatchObject({ reason: 'order_paid' });
  // The screens say so before a dish is picked.
  expect(await till.read(order.orderId)).toMatchObject({
    markedPaid: true,
    guests: { asks: true },
  });
  expect((await shop.orders.call('GET', '/orders')).body.orders[0].guests).toMatchObject({
    asks: true,
  });
  await till.step(order, 'served');
  expect(await till.refused(path, more)).toMatchObject({ reason: 'order_closed' });
  expect(asked()).toEqual([]);
});

test('what already waits counts towards a full order', async () => {
  const { till, order } = await atTable();
  const many = (n: number) => Array.from({ length: n }, () => typed('Vada'));
  for (let i = 0; i < 3; i++) await till.add(order, many(60), 300_000);
  const more = { lines: many(60), totalPaise: 300_000 };
  expect(await till.refused(`/orders/${order.orderId}/lines`, more)).toMatchObject({
    reason: 'order_full',
  });
});

/** A waiter may not take money, so the mark is made without internet by a manager's record. */
function atTableOwner(orderId: string, till: { deviceId: string }) {
  return {
    pay: () =>
      world.superuser(
        `INSERT INTO dk_orders_paid_marks (tenant_id, id, order_id, amount_paise, device_id, marked_at)
         SELECT tenant_id, gen_random_uuid(), id, 5000, $2, now() FROM dk_orders_orders WHERE id = $1`,
        [orderId, till.deviceId],
      ),
  };
}

test('with QR ordering off, a paid order takes a dish as any other does', async () => {
  const { shop, till, order } = await atTable({ others: ['tables'] });
  await shop.turn('qr', false);
  await atTableOwner(order.orderId, till).pay();
  const now = await till.add(order, [typed('Vada')], 5_000);
  expect(now).toMatchObject({ totalPaise: 10_000, markedPaid: false, markedPaidPaise: 5_000 });
});

test.each([true, false])(
  'added without internet to a paid order: a manager can accept it (by QR: %s)',
  async (byQr) => {
    const { shop, till, order, asked } = await atTable({ byQr });
    await atTableOwner(order.orderId, till).pay();
    const id = randomUUID();
    const body = { orderId: order.orderId, lines: [orderLine({ name: 'Vada' })] };
    if (byQr) {
      await expect(shop.sync('add_lines', till.deviceId, body, { id })).rejects.toMatchObject({
        reason: 'order_paid',
      });
      expect((await till.read(order.orderId)).lines).toHaveLength(1);
    }
    for (let i = 0; i < 2; i++) {
      expect(await shop.sync('add_lines', till.deviceId, body, { id, accepted: true })).toBe(
        'saved',
      );
    }
    const now = await till.read(order.orderId);
    expect(now).toMatchObject({ totalPaise: 10_000, markedPaid: false, markedPaidPaise: 5_000 });
    expect(now.lines).toHaveLength(2);
    expect(await shop.events(order.orderId)).toContain('lines_added');
    // Staff see it to take the rest, and nobody asked the guests.
    const { body: list } = await till.call('GET', '/orders');
    expect(list.orders.map((o: { orderId: string }) => o.orderId)).toEqual([order.orderId]);
    expect(asked()).toEqual([]);
  },
);

test('accepted for another reason, the guests of an unpaid order are still asked', async () => {
  const { shop, till, order, asked } = await atTable();
  const body = { orderId: order.orderId, lines: [orderLine({ name: 'Vada' })], guestsDecide: true };
  expect(await shop.sync('add_lines', till.deviceId, body, { accepted: true })).toBe('saved');
  expect(asked()).toHaveLength(1);
  expect((await till.read(order.orderId)).totalPaise).toBe(5_000);
});

test('added without internet it waits too, and arrives once', async () => {
  const { shop, till, order, answer, asked } = await atTable();
  const body = { orderId: order.orderId, lines: [orderLine({ name: 'Vada' })], guestsDecide: true };
  const id: Id = randomUUID();
  // Its own copy, one from another device under another id, and two at once.
  const other = await shop.till('waiter', 'Two');
  const copies = [
    shop.sync('add_lines', till.deviceId, body, { id }),
    shop.sync('add_lines', till.deviceId, body, { id }),
    shop.sync('add_lines', other.deviceId, body),
  ];
  expect(await Promise.all(copies)).toEqual(['saved', 'saved', 'saved']);
  expect(asked()).toHaveLength(1);
  expect((await till.read(order.orderId)).totalPaise).toBe(5_000);

  // A second one, added before anyone answered, is not lost and not held.
  const second = { ...body, lines: [orderLine({ name: 'Bun' })] };
  expect(await shop.sync('add_lines', till.deviceId, second)).toBe('saved');
  const { guests } = await till.read(order.orderId);
  expect(guests?.waiting.map((q) => q.lines[0]?.name)).toEqual(['Vada', 'Bun']);

  answer('declined');
  expect(await shop.sync('add_lines', till.deviceId, second)).toBe('saved');
  expect((await till.read(order.orderId)).lines).toHaveLength(1);
});

test('guests who left cannot answer: a manager decides, as for any order', async () => {
  const { shop, till, table, order, asked } = await atTable();
  world.fakes().tables.free(table.sittingId);
  const late = { orderId: order.orderId, lines: [orderLine()], guestsDecide: true };
  await expect(shop.sync('add_lines', till.deviceId, late)).rejects.toMatchObject({
    reason: 'table_closed',
  });
  expect(await shop.sync('add_lines', till.deviceId, late, { accepted: true })).toBe('saved');
  expect((await till.read(order.orderId)).lines).toHaveLength(2);
  expect(asked()).toEqual([]);
});

test('another restaurant can neither add to it nor see what waits', async () => {
  const { till, order, asked } = await atTable();
  await till.add(order, [typed('Vada')], 5_000);
  const stranger = await (await world.restaurant(['tables', 'qr'])).till('waiter');
  const path = `/orders/${order.orderId}`;
  const more = { lines: [typed('Tea')], totalPaise: 5_000 };
  expect(await stranger.refused(`${path}/lines`, more)).toEqual({ reason: 'not_found' });
  expect((await stranger.call('GET', path)).status).toBe(404);
  expect(asked()).toHaveLength(1);
});
