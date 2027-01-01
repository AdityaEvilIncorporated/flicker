import { randomUUID } from 'node:crypto';
import { sampleTables } from '@flicker/schemas/testing';
import { describe, expect, test, vi } from 'vitest';
import { punchCardWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = punchCardWorld();
const id = () => randomUUID();

describe('one stamp for one bill', () => {
  const setUp = async (rules: object = {}) => {
    const shop = await world.restaurant({ orders: true, billing: true, tables: true, rules });
    return {
      shop,
      till: await shop.till(),
      card: await shop.newCard(),
      other: await shop.newCard(),
    };
  };
  const bill = (more: object = {}) => world.billing().setBill({ billId: id(), ...more });

  test('a bill gives one, whoever has the card', async () => {
    const { shop, till, card, other } = await setUp();
    const { billId } = bill();
    const given = await till.stamp(card, { billId });
    expect(given.card.stamps).toBe(1);
    for (const cardId of [card, other]) {
      expect(await till.refused('/stamps', till.stampBody(cardId, { billId }))).toBe(
        'already_stamped',
      );
    }
    expect((await till.ok('GET', `/cards/${card}/stamps`)).stamps[0]).toMatchObject({ billId });
    // Taken back, there is room for one again.
    const manager = await shop.till('manager');
    await manager.ok('POST', `/stamps/${given.id}/take-back`, { id: id(), reason: 'wrong_card' });
    await till.stamp(other, { billId });
  });

  test('sent again it is one, and two at the same moment are one', async () => {
    const { shop, till, card, other } = await setUp();
    const { billId } = bill();
    const body = till.stampBody(card, { billId });
    await till.ok('POST', '/stamps', body);
    expect((await till.call('POST', '/stamps', body)).headers.get('X-Idempotent-Replay')).toBe(
      'true',
    );
    const next = bill();
    const both = await Promise.all(
      [card, other].map((c) =>
        till.call('POST', '/stamps', till.stampBody(c, { billId: next.billId })),
      ),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await shop.rows('stamps')).toHaveLength(2);
  });

  test('a cancelled, unknown or foreign bill gives none', async () => {
    const { till, card } = await setUp();
    const refused = (billId: string) => till.refused('/stamps', till.stampBody(card, { billId }));
    expect(await refused(bill({ isVoid: true }).billId)).toBe('bill_void');
    expect(await refused(id())).toBe('bill_missing');
  });

  test('a corrected bill gives no second one', async () => {
    const { till, card, other } = await setUp();
    const first = bill();
    await till.stamp(card, { billId: first.billId });
    const second = bill({ replaces: [first.billId] });
    expect(await till.refused('/stamps', till.stampBody(other, { billId: second.billId }))).toBe(
      'meal_already_stamped',
    );
  });

  test('an order stamped before its bill was made gives no second one', async () => {
    const { shop, till, card, other } = await setUp();
    const orderId = await shop.order();
    await till.stamp(card, { orderId });
    const { billId } = bill({ orderIds: [orderId] });
    expect(await till.refused('/stamps', till.stampBody(other, { billId }))).toBe(
      'meal_already_stamped',
    );
  });

  test('from the order, the stamp goes on its bill, and two bills are two stamps', async () => {
    const { shop, till, card, other } = await setUp();
    const orderId = await shop.order();
    const [a, b] = [bill({ orderIds: [orderId] }), bill({ orderIds: [orderId] })];
    await till.stamp(card, { orderId });
    await till.stamp(other, { orderId });
    const third = await till.call('POST', '/stamps', till.stampBody(card, { orderId }));
    expect(third.status).toBe(409);
    const stamps = await shop.rows<{ bill_id: string }>('stamps');
    expect(new Set(stamps.map((s) => s.bill_id))).toEqual(new Set([a.billId, b.billId]));
  });

  test('the smallest spend is what was paid in the end', async () => {
    const { till, card } = await setUp({ minSpendPaise: 20_000 });
    const low = bill({ totalPaise: 25_000, refundedPaise: 5_001 });
    expect(await till.refused('/stamps', till.stampBody(card, { billId: low.billId }))).toBe(
      'spend_too_low',
    );
    await till.stamp(card, { billId: bill({ totalPaise: 20_000 }).billId });
  });

  test('a typed number is not taken while Billing makes the bills', async () => {
    const shop = await world.restaurant({ billing: true });
    const till = await shop.till();
    const body = till.stampBody(await shop.newCard(), { reference: 'B-1' });
    expect(await till.refused('/stamps', body)).toBe('bill_needed');
    await shop.turn('billing', false);
    await till.ok('POST', '/stamps', body);
  });

  test('one bill, one order or one number, never two of them or none', async () => {
    const { till, card } = await setUp();
    for (const about of [{}, { billId: id(), orderId: id() }, { billId: id(), reference: '1' }]) {
      expect((await till.call('POST', '/stamps', till.stampBody(card, about))).status).toBe(400);
    }
  });
});

test('a party that joins another table after its stamp gets no second one', async () => {
  const shop = await world.restaurant({ orders: true, tables: true });
  const till = await shop.till();
  const [card, other] = [await shop.newCard(), await shop.newCard()];
  const [first, second] = [id(), id()];
  const open = (sittingId: string, tableId: string) =>
    world.tables().calls.openSitting({ changeId: id(), sittingId, tableId } as never);
  await open(first, sampleTables.t1);
  await open(second, sampleTables.t2);
  await till.stamp(card, { orderId: await shop.order(10_000, first) });
  world.tables().merge(first, second);
  const later = await shop.order(10_000, second);
  expect(await till.refused('/stamps', till.stampBody(other, { orderId: later }))).toBe(
    'meal_already_stamped',
  );
});

test('a full card gets its reward at once when fewer stamps are asked for', async () => {
  const shop = await world.restaurant({ rules: { stampsNeeded: 5 } });
  const till = await shop.till();
  const card = await shop.newCard();
  await till.stamp(card);
  await till.stamp(card);
  const claim = () => till.ok('POST', `/cards/${card}/claim`, {});
  expect((await claim()).card.rewards).toEqual([]);
  await shop.setRules({ stampsNeeded: 2 });
  expect((await claim()).card).toMatchObject({ stamps: 0, rewards: [{ state: 'open' }] });
  expect((await claim()).card.rewards).toHaveLength(1);
});

test('taking back a stamp of an expired reward leaves the next reward alone', async () => {
  const shop = await world.restaurant({ rules: { stampsNeeded: 2, rewardDays: 1 } });
  const manager = await shop.till('manager');
  const card = await shop.newCard();
  const old = await manager.stamp(card);
  await manager.stamp(card);
  const start = Date.now();
  world.clock.now = new Date(start + 5 * 86_400_000);
  // Signed in again: days have passed.
  const again = shop.owner;
  await again.stamp(card);
  await again.stamp(card);
  await again.stamp(card);
  const before = await again.card(card);
  await again.ok('POST', `/stamps/${old.id}/take-back`, { id: id(), reason: 'misuse' });
  const after = await again.card(card);
  expect(after.rewards.map((r) => r.id)).toEqual(before.rewards.map((r) => r.id));
  expect(after.stamps).toBe(1);
});

test("the guest's card is never kept by a browser or anything on the way", async () => {
  const shop = await world.restaurant();
  const till = await shop.till();
  await shop.setRules({ theme: 'leaf' });
  const card = await shop.newCard();
  const link = await till.ok('POST', `/cards/${card}/link`, {});
  const res = await shop.open(link.place, link.card);
  expect(res.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await res.json()).toMatchObject({ card: { theme: 'leaf' } });
});

test('a typed number stays used after its customer is deleted', async () => {
  const shop = await world.restaurant();
  const till = await shop.till();
  const card = await shop.newCard();
  await till.stamp(card, { reference: 'B-1' });
  await shop.deleteCustomer(card);
  const next = till.stampBody(await shop.newCard({ name: 'Ravi' }), { reference: 'B-1' });
  expect(await till.refused('/stamps', next)).toBe('already_stamped');
});
