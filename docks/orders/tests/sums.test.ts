import type { CallerIdentity } from '@flicker/dock-sdk';
import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { orderLine, ordersWorld, typed } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = ordersWorld();
const MONDAY = { fromDay: '2026-12-28', toDay: '2026-12-28' };
const BOTH = { ...MONDAY, toDay: '2026-12-29' };
const at = (time: string) => new Date(`${time}+05:30`);

type Shop = Awaited<ReturnType<typeof world.restaurant>>;
const as = (shop: Shop, role: 'manager' | 'waiter'): CallerIdentity => ({
  kind: 'staff',
  principal: {
    ...{ kind: 'staff', tenantId: shop.tenantId, role, staffId: shop.people[role], name: role },
    sessionId: randomUUID(),
    device: {
      ...{ tenantId: shop.tenantId, id: randomUUID(), outletId: shop.outletId, name: 'Till' },
      ...{ billSeries: 'A', idleLockMinutes: 15, kitchenScreen: false },
    },
  },
});

/** What Orders answers to Reports, which asks for everything of these days. */
async function asked(shop: Shop, span = BOTH) {
  const ask = shop.ask();
  const answers = [
    await ask.sumOrderDays(span),
    await ask.sumOrderItems(span),
    await ask.sumOrderHours(span),
    await ask.listCancelledItems({ span, after: null, limit: 50 }),
  ] as const;
  const [days, items, hours, cancelled] = answers;
  if (!days.ok || !items.ok || !hours.ok || !cancelled.ok) throw new Error('Refused');
  return {
    days: days.value.rows,
    items: items.value.items,
    hours: hours.value.hours,
    cancelled: cancelled.value,
  };
}

test('orders are added up by day, channel, dish and hour, without what was cancelled', async () => {
  const shop = await world.restaurant();
  const till = await shop.till('manager');
  const take = async (order: object) => till.pay(await till.take(order));
  // Half an hour either side of midnight in India, which is one day in UTC.
  world.clock.now = at('2026-12-28T23:30:00');
  const rice = { amount: { unit: 'gram', grams: 500 } };
  await take({ lines: [typed('Tea'), typed('Rice', 8_000, rice)], totalPaise: 9_000 });
  const parcel = { channel: 'parcel', lines: [typed('Tea'), typed('Cake', 9_000)] };
  const second = await take({ ...parcel, totalPaise: 14_000 });
  const cake = second.lines.find((l) => l.name === 'Cake');
  await till.ok(`/orders/${second.orderId}/lines/${cake?.lineId}/cancel`, {
    ...{ reason: 'Fell down', approvalId: null },
  });
  const third = await take({ lines: [typed('Soup', 7_000)], totalPaise: 7_000 });
  world.clock.now = at('2026-12-29T00:30:00');
  await till.ok(`/orders/${third.orderId}/cancel`, {
    ...{ reason: 'Guest left', approvalId: null },
  });
  await take({ lines: [typed('Tea')], totalPaise: 5_000 });
  // Nobody paid for it, so the kitchen never heard of it and it counts nowhere.
  const unpaid = await till.take({ lines: [typed('Juice')], totalPaise: 5_000 });
  await till.ok(`/orders/${unpaid.orderId}/cancel`, { reason: 'Left', approvalId: null });

  const all = await asked(shop);
  expect(all.days).toEqual([
    { day: '2026-12-28', channel: 'dine_in', orders: 1, amountPaise: 9_000 },
    { day: '2026-12-28', channel: 'parcel', orders: 1, amountPaise: 5_000 },
    { day: '2026-12-29', channel: 'dine_in', orders: 1, amountPaise: 5_000 },
  ]);
  expect(all.items).toEqual([
    { name: 'Tea', variantName: null, unit: 'piece', quantity: 3, amountPaise: 15_000 },
    { name: 'Rice', variantName: null, unit: 'gram', quantity: 500, amountPaise: 4_000 },
  ]);
  expect(all.hours).toEqual([
    { weekday: 1, hour: 23, count: 2 },
    { weekday: 2, hour: 0, count: 1 },
  ]);
  expect(all.cancelled).toMatchObject({ total: 2, totalPaise: 16_000 });
  expect(all.cancelled.changes).toMatchObject([
    { about: 'Soup', reason: 'Guest left', staffId: shop.people.manager },
    { about: 'Cake', reason: 'Fell down', title: `Order ${second.token}` },
  ]);
  const page = await shop
    .ask()
    .listCancelledItems({ span: BOTH, after: all.cancelled.changes[0]?.id ?? null, limit: 1 });
  expect(page).toMatchObject({ value: { total: 2, changes: [{ about: 'Cake' }] } });

  const monday = await asked(shop, MONDAY);
  expect(monday.days).toHaveLength(2);
  expect(monday.cancelled.total).toBe(1);
});

test('practice orders never count, and neither do those of another restaurant', async () => {
  const [shop, other] = [await world.restaurant(), await world.restaurant()];
  const take = async (practice: boolean) => {
    const answer = await shop.ask(as(shop, 'manager')).takeOrder({
      ...{ changeId: randomUUID(), orderId: randomUUID(), channel: 'dine_in', place: null },
      ...{ note: null, lines: [orderLine()], practice },
    });
    expect(answer).toMatchObject({ value: { stage: 'accepted' } });
  };
  await take(true);
  const nothing = {
    ...{ days: [], items: [], hours: [] },
    cancelled: { changes: [], total: 0, totalPaise: 0 },
  };
  expect(await asked(shop)).toEqual(nothing);
  await take(false);
  expect((await asked(shop)).days).toMatchObject([{ orders: 1, amountPaise: 5_000 }]);

  expect(await asked(other)).toEqual(nothing);
});

test('a waiter gets no sums', async () => {
  const shop = await world.restaurant();
  expect(await shop.ask(as(shop, 'waiter')).sumOrderDays(MONDAY)).toEqual({
    ok: false,
    refusal: { reason: 'not_allowed' },
  });
});
