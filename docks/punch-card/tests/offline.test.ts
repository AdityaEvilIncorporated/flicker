import { randomUUID } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { punchCardWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = punchCardWorld();

describe('a stamp made without internet', () => {
  test('arrives once, however often it is sent, also when it went both ways', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const cardId = await shop.newCard();
    const send = await shop.offline(till);
    const id = randomUUID();
    const body = { card: { cardId }, reference: 'B-1' };
    expect(await send(body, id)).toBe('saved');
    expect(await send(body, id)).toBe('saved');
    expect((await till.card(cardId)).stamps).toBe(1);
    expect(await shop.rows('stamps')).toMatchObject([
      { id, made_offline: true, staff_id: shop.people.cashier, device_id: till.deviceId },
    ]);

    // The route saved it, and the device never heard the answer.
    const [both, stamp] = [randomUUID(), { card: { cardId }, reference: 'B-2' }];
    await till.ok('POST', '/stamps', { id: both, ...stamp });
    expect(await send(stamp, both)).toBe('saved');
    // The other way round.
    await till.ok('POST', '/stamps', { id, ...body });
    expect((await till.card(cardId)).stamps).toBe(2);
  });

  test('fills a card, also by the scanned code, and the reward counts from its arrival', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const till = await shop.till();
    const cardId = await shop.newCard();
    const { code } = await till.card(cardId);
    const send = await shop.offline(till);
    expect(await send({ card: { code }, reference: 'B-1' })).toBe('saved');
    expect(await send({ card: { code }, reference: 'B-2' })).toBe('saved');
    expect(await till.card(cardId)).toMatchObject({
      stamps: 0,
      rewards: [{ words: 'A free filter coffee', state: 'open' }],
    });
  });

  test('for the same bill from two devices gives one stamp, and nobody can accept the second', async () => {
    const shop = await world.restaurant();
    const [one, two, manager] = [await shop.till(), await shop.till(), await shop.till('manager')];
    const cardId = await shop.newCard();
    const body = { card: { cardId }, reference: 'B-1' };
    expect(await (await shop.offline(one))(body)).toBe('saved');
    const second = randomUUID();
    expect(await (await shop.offline(two))(body, second)).toBe('held: already_stamped');
    expect(await shop.accept(manager, second)).toBe('held: already_stamped');
    expect((await one.card(cardId)).stamps).toBe(1);
  });

  test('for an order: once, and never for a practice order', async () => {
    const shop = await world.restaurant({ orders: true });
    const [till, manager] = [await shop.till(), await shop.till('manager')];
    const cardId = await shop.newCard();
    const send = await shop.offline(till);
    const orderId = await shop.order();
    expect(await send({ card: { cardId }, orderId })).toBe('saved');
    expect(await send({ card: { cardId }, orderId })).toBe('held: already_stamped');

    const practice = await shop.order();
    world.orders().markPractice(practice);
    const id = randomUUID();
    expect(await send({ card: { cardId }, orderId: practice }, id)).toBe('held: practice_order');
    expect(await shop.accept(manager, id)).toBe('held: practice_order');
    expect(await send({ card: { cardId }, orderId: randomUUID() })).toBe('held: order_missing');
    expect((await till.card(cardId)).stamps).toBe(1);
  });

  test('for another order of a meal that has its stamp is held, whichever came first', async () => {
    const shop = await world.restaurant({ orders: true });
    const [away, till] = [await shop.till(), await shop.till()];
    const manager = await shop.till('manager');
    const cardId = await shop.newCard();
    const send = await shop.offline(away);
    for (const offlineFirst of [false, true]) {
      const sitting = randomUUID();
      const orders = [await shop.order(100, sitting), await shop.order(100, sitting)];
      const online = till.stampBody(cardId, { orderId: orders[0] });
      const offline = { card: { cardId }, orderId: orders[1] };
      const id = randomUUID();
      if (offlineFirst) {
        expect(await send(offline, id)).toBe('saved');
        expect(await till.refused('/stamps', online)).toBe('meal_already_stamped');
      } else {
        await till.ok('POST', '/stamps', online);
        expect(await send(offline, id)).toBe('held: meal_already_stamped');
        expect(await shop.accept(manager, id)).toBe('held: meal_already_stamped');
      }
    }
    // Both at the same moment.
    const sitting = randomUUID();
    const orders = [await shop.order(100, sitting), await shop.order(100, sitting)];
    const [sent, online] = await Promise.all([
      send({ card: { cardId }, orderId: orders[0] }),
      till.call('POST', '/stamps', till.stampBody(cardId, { orderId: orders[1] })),
    ]);
    expect([sent, online.status]).toEqual(
      online.status === 200 ? ['held: meal_already_stamped', 200] : ['saved', 409],
    );
    expect(await shop.rows('stamps')).toHaveLength(3);
  });

  test("a manager can accept what only the restaurant's own rules refuse", async () => {
    const shop = await world.restaurant({ orders: true, rules: { minSpendPaise: 20_000 } });
    const [till, manager] = [await shop.till(), await shop.till('manager')];
    const cardId = await shop.newCard();
    const send = await shop.offline(till);
    const typed = randomUUID();
    const reference = { card: { cardId }, reference: 'B-1', spentPaise: 30_000 };
    expect(await send(reference, typed)).toBe('held: order_needed');
    expect(await shop.accept(manager, typed)).toBe('saved');
    const small = randomUUID();
    const orderId = await shop.order(10_000);
    expect(await send({ card: { cardId }, orderId }, small)).toBe('held: spend_too_low');
    expect(await shop.accept(manager, small)).toBe('saved');
    expect((await till.card(cardId)).stamps).toBe(2);
  });

  test('for a card that is gone, or of another restaurant, is held', async () => {
    const [shop, other] = [await world.restaurant(), await world.restaurant()];
    const till = await shop.till();
    const send = await shop.offline(till);
    const gone = await shop.newCard();
    await shop.deleteCustomer(gone);
    for (const cardId of [gone, await other.newCard()]) {
      expect(await send({ card: { cardId }, reference: 'B-1' })).toBe('held: missing_record');
    }
    expect(await shop.rows('stamps')).toEqual([]);
    expect(await other.rows('stamps')).toEqual([]);
  });
});

test('a reward cannot be used without internet', async () => {
  const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
  const till = await shop.till();
  const cardId = await shop.newCard();
  await till.stamp(cardId);
  const { earned } = await till.stamp(cardId);
  const send = await shop.offline(till);
  const body = { rewardId: earned[0], personConfirmed: true };
  for (const kind of ['punch-card.reward.use', 'punch-card.reward.redeem']) {
    expect(await send(body, randomUUID(), kind)).toBe('held: kind_unknown');
  }
  expect(await shop.rows('uses')).toEqual([]);
  expect((await till.card(cardId)).rewards).toHaveLength(1);
});
