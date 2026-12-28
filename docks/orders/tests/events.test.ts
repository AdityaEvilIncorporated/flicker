import { randomUUID } from 'node:crypto';
import { toTicketLine } from '@flicker/schemas';
import { sampleTables } from '@flicker/schemas/testing';
import { describe, expect, test, vi } from 'vitest';
import { orderInput, orderLine, ordersWorld, typed } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = ordersWorld();

const at = (tableId: string, changes: object = {}) =>
  orderInput({ table: { tableId, sittingId: randomUUID() }, ...changes });

async function seated(tables = [sampleTables.t1 as string]) {
  const shop = await world.restaurant(['tables', 'kitchen']);
  const till = await shop.till();
  const orders = [];
  for (const table of tables) orders.push(await till.ok('/orders', at(table)));
  const sittingIds = orders.map((o) => o.place?.sittingId ?? '');
  const [order] = orders;
  if (order === undefined) throw new Error('No order');
  return { shop, till, order, orders, sittingIds, sittingId: sittingIds[0] ?? '' };
}

describe('the party', () => {
  test('moves, and all its open orders move along, once', async () => {
    const { shop, till, order, sittingId } = await seated();
    const second = await till.ok('/orders', at(sampleTables.t1));
    world.fakes().tables.move(sittingId, sampleTables.t2);
    for (let i = 0; i < 2; i++) await shop.hear('tables.sitting.moved', sittingId);
    for (const { orderId } of [order, second]) {
      expect((await till.read(orderId)).place).toMatchObject({
        placeId: sampleTables.t2,
        name: 'T2',
        sittingId,
      });
      expect((await shop.events(orderId)).filter((e) => e === 'moved')).toHaveLength(1);
    }
  });

  test('joins another, and its orders now belong there', async () => {
    const { shop, till, orders, sittingIds } = await seated([sampleTables.t1, sampleTables.t2]);
    const [from = '', into = ''] = sittingIds;
    world.fakes().tables.merge(from, into);
    await shop.hear('tables.sitting.merged', from);
    const open = await shop.ask().listOpenOrders({ sittingIds: [into] });
    expect(open.ok && open.value.orders.map((o) => o.orderId)).toEqual(
      orders.map((o) => o.orderId),
    );
    expect((await till.read(orders[0]?.orderId ?? '')).place).toMatchObject({
      name: 'T2',
      sittingId: into,
    });
  });

  test('leaves: nothing can be added, and what was open is no longer listed', async () => {
    const { shop, till, order, sittingId } = await seated();
    const held = await till.ok('/orders', at(sampleTables.t1, { draft: true }));
    world.fakes().tables.free(sittingId);
    for (let i = 0; i < 2; i++) await shop.hear('tables.sitting.ended', sittingId);
    for (const { orderId, stage } of [order, held]) {
      // It keeps its stage and is not made to look paid.
      expect(await till.read(orderId)).toMatchObject({
        stage,
        markedPaid: false,
        closedAt: expect.any(String),
      });
    }
    expect((await till.call('GET', '/orders')).body.total).toBe(0);
  });

  test('joins another that leaves, and the messages come in the wrong order', async () => {
    const { shop, till, orders, sittingIds } = await seated([sampleTables.t1, sampleTables.t2]);
    const [from = '', into = ''] = sittingIds;
    const { tables } = world.fakes();
    tables.merge(from, into);
    tables.free(into);
    await shop.hear('tables.sitting.ended', into);
    await shop.hear('tables.sitting.merged', from);
    for (const { orderId } of orders) {
      expect((await till.read(orderId)).closedAt).not.toBeNull();
    }
    // An order from a device that never heard of any of it waits for a manager.
    const place = orders[0]?.place;
    await expect(
      shop.sync('add', till.deviceId, {
        channel: 'dine_in',
        note: null,
        token: null,
        place,
        lines: [orderLine()],
      }),
    ).rejects.toMatchObject({ reason: 'table_closed' });
  });

  test('a visit at a spot of QR ordering ends in the same way, without Tables', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const place = {
      kind: 'spot' as const,
      placeId: randomUUID(),
      name: 'Room 12',
      sittingId: randomUUID(),
    };
    const input = {
      changeId: randomUUID(),
      orderId: randomUUID(),
      channel: 'dine_in' as const,
      place,
      note: null,
      lines: [orderLine()],
    };
    expect(await shop.ask().takeOrder(input)).toMatchObject({ ok: true, value: { token: null } });
    await shop.hear('qr.sitting.ended', place.sittingId);
    const { orderId } = input;
    expect((await till.read(orderId)).closedAt).not.toBeNull();
    const more = { changeId: randomUUID(), orderId, lines: [orderLine()] };
    expect(await shop.ask().addLines(more)).toEqual({
      ok: false,
      refusal: { reason: 'table_closed' },
    });
    expect(world.fakes().tables.asked).toEqual([]);
  });

  test('a sitting nobody here knows changes nothing', async () => {
    const { shop, till, order } = await seated();
    for (const type of ['moved', 'merged', 'ended']) {
      await shop.hear(`tables.sitting.${type}`, randomUUID());
    }
    expect(await till.read(order.orderId)).toEqual(order);
  });
});

describe('the kitchen', () => {
  test('the order goes as far as its lines are, and a cook can go back', async () => {
    const { shop, till, order } = await seated();
    const { orderId } = order;
    const more = await till.add(order, [typed('Bun', 2_500, { course: 1, hold: true })], 2_500);
    const { kitchen } = world.fakes();
    await kitchen.calls.takeTicket({
      changeId: randomUUID(),
      ticketId: randomUUID(),
      orderId,
      label: 'T1',
      note: null,
      lines: more.lines.map((l) => toTicketLine(l)),
    });
    const [tea = '', bun = ''] = more.lines.map((l) => l.lineId);
    const after = async (lineId: string, state: 'preparing' | 'ready' | 'served') => {
      kitchen.setState(lineId, state);
      await shop.hear('kitchen.order.items_changed', orderId);
      return (await till.read(orderId)).stage;
    };
    await shop.hear('kitchen.order.items_changed', orderId);
    expect((await till.read(orderId)).stage).toBe('accepted');
    expect(await after(tea, 'preparing')).toBe('preparing');
    expect(await after(tea, 'ready')).toBe('preparing');
    expect(await after(bun, 'ready')).toBe('ready');
    expect(await after(bun, 'preparing')).toBe('preparing');
    expect(await after(bun, 'served')).toBe('ready');
    expect(await after(tea, 'served')).toBe('served');
    // Late, and told twice.
    kitchen.setState(tea, 'preparing');
    for (const type of ['ready', 'items_changed'])
      await shop.hear(`kitchen.order.${type}`, orderId);
    expect((await till.read(orderId)).stage).toBe('served');
  });

  test('orders of QR ordering that are not kept here are left alone', async () => {
    const { shop } = await seated();
    await shop.hear('kitchen.order.ready', randomUUID());
    expect(world.fakes().kitchen.asked).toEqual([]);
  });
});
