import { randomUUID } from 'node:crypto';
import { sample, sampleTables } from '@flicker/schemas/testing';
import { expect, test, vi } from 'vitest';
import { chosen, orderInput, ordersWorld } from './world';

/**
 * The old app's acceptance tests for orders, on these routes, with the same results (D-018). What
 * belongs to other docks now is tested there: ticket numbers and cancel tickets in Kitchen, free and
 * occupied tables in Tables. The waiter's screen and work without internet are in the browser tests
 * `apps/web/e2e/docks/orders.spec.ts`, `offline-orders.spec.ts` and `offline-orders-two.spec.ts`.
 */
vi.setConfig({ testTimeout: 30_000 });
const world = ordersWorld();

const at = (tableId: string, lines: object[], totalPaise: number) =>
  orderInput({ table: { tableId, sittingId: randomUUID() }, lines, totalPaise });
/** Paneer Tikka is sold by the kilogram on the pretend menu. */
const PANEER = 90_000;

async function restaurant() {
  const shop = await world.restaurant(['menu', 'tables']);
  return { shop, waiter: await shop.till('waiter') };
}

test('a waiter orders 2 portions with a note, and only new items are sent the next time', async () => {
  const { shop, waiter } = await restaurant();
  const portions = { unit: 'gram' as const, grams: 500 };
  const tikka = chosen(sample.tikka, { amount: portions, note: 'less spicy' });
  const order = await waiter.ok('/orders', at(sampleTables.t1, [tikka], PANEER / 2));
  // The table is taken from now on.
  const { tables } = world.fakes();
  const floor = await tables.calls.listTables({});
  expect(floor.ok && floor.value.tables[0]?.sittingId).toBe(order.place?.sittingId);
  // Told to the kitchen, which reads what it needs.
  expect(await shop.events(order.orderId)).toEqual(['accepted']);
  const read = async () => {
    const answer = await shop.ask().readOrder({ orderId: order.orderId });
    if (!answer.ok) throw new Error('No such order');
    return answer.value.lines;
  };
  expect(await read()).toMatchObject([
    { name: 'Paneer Tikka', amount: portions, note: 'less spicy' },
  ]);

  const coffee = chosen(sample.coffee, { variantId: sample.coffeeLarge });
  await waiter.add(order, [coffee], 5_000);
  expect(await shop.events(order.orderId)).toEqual(['accepted', 'lines_added']);
  expect((await read()).map((l) => l.lineId)).toEqual([tikka.lineId, coffee.lineId]);

  // Nothing new to send.
  const none = await waiter.call('POST', `/orders/${order.orderId}/lines`, {
    lines: [],
    totalPaise: 0,
  });
  expect(none.status).toBe(400);
  const again = await waiter.call('POST', `/orders/${order.orderId}/lines`, {
    lines: [coffee],
    totalPaise: 5_000,
  });
  expect(again.headers.get('x-idempotent-replay')).toBe('true');
  expect(await shop.events(order.orderId)).toEqual(['accepted', 'lines_added']);
});

test('item errors: sold out and a missing size, and the table stays free', async () => {
  const { waiter } = await restaurant();
  world.fakes().menu.edit(sample.dosa, { soldOut: true });
  for (const [line, problem] of [
    [chosen(sample.dosa), 'sold_out'],
    [chosen(sample.coffee), 'bad_choice'],
  ] as const) {
    const refusal = await waiter.refused('/orders', at(sampleTables.t1, [line], 12_000));
    expect(refusal).toMatchObject({
      reason: 'items_refused',
      problems: [{ lineId: line.lineId, problem }],
    });
  }
  expect((await waiter.call('GET', '/orders')).body.total).toBe(0);
});

test('cancelling a sent item needs a reason, and leaves nothing open at an emptied table', async () => {
  const { shop, waiter } = await restaurant();
  const order = await waiter.ok('/orders', at(sampleTables.t1, [chosen(sample.dosa)], 12_000));
  const [line] = order.lines;
  if (line === undefined) throw new Error('No line');
  const path = `/orders/${order.orderId}/lines/${line.lineId}/cancel`;
  expect((await waiter.call('POST', path, {})).status).toBe(400);
  const reason = 'Customer changed mind';
  // New: a manager's PIN as well, once the kitchen has it.
  expect((await waiter.refused(path, { reason })).reason).toBe('needs_approval');
  const approvalId = await shop.approve(waiter, line.lineId, line.linePaise);
  const done = await waiter.ok(path, { reason, approvalId });
  expect(done.lines[0]?.cancelled?.reason).toBe(reason);
  expect(await shop.events(order.orderId)).toContain('line_cancelled');
  const sittingIds = [order.place?.sittingId ?? ''];
  expect(await shop.ask().listOpenOrders({ sittingIds })).toEqual({
    ok: true,
    value: { orders: [] },
  });
});

test('move and merge: the orders go with the party', async () => {
  const { shop, waiter } = await restaurant();
  const { tables } = world.fakes();
  const first = await waiter.ok('/orders', at(sampleTables.t1, [chosen(sample.dosa)], 12_000));
  const party = first.place?.sittingId ?? '';
  tables.move(party, sampleTables.t2);
  await shop.hear('tables.sitting.moved', party);
  expect((await waiter.read(first.orderId)).place?.name).toBe('T2');

  // T1 is free again, so another party sits there, and then joins the first.
  const coffee = chosen(sample.coffee, { variantId: sample.coffeeLarge });
  const second = await waiter.ok('/orders', at(sampleTables.t1, [coffee], 5_000));
  const joining = second.place?.sittingId ?? '';
  expect(joining).not.toBe(party);
  tables.merge(joining, party);
  await shop.hear('tables.sitting.merged', joining);
  const open = await shop.ask().listOpenOrders({ sittingIds: [party] });
  const names = open.ok ? open.value.orders.flatMap((o) => o.lines.map((l) => l.name)) : [];
  expect(names).toEqual(['Masala Dosa', 'Filter Coffee']);
});
