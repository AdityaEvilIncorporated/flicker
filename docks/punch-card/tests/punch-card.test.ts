import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { punchCardWorld, RULES } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = punchCardWorld();
const id = () => randomUUID();

describe('what the restaurant sets', () => {
  test('any amount gives a stamp unless it says otherwise, and only the newest rules count', async () => {
    const shop = await world.restaurant({ rules: null });
    const till = await shop.till();
    expect((await till.ok('GET', '/rules')).rules).toBeNull();
    const cardId = await shop.newCard();
    expect(await till.refused('/stamps', till.stampBody(cardId, { reference: '1' }))).toBe(
      'card_not_set',
    );
    const { rules } = await shop.owner.ok('POST', '/rules', {
      id: id(),
      active: true,
      stampsNeeded: 5,
      reward: 'A free tea',
    });
    expect(rules).toMatchObject({ minSpendPaise: null, rewardDays: null, birthday: null });
    await till.stamp(cardId);
    await shop.setRules({ stampsNeeded: 8 });
    expect(await till.card(cardId)).toMatchObject({ stamps: 1, stampsNeeded: 8 });
    // The first set is still there.
    expect(await shop.rows('rules')).toHaveLength(2);
  });

  test('a smallest spend is checked against what was typed, or the order', async () => {
    const shop = await world.restaurant({ rules: { minSpendPaise: 20_000 }, orders: true });
    const till = await shop.till();
    const cardId = await shop.newCard();
    const stamp = (about: object) => till.refused('/stamps', till.stampBody(cardId, about));
    expect(await stamp({ orderId: await shop.order(19_999) })).toBe('spend_too_low');
    await till.stamp(cardId, { orderId: await shop.order(20_000) });
    await shop.turn('orders', false);
    expect(await stamp({ reference: 'B-1' })).toBe('spend_needed');
    expect(await stamp({ reference: 'B-1', spentPaise: 19_999 })).toBe('spend_too_low');
    await till.stamp(cardId, { reference: 'B-1', spentPaise: 20_000 });
    expect((await till.card(cardId)).stamps).toBe(2);
  });

  test('switched off it gives no stamps or treats, and what was earned can be used', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const till = await shop.till();
    const cardId = await shop.newCard();
    await till.stamp(cardId);
    const { earned } = await till.stamp(cardId);
    await shop.setRules({ active: false });
    expect(await till.refused('/stamps', till.stampBody(cardId, { reference: '9' }))).toBe(
      'card_off',
    );
    expect(await till.refused(`/cards/${cardId}/birthday-treat`, { id: id() })).toBe('card_off');
    expect((await till.use(earned[0] ?? '')).status).toBe(200);
  });

  test('only a manager or the owner sets it, and nonsense is turned away', async () => {
    const shop = await world.restaurant();
    const [waiter, manager] = [await shop.till(), await shop.till('manager')];
    const { birthday, ...rest } = RULES;
    expect((await waiter.call('POST', '/rules', { id: id(), ...rest, birthday })).status).toBe(403);
    await manager.ok('POST', '/rules', { id: id(), ...rest, birthday });
    for (const wrong of [
      { stampsNeeded: 1 },
      { stampsNeeded: 51 },
      { reward: ' ' },
      { reward: 'a\0b' },
      { rewardDays: 0 },
      { minSpendPaise: 0 },
      { birthday: { reward: 'Cake', days: 60 } },
    ]) {
      const res = await manager.call('POST', '/rules', { id: id(), ...RULES, ...wrong });
      expect([400, 422], JSON.stringify(wrong)).toContain(res.status);
    }
  });
});

describe('a card', () => {
  test('is one for each customer, also when two devices make it at once', async () => {
    const shop = await world.restaurant();
    const [one, two] = [await shop.till(), await shop.till()];
    const phone = '9000012345';
    const answers = await Promise.all(
      [one, two].map((t) => t.ok('POST', '/cards', { id: id(), name: 'Meera', phone })),
    );
    expect(new Set(answers.map((a) => a.card.cardId)).size).toBe(1);
    expect(answers.map((a) => a.existing).sort()).toEqual([false, true]);
    expect(answers[0].card).toMatchObject({ name: 'Meera', hasPhone: true, stamps: 0 });
    expect(JSON.stringify(answers)).not.toContain(phone);
    const { customerId } = answers[0].card;
    const again = await one.ok('POST', '/cards', { id: id(), customerId });
    expect(again).toMatchObject({ existing: true, card: { cardId: answers[0].card.cardId } });

    // Found by the customer, or by the code they show.
    for (const wanted of [{ customerId }, { code: answers[0].card.code.toUpperCase() }]) {
      const { card } = await two.ok('POST', '/cards/find', wanted);
      expect(card.cardId).toBe(answers[0].card.cardId);
    }
    expect((await two.ok('POST', '/cards/find', { customerId: id() })).card).toBeNull();
  });

  test('sent twice is one card', async () => {
    const shop = await world.restaurant();
    const body = { id: id(), name: 'Ravi', birthday: '05-14' };
    const first = await shop.owner.ok('POST', '/cards', body);
    expect(await shop.owner.ok('POST', '/cards', body)).toEqual(first);
    expect(first).toMatchObject({ existing: false, card: { birthday: '05-14' } });
    expect((await shop.owner.ok('GET', '/cards')).total).toBe(1);
  });

  test('lists pages, newest first', async () => {
    const shop = await world.restaurant();
    const made = [];
    for (const name of ['A', 'B', 'C']) made.unshift(await shop.newCard({ name }));
    const first = await shop.owner.ok('GET', '/cards?limit=2');
    expect(first).toMatchObject({ total: 3, next: made[1] });
    const rest = await shop.owner.ok('GET', `/cards?limit=2&after=${first.next}`);
    expect(rest.next).toBeNull();
    expect([...first.cards, ...rest.cards].map((c: { cardId: string }) => c.cardId)).toEqual(made);
  });

  test('opens for the diner by its code, and tells a stranger nothing about them', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(5, 10);
    const cardId = await shop.newCard({ name: 'Meera', phone: '9000012346', birthday: today });
    const till = await shop.till();
    await till.ok('POST', `/cards/${cardId}/birthday-treat`, { id: id() });
    await till.stamp(cardId);
    await till.stamp(cardId);
    await till.stamp(cardId);
    const link = await till.ok('POST', `/cards/${cardId}/link`, {});
    const res = await shop.open(link.place, link.card);
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body).toEqual({
      restaurant: 'Cafe',
      docks: expect.any(Array),
      // The same for all cards here. It opens nothing.
      mark: expect.stringMatching(/^[0-9a-f]{16}$/),
      card: {
        active: true,
        stamps: 1,
        stampsNeeded: 2,
        theme: 'plain',
        reward: 'A free filter coffee',
        minSpendPaise: null,
        rewards: [
          { words: 'A free filter coffee', lastDay: expect.any(String) },
          { words: 'A free dessert', lastDay: expect.any(String) },
        ],
      },
    });
    for (const secret of [
      'Meera',
      '9000012346',
      today,
      'birthday',
      cardId,
      await shop.customerOf(cardId),
    ]) {
      expect(text).not.toContain(secret);
    }
    // 80 random bits, and a wrong one says no more than one that never was.
    expect(link.card).toMatch(/^[0-9a-hjkmnp-tv-z]{16}$/);
    const other = await world.restaurant();
    const theirs = await other.owner.ok('POST', `/cards/${await other.newCard()}/link`, {});
    for (const [place, card] of [
      [link.place, '0000000000000000'],
      [link.place, cardId],
      // Another restaurant's card does not open at this one.
      [link.place, theirs.card],
      [theirs.place, link.card],
      ['0000000000000000', link.card],
    ]) {
      expect((await shop.open(place, card)).status).toBe(404);
    }
    await shop.turn('punch-card', false);
    expect((await shop.open(link.place, link.card)).status).toBe(403);
  });
});

describe('who may stamp', () => {
  test('a link given at another outlet opens the same card', async () => {
    const shop = await world.restaurant();
    const there = await shop.openSecond();
    const cardId = await shop.newCard();
    const at = [shop.owner, there, there].map(
      (by) => () => by.ok('POST', `/cards/${cardId}/link`, {}),
    );
    const links = [];
    for (const give of at) links.push(await give());
    const [first, second, again] = links;
    expect(again).toEqual(second);
    expect(second.place).not.toBe(first.place);
    for (const link of links) {
      const res = await shop.open(link.place, link.card);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ card: { active: true } });
    }
  });

  test('who keeps the customer list. Not waiters or the kitchen, and nobody without a sign-in', async () => {
    const shop = await world.restaurant();
    const cardId = await shop.newCard();
    for (const role of ['cashier', 'manager', 'owner'] as const) {
      await (await shop.till(role)).stamp(cardId);
    }
    const { stamps } = await shop.owner.ok('GET', `/cards/${cardId}/stamps`);
    expect(stamps.map((s: { staffId: string }) => s.staffId)).toEqual([
      shop.people.owner,
      shop.people.manager,
      shop.people.cashier,
    ]);

    const cook = await shop.till();
    const staffId = id();
    const pin = '9357';
    await shop.owner.send('POST', '/api/staff', {
      id: staffId,
      name: 'Cook',
      role: 'kitchen',
      pin,
    });
    expect((await cook.send('POST', '/api/staff-session', { staffId, pin })).status).toBeLessThan(
      300,
    );
    const body = { card: { cardId }, reference: 'B-1' };
    expect((await cook.call('POST', '/stamps', { id: id(), ...body })).status).toBe(403);
    expect((await cook.call('GET', `/cards/${cardId}`)).status).toBe(403);
    const waiter = await shop.till('waiter');
    expect((await waiter.call('POST', '/stamps', { id: id(), ...body })).status).toBe(403);
    expect((await waiter.call('GET', `/cards/${cardId}`)).status).toBe(403);

    const { place, card } = await shop.owner.ok('POST', `/cards/${cardId}/link`, {});
    const headers = {
      origin: 'https://app.flicker.example.com',
      'content-type': 'application/json',
      'x-record-id': id(),
    };
    for (const path of [
      '/api/docks/punch-card/stamps',
      `/api/public/${place}/docks/punch-card/stamps`,
      `/api/public/${place}/docks/punch-card/cards/${card}`,
    ]) {
      const res = await world.get().app.request(path, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: headers['x-record-id'], ...body }),
      });
      expect([401, 404], path).toContain(res.status);
    }
    expect((await shop.owner.card(cardId)).stamps).toBe(0);
    expect(await shop.rows('stamps')).toHaveLength(3);
  });
});

describe('one stamp for one thing', () => {
  test('with Orders on: one for each order, and a typed number is refused', async () => {
    const shop = await world.restaurant({ orders: true });
    const till = await shop.till();
    const [mine, theirs] = [await shop.newCard(), await shop.newCard({ name: 'Ravi' })];
    const orderId = await shop.order();
    await till.stamp(mine, { orderId });
    const stamp = (cardId: string, about: object) =>
      till.refused('/stamps', till.stampBody(cardId, about));
    expect(await stamp(mine, { orderId })).toBe('already_stamped');
    // Nor on somebody else's card.
    expect(await stamp(theirs, { orderId })).toBe('already_stamped');
    expect(await stamp(mine, { reference: 'B-1' })).toBe('order_needed');
    expect(await stamp(mine, { orderId: id() })).toBe('order_missing');
    await till.stamp(mine, { orderId: await shop.order() });
    expect((await till.card(mine)).stamps).toBe(2);
  });

  test('at a table: one for the whole meal, on any card, also when an order was paid', async () => {
    const shop = await world.restaurant({ orders: true });
    const manager = await shop.till('manager');
    const [mine, theirs] = [await shop.newCard(), await shop.newCard({ name: 'Ravi' })];
    const sitting = id();
    const [first, second] = [await shop.order(100, sitting), await shop.order(100, sitting)];
    const stamp = await manager.stamp(mine, { orderId: first });
    const refused = (cardId: string, orderId: string) =>
      manager.refused('/stamps', manager.stampBody(cardId, { orderId }));
    expect(await refused(mine, first)).toBe('already_stamped');
    for (const cardId of [mine, theirs]) {
      expect(await refused(cardId, second)).toBe('meal_already_stamped');
    }
    world.orders().setStage(first, 'served');
    world.orders().markPaid(first);
    expect(await refused(mine, await shop.order(100, sitting))).toBe('meal_already_stamped');
    // The next party at that table, and a parcel, have their own.
    await manager.stamp(mine, { orderId: await shop.order(100, id()) });
    await manager.stamp(theirs, { orderId: await shop.order() });

    // Taken back, the meal can give its stamp to the right card, for any of its orders.
    const back = { id: id(), reason: 'wrong_card' };
    await manager.ok('POST', `/stamps/${stamp.id}/take-back`, back);
    await manager.stamp(theirs, { orderId: second });
    expect(await refused(mine, first)).toBe('meal_already_stamped');
    expect((await manager.card(theirs)).stamps).toBe(2);
  });

  test('a party that joins another after its stamp gets no second one', async () => {
    const shop = await world.restaurant({ orders: true });
    const till = await shop.till();
    const cardId = await shop.newCard();
    const [from, into] = [id(), id()];
    await till.stamp(cardId, { orderId: await shop.order(100, from) });
    world.orders().mergeSittings(from, into);
    const body = till.stampBody(cardId, { orderId: await shop.order(100, into) });
    expect(await till.refused('/stamps', body)).toBe('meal_already_stamped');
  });

  test('the smallest spend is for the whole meal, without practice and cancelled orders', async () => {
    const shop = await world.restaurant({ rules: { minSpendPaise: 20_000 }, orders: true });
    const till = await shop.till();
    const cardId = await shop.newCard();
    const sitting = id();
    const orderId = await shop.order(8_000, sitting);
    const [practice, cancelled] = [
      await shop.order(50_000, sitting),
      await shop.order(50_000, sitting),
    ];
    world.orders().markPractice(practice);
    world.orders().setStage(cancelled, 'cancelled');
    const refused = () => till.refused('/stamps', till.stampBody(cardId, { orderId }));
    expect(await refused()).toBe('spend_too_low');
    await shop.order(12_000, sitting);
    await till.stamp(cardId, { orderId });
    expect(await shop.rows('stamps')).toMatchObject([
      { order_id: orderId, sitting_id: sitting, spent_paise: '20000' },
    ]);
  });

  test('two devices at the same moment, for two orders of one meal: one stamp', async () => {
    const shop = await world.restaurant({ orders: true, rules: { stampsNeeded: 50 } });
    const [one, two] = [await shop.till(), await shop.till()];
    const [mine, theirs] = [await shop.newCard(), await shop.newCard({ name: 'Ravi' })];
    for (const second of [mine, theirs, theirs, theirs]) {
      const sitting = id();
      const orders = [await shop.order(100, sitting), await shop.order(100, sitting)];
      const answers = await Promise.all([
        one.call('POST', '/stamps', one.stampBody(mine, { orderId: orders[0] })),
        two.call('POST', '/stamps', two.stampBody(second, { orderId: orders[1] })),
      ]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
      expect(answers.find((a) => a.status === 409)?.body.refusal.reason).toBe(
        'meal_already_stamped',
      );
    }
    expect(await shop.rows('stamps')).toHaveLength(4);
  });

  test('not for a practice, cancelled or unanswered order', async () => {
    const shop = await world.restaurant({ orders: true });
    const till = await shop.till();
    const cardId = await shop.newCard();
    const practice = await shop.order();
    world.orders().markPractice(practice);
    const [cancelled, waiting, draft] = [
      await shop.order(),
      await shop.order(),
      await shop.order(),
    ];
    world.orders().setStage(cancelled, 'cancelled');
    world.orders().setStage(waiting, 'waiting');
    world.orders().setStage(draft, 'draft');
    for (const [orderId, reason] of [
      [practice, 'practice_order'],
      [cancelled, 'order_cancelled'],
      [waiting, 'order_not_accepted'],
      [draft, 'order_not_accepted'],
    ] as const) {
      expect(await till.refused('/stamps', till.stampBody(cardId, { orderId }))).toBe(reason);
    }
    expect(await shop.rows('stamps')).toEqual([]);
  });

  test('without Orders: the same bill number is refused twice in a day in India', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const [mine, theirs] = [await shop.newCard(), await shop.newCard({ name: 'Ravi' })];
    world.clock.now = new Date('2026-12-28T23:50:00+05:30');
    await till.stamp(mine, { reference: 'a  12' });
    for (const cardId of [mine, theirs]) {
      const body = till.stampBody(cardId, { reference: ' A 12 ' });
      expect(await till.refused('/stamps', body)).toBe('already_stamped');
    }
    world.clock.now = new Date('2026-12-29T00:10:00+05:30');
    await till.stamp(mine, { reference: 'A 12' });
    expect((await till.card(mine)).stamps).toBe(2);
  });

  test('two devices at the same moment: one stamp, on one card or on two', async () => {
    const shop = await world.restaurant({ orders: true, rules: { stampsNeeded: 50 } });
    const [one, two] = [await shop.till(), await shop.till()];
    const [mine, theirs] = [await shop.newCard(), await shop.newCard({ name: 'Ravi' })];
    for (const second of [mine, theirs, mine, theirs]) {
      const orderId = await shop.order();
      const answers = await Promise.all([
        one.call('POST', '/stamps', one.stampBody(mine, { orderId })),
        two.call('POST', '/stamps', two.stampBody(second, { orderId })),
      ]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
      expect(answers.find((a) => a.status === 409)?.body.refusal.reason).toBe('already_stamped');
    }
    expect(await shop.rows('stamps')).toHaveLength(4);
  });

  test('sent twice, also at once, it is one stamp. The same id for something else is refused', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const cardId = await shop.newCard();
    const body = till.stampBody(cardId, { reference: 'B-1' });
    const answers = await Promise.all([1, 2, 3].map(() => till.call('POST', '/stamps', body)));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(answers.filter((a) => a.headers.has('X-Idempotent-Replay'))).toHaveLength(2);
    expect(await till.refused('/stamps', { ...body, reference: 'B-2' })).toBe('id_used');
    expect((await till.card(cardId)).stamps).toBe(1);
  });

  test('neither an order nor a number, or both, is a bad request', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const cardId = await shop.newCard();
    for (const about of [
      {},
      { orderId: id(), reference: 'B-1' },
      { orderId: id(), spentPaise: 100 },
      { reference: '<b>' },
      { reference: 'x'.repeat(31) },
    ]) {
      const res = await till.call('POST', '/stamps', till.stampBody(cardId, about));
      expect([400, 422], JSON.stringify(about)).toContain(res.status);
    }
  });
});

describe('a full card', () => {
  test('gives one reward and starts again, also when two devices fill it at once', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 3 } });
    const [one, two] = [await shop.till(), await shop.till()];
    const cardId = await shop.newCard();
    await one.stamp(cardId);
    await one.stamp(cardId);
    const [a, b] = await Promise.all([one.stamp(cardId), two.stamp(cardId)]);
    expect([...a.earned, ...b.earned]).toHaveLength(1);
    const card = await one.card(cardId);
    expect(card.stamps).toBe(1);
    expect(card.rewards).toMatchObject([{ kind: 'full_card', stampsUsed: 3, state: 'open' }]);
  });

  test('a stamp sent again gives no second reward', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const till = await shop.till();
    const cardId = await shop.newCard();
    await till.stamp(cardId);
    const body = till.stampBody(cardId, { reference: 'LAST' });
    await till.ok('POST', '/stamps', body);
    await till.ok('POST', '/stamps', body);
    expect(await till.card(cardId)).toMatchObject({ stamps: 0, rewards: [{ state: 'open' }] });
    expect(await shop.rows('rewards')).toHaveLength(1);
  });

  test('a reward keeps its words and its last day when the rules change', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2, rewardDays: 1 } });
    const till = await shop.till();
    const cardId = await shop.newCard();
    world.clock.now = new Date('2026-12-31T23:00:00+05:30');
    await till.stamp(cardId);
    await till.stamp(cardId);
    await shop.setRules({ stampsNeeded: 2, reward: 'A free tea', rewardDays: null });
    await till.stamp(cardId);
    const { earned } = await till.stamp(cardId);
    world.clock.now = new Date('2027-01-01T23:59:00+05:30');
    const { rewards } = await till.card(cardId);
    expect(rewards.map((r) => [r.words, r.lastDay])).toEqual([
      ['A free tea', null],
      ['A free filter coffee', '2027-01-01'],
    ]);
    world.clock.now = new Date('2027-01-02T00:01:00+05:30');
    expect((await till.card(cardId)).rewards.map((r) => r.id)).toEqual(earned);
    const late = await till.use(rewards[1]?.id ?? '');
    expect(late.body.refusal).toEqual({ reason: 'expired', lastDay: '2027-01-01' });
    // Years later the other one is still good.
    world.clock.now = new Date('2030-01-01T12:00:00+05:30');
    expect((await till.use(earned[0] ?? '')).status).toBe(200);
  });

  test('asking for fewer stamps gives people what they have filled, at their next stamp', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 10 } });
    const till = await shop.till();
    const cardId = await shop.newCard();
    for (let i = 0; i < 4; i++) await till.stamp(cardId);
    await shop.setRules({ stampsNeeded: 2 });
    expect((await till.stamp(cardId)).earned).toHaveLength(2);
    expect((await till.card(cardId)).stamps).toBe(1);
  });
});

describe('using a reward', () => {
  async function earned() {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const till = await shop.till();
    const cardId = await shop.newCard();
    await till.stamp(cardId);
    const stamp = await till.stamp(cardId);
    return { shop, till, cardId, rewardId: stamp.earned[0] ?? '', stampId: stamp.id };
  }

  test('two devices at the same moment: it is used once', async () => {
    for (let i = 0; i < 4; i++) {
      const { shop, till, rewardId } = await earned();
      const other = await shop.till('manager');
      const answers = await Promise.all([till.use(rewardId), other.use(rewardId)]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
      expect(answers.find((a) => a.status === 409)?.body.refusal).toMatchObject({
        reason: 'already_used',
        usedAt: expect.any(String),
      });
      expect(await shop.rows('uses')).toHaveLength(1);
    }
  });

  test('the database itself refuses a second use', async () => {
    const { shop, till, cardId, rewardId } = await earned();
    expect((await till.use(rewardId)).status).toBe(200);
    await expect(
      world.superuser(
        `INSERT INTO dk_punch_card_uses (tenant_id, id, card_id, reward_id, confirmed_by, used_at)
         VALUES ($1, $2, $3, $4, 'staff', now())`,
        [shop.tenantId, id(), cardId, rewardId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  test('staff say that it is the right person, and who said so is kept', async () => {
    const { shop, till, cardId, rewardId } = await earned();
    for (const body of [{ id: id() }, { id: id(), personConfirmed: false }]) {
      const res = await till.call('POST', `/rewards/${rewardId}/use`, body);
      expect([400, 422]).toContain(res.status);
    }
    const useId = id();
    expect((await till.use(rewardId, useId)).status).toBe(200);
    // The answer got lost and the device asks again.
    const again = await till.use(rewardId, useId);
    expect([again.status, again.headers.get('X-Idempotent-Replay')]).toEqual([200, 'true']);
    expect(await shop.rows('uses')).toMatchObject([
      { confirmed_by: 'staff', staff_id: shop.people.cashier, device_id: till.deviceId },
    ]);
    const { rewards } = await till.ok('GET', `/cards/${cardId}/rewards`);
    expect(rewards).toMatchObject([{ state: 'used', usedByStaffId: shop.people.cashier }]);
    const log = await world.superuser(
      `SELECT staff_id, details FROM activity_log WHERE tenant_id = $1 AND action = 'rewards.used'`,
      [shop.tenantId],
    );
    expect(log).toEqual([
      { staff_id: shop.people.cashier, details: { card: cardId, confirmed: 'staff' } },
    ]);
  });

  test('used and taken back at the same moment: one of the two', async () => {
    for (let i = 0; i < 4; i++) {
      const { shop, till, rewardId } = await earned();
      const manager = await shop.till('manager');
      const answers = await Promise.all([
        till.use(rewardId),
        manager.call('POST', `/rewards/${rewardId}/take-back`, { id: id(), reason: 'misuse' }),
      ]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
      const kept = [...(await shop.rows('uses')), ...(await shop.rows('taken_back'))];
      expect(kept).toHaveLength(1);
    }
  });
});

describe('taking back', () => {
  test('needs a reason and the PIN of a manager, for that one stamp, and is a new record', async () => {
    const shop = await world.restaurant({ orders: true });
    const till = await shop.till();
    const cardId = await shop.newCard();
    const orderId = await shop.order();
    const [first, second] = [
      await till.stamp(cardId, { orderId }),
      await till.stamp(cardId, { orderId: await shop.order() }),
    ];
    const before = await shop.rows('stamps');
    const path = `/stamps/${first.id}/take-back`;
    const body = { id: id(), reason: 'wrong_card' };
    expect((await till.call('POST', path, { id: id() })).status).not.toBe(200);
    expect(await till.refused(path, body)).toBe('needs_approval');
    const forOther = await shop.approve(till, second.id);
    expect(await till.refused(path, { ...body, approvalId: forOther })).toBe('needs_approval');
    const approvalId = await shop.approve(till, first.id);
    await till.ok('POST', path, { ...body, approvalId });
    const again = await till.call('POST', path, { ...body, approvalId });
    expect([again.status, again.headers.get('X-Idempotent-Replay')]).toEqual([200, 'true']);
    expect((await till.card(cardId)).stamps).toBe(1);

    expect(await shop.rows('stamps')).toEqual(before);
    expect(await shop.rows('taken_back')).toMatchObject([
      {
        stamp_id: first.id,
        reason: 'wrong_card',
        staff_id: shop.people.cashier,
        approved_by: shop.people.manager,
      },
    ]);
    const { stamps } = await till.ok('GET', `/cards/${cardId}/stamps`);
    expect(stamps.map((s: { takenBack: object | null }) => s.takenBack)).toEqual([
      null,
      { at: expect.any(String), reason: 'wrong_card' },
    ]);
    const next = { ...body, id: id(), approvalId: await shop.approve(till, first.id) };
    expect(await till.refused(path, next)).toBe('already_taken_back');

    // The order can now give its stamp to the right card, once.
    const right = await shop.newCard({ name: 'Ravi' });
    const third = await till.stamp(right, { orderId });
    expect(await till.refused('/stamps', till.stampBody(right, { orderId }))).toBe(
      'already_stamped',
    );
    // A manager needs no second PIN. An owner by email neither.
    const manager = await shop.till('manager');
    await manager.ok('POST', `/stamps/${third.id}/take-back`, { id: id(), reason: 'mistake' });
    await shop.owner.ok('POST', `/stamps/${second.id}/take-back`, { id: id(), reason: 'misuse' });
    expect((await till.card(right)).stamps).toBe(0);
  });

  test('a stamp that filled the card takes the unused reward along, and the others stay', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 3 } });
    const manager = await shop.till('manager');
    const cardId = await shop.newCard();
    const [first] = [await manager.stamp(cardId), await manager.stamp(cardId)];
    await manager.stamp(cardId);
    const back = { id: id(), reason: 'given_twice' };
    const { card } = await manager.ok('POST', `/stamps/${first.id}/take-back`, back);
    expect(card).toMatchObject({ stamps: 2, rewards: [] });
    expect((await manager.stamp(cardId)).earned).toHaveLength(1);
    expect(await manager.card(cardId)).toMatchObject({ stamps: 0, rewards: [{ state: 'open' }] });
  });

  test('once the reward was used, the next stamp makes up for the one taken back', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const manager = await shop.till('manager');
    const cardId = await shop.newCard();
    const first = await manager.stamp(cardId);
    const { earned } = await manager.stamp(cardId);
    await manager.use(earned[0] ?? '');
    await manager.ok('POST', `/stamps/${first.id}/take-back`, { id: id(), reason: 'misuse' });
    expect((await manager.card(cardId)).stamps).toBe(0);
    await manager.stamp(cardId);
    expect((await manager.card(cardId)).stamps).toBe(0);
    await manager.stamp(cardId);
    expect((await manager.card(cardId)).stamps).toBe(1);
  });

  test('a reward can be taken back until it is used, and its stamps do not come back', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const manager = await shop.till('manager');
    const cardId = await shop.newCard();
    await manager.stamp(cardId);
    const one = (await manager.stamp(cardId)).earned[0] ?? '';
    await manager.ok('POST', `/rewards/${one}/take-back`, { id: id(), reason: 'misuse' });
    expect(await manager.card(cardId)).toMatchObject({ stamps: 0, rewards: [] });
    expect((await manager.use(one)).body.refusal.reason).toBe('taken_back');
    expect((await manager.stamp(cardId)).earned).toEqual([]);
    const two = (await manager.stamp(cardId)).earned[0] ?? '';
    await manager.use(two);
    const late = { id: id(), reason: 'misuse' };
    expect(await manager.refused(`/rewards/${two}/take-back`, late)).toBe('already_used');
  });
});

describe('taking back a reward and its stamps', () => {
  /** A card with this many stamps, three to a reward, and a manager who can take things back. */
  async function filled(count: number) {
    const shop = await world.restaurant({ rules: { stampsNeeded: 3 } });
    const manager = await shop.till('manager');
    const cardId = await shop.newCard();
    const stamps: string[] = [];
    const rewards: string[] = [];
    for (let i = 0; i < count; i++) {
      const { id: stampId, earned } = await manager.stamp(cardId);
      stamps.push(stampId);
      rewards.push(...earned);
    }
    const back = (what: 'stamps' | 'rewards', recordId = '') =>
      manager.ok('POST', `/${what}/${recordId}/take-back`, { id: id(), reason: 'mistake' });
    /** How many honest stamps it takes until the next reward. */
    const untilNext = async () => {
      for (let given = 1; given <= 10; given++) {
        if ((await manager.stamp(cardId)).earned.length > 0) return given;
      }
      return Infinity;
    };
    const openIds = async () => (await manager.card(cardId)).rewards.map((r) => r.id);
    return { manager, cardId, stamps, rewards, back, untilNext, openIds };
  }

  test('ends the same in both orders: the next reward takes three stamps', async () => {
    const stampsFirst = await filled(3);
    for (const stamp of stampsFirst.stamps) await stampsFirst.back('stamps', stamp);
    expect(await stampsFirst.openIds()).toEqual([]);
    expect(await stampsFirst.untilNext()).toBe(3);

    const rewardFirst = await filled(3);
    await rewardFirst.back('rewards', rewardFirst.rewards[0]);
    for (const stamp of rewardFirst.stamps) await rewardFirst.back('stamps', stamp);
    expect(await rewardFirst.untilNext()).toBe(3);
  });

  test('leaves an honest reward alone, whichever of the two was taken back', async () => {
    for (const [wrong, honest] of [
      [0, 1],
      [1, 0],
    ] as const) {
      const card = await filled(6);
      await card.back('rewards', card.rewards[wrong]);
      for (const stamp of card.stamps.slice(wrong * 3, wrong * 3 + 3)) {
        await card.back('stamps', stamp);
        expect(await card.openIds()).toEqual([card.rewards[honest]]);
      }
      expect(await card.untilNext()).toBe(3);
    }
  });

  test('a stamp takes the reward along that it had filled, not another one', async () => {
    const card = await filled(6);
    await card.back('stamps', card.stamps[0]);
    expect(await card.openIds()).toEqual([card.rewards[1]]);
    expect((await card.manager.card(card.cardId)).stamps).toBe(2);
  });

  test('a stamp given after the reward was taken back still counts, and stops when taken back', async () => {
    const card = await filled(3);
    await card.back('rewards', card.rewards[0]);
    const later = await card.manager.stamp(card.cardId);
    expect(later.card.stamps).toBe(1);
    await card.back('stamps', card.stamps[0]);
    expect((await card.manager.card(card.cardId)).stamps).toBe(1);
    await card.back('stamps', later.id);
    expect((await card.manager.card(card.cardId)).stamps).toBe(0);
    expect(await card.untilNext()).toBe(3);
  });

  test('a stamp that made up for one taken back fills no reward', async () => {
    const card = await filled(3);
    await card.manager.use(card.rewards[0] ?? '');
    await card.back('stamps', card.stamps[0]);
    const makesUp = await card.manager.stamp(card.cardId);
    expect(await card.untilNext()).toBe(3);
    const [second] = await card.openIds();
    await card.back('rewards', second);
    // It is not one of the three that went with the second reward, so without it one is owed again.
    await card.back('stamps', makesUp.id);
    expect(await card.untilNext()).toBe(4);
  });
});

describe('the birthday treat', () => {
  const at = (time: string) => (world.clock.now = new Date(`${time}+05:30`));

  test('is given once a year, from the birthday on, and ends', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const cardId = await shop.newCard({ name: 'Meera', birthday: '12-30' });
    const path = `/cards/${cardId}/birthday-treat`;
    at('2026-12-29T23:00:00');
    expect((await till.card(cardId)).birthdayTreat).toBe(false);
    expect(await till.refused(path, { id: id() })).toBe('not_birthday');
    at('2026-12-30T00:30:00');
    expect((await till.card(cardId)).birthdayTreat).toBe(true);
    const body = { id: id() };
    await till.ok('POST', path, body);
    const { card } = await till.ok('POST', path, body);
    expect(card).toMatchObject({
      stamps: 0,
      birthdayTreat: false,
      rewards: [{ id: body.id, kind: 'birthday', words: 'A free dessert', lastDay: '2027-01-05' }],
    });
    at('2027-01-04T12:00:00');
    expect(await till.refused(path, { id: id() })).toBe('already_given');
    at('2027-01-06T12:00:00');
    expect((await till.use(body.id)).body.refusal.reason).toBe('expired');
    at('2027-12-30T12:00:00');
    await till.ok('POST', path, { id: id() });
    expect(await shop.rows('rewards')).toHaveLength(2);
  });

  test('two devices at once give one, and a changed birthday brings no second', async () => {
    const shop = await world.restaurant();
    const [one, two] = [await shop.till(), await shop.till()];
    const cardId = await shop.newCard({ name: 'Meera', birthday: '12-30' });
    const path = `/cards/${cardId}/birthday-treat`;
    at('2026-12-30T12:00:00');
    const answers = await Promise.all([one, two].map((t) => t.call('POST', path, { id: id() })));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    await one.ok('PUT', `/cards/${cardId}/birthday`, { birthday: '01-02' });
    at('2027-01-02T12:00:00');
    expect(await one.refused(path, { id: id() })).toBe('already_given');
  });

  test('knows the day and the month, never the year', async () => {
    const shop = await world.restaurant();
    const cardId = await shop.newCard();
    const put = (birthday: unknown) =>
      shop.owner.call('PUT', `/cards/${cardId}/birthday`, { birthday });
    for (const wrong of ['1990-05-14', '14-05', '02-30', '13-01', '5-14', '']) {
      expect([400, 422], wrong).toContain((await put(wrong)).status);
    }
    expect((await put('02-29')).body.card.birthday).toBe('02-29');
    await expect(
      world.superuser(`UPDATE dk_punch_card_cards SET birthday = '1990-05-14' WHERE id = $1`, [
        cardId,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    // The log says that it changed, not to what.
    const log = await world.superuser(
      `SELECT details FROM activity_log WHERE tenant_id = $1 AND action = 'stamps.birthday_changed'`,
      [shop.tenantId],
    );
    expect(log).toEqual([{ details: {} }]);
    expect((await put(null)).body.card.birthday).toBeNull();
    const none = await shop.owner.refused(`/cards/${cardId}/birthday-treat`, { id: id() });
    expect(none).toBe('no_birthday');
  });
});

describe('deleting a customer', () => {
  test('empties what is held about them, closes the card, and keeps the others', async () => {
    const [shop, other] = [await world.restaurant(), await world.restaurant()];
    const till = await shop.till();
    const cardId = await shop.newCard({ name: 'Meera', birthday: '05-14' });
    const kept = await shop.newCard({ name: 'Ravi', birthday: '06-15' });
    await till.stamp(cardId, { reference: 'MEERA 12' });
    await till.stamp(kept, { reference: 'RAVI 13' });
    const link = await till.ok('POST', `/cards/${cardId}/link`, {});
    expect((await shop.open(link.place, link.card)).status).toBe(200);
    const foreign = await other.newCard({ name: 'Gita', birthday: '07-16' });

    await shop.deleteCustomer(cardId);
    const cards = await shop.rows<{ id: string; birthday: string | null }>('cards');
    expect(new Map(cards.map((c) => [c.id, c.birthday]))).toEqual(
      new Map([
        [cardId, null],
        [kept, '06-15'],
      ]),
    );
    const stamps = await shop.rows<{ card_id: string; reference: string | null }>('stamps');
    expect(new Map(stamps.map((s) => [s.card_id, s.reference]))).toEqual(
      new Map([
        [cardId, null],
        [kept, 'RAVI 13'],
      ]),
    );
    expect((await other.owner.card(foreign)).birthday).toBe('07-16');
    expect((await shop.open(link.place, link.card)).status).toBe(404);
    expect(await till.card(cardId)).toMatchObject({ name: null, deleted: true, birthday: null });
    for (const [method, path, body] of [
      ['POST', '/stamps', till.stampBody(cardId, { reference: 'B-9' })],
      ['PUT', `/cards/${cardId}/birthday`, { birthday: '05-14' }],
      ['POST', `/cards/${cardId}/birthday-treat`, { id: id() }],
    ] as const) {
      expect((await till.call(method, path, body)).status, path).toBe(404);
    }
  });

  test('does not free the bill number for a second stamp on the same day', async () => {
    const shop = await world.restaurant();
    const manager = await shop.till('manager');
    const [x, y, z] = [
      await shop.newCard(),
      await shop.newCard({ name: 'Ravi' }),
      await shop.newCard({ name: 'Gita' }),
    ];
    const reference = 'B-1';
    const takeBack = (stampId: string) =>
      manager.ok('POST', `/stamps/${stampId}/take-back`, { id: id(), reason: 'wrong_card' });
    await takeBack((await manager.stamp(x, { reference })).id);
    const second = await manager.stamp(y, { reference });
    const third = () => manager.refused('/stamps', manager.stampBody(z, { reference }));
    expect(await third()).toBe('already_stamped');
    await shop.deleteCustomer(x);
    expect(await third()).toBe('already_stamped');
    // Once the one that counts is taken back, there is room for one again.
    await takeBack(second.id);
    await manager.stamp(z, { reference });
    expect(await third()).toBe('already_stamped');
  });

  test('at the same moment as a stamp or a birthday leaves nothing behind', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    for (let i = 0; i < 6; i++) {
      const cardId = await shop.newCard();
      const customerId = await shop.customerOf(cardId);
      const [deleted, ...rest] = await Promise.all([
        shop.owner.send('POST', `/api/customers/${customerId}/delete`),
        till.call('POST', '/stamps', till.stampBody(cardId, { reference: `MEERA ${i}` })),
        till.call('PUT', `/cards/${cardId}/birthday`, { birthday: '05-14' }),
      ]);
      expect(deleted.status).toBe(200);
      for (const res of rest) expect([200, 404]).toContain(res.status);
    }
    expect(
      await world.superuser(
        `SELECT k.id FROM dk_punch_card_cards k
         LEFT JOIN dk_punch_card_stamps s ON s.tenant_id = k.tenant_id AND s.card_id = k.id
        WHERE k.tenant_id = $1 AND (k.birthday IS NOT NULL OR s.reference IS NOT NULL)`,
        [shop.tenantId],
      ),
    ).toEqual([]);
  });
});

describe('the records', () => {
  test('cannot be changed or deleted, by the app or by the owner of the tables', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const manager = await shop.till('manager');
    const cardId = await shop.newCard();
    const stamp = await manager.stamp(cardId, { reference: 'B-1' });
    const { earned } = await manager.stamp(cardId);
    await manager.use(earned[0] ?? '');
    await manager.ok('POST', `/stamps/${stamp.id}/take-back`, { id: id(), reason: 'misuse' });
    const changes = {
      rules: 'reward = $2',
      stamps: 'reference = $2',
      rewards: 'words = $2',
      uses: 'confirmed_by = $2',
      taken_back: 'reason = $2',
    };
    for (const role of ['flicker_app', 'postgres'] as const) {
      for (const [table, set] of Object.entries(changes)) {
        for (const [statement, values] of [
          [`UPDATE dk_punch_card_${table} SET ${set} WHERE tenant_id = $1`, [shop.tenantId, 'X']],
          [`DELETE FROM dk_punch_card_${table} WHERE tenant_id = $1`, [shop.tenantId]],
        ] as const) {
          const run = withClient(world.cluster.url(role, 'data'), async (c) => {
            await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [shop.tenantId]);
            return c.query(statement, [...values]);
          });
          await expect(run, `${role} ${statement}`).rejects.toMatchObject({ code: '42501' });
        }
      }
    }
    // Emptying a bill number is only for a customer who was deleted.
    await expect(
      world.superuser(`UPDATE dk_punch_card_stamps SET reference = NULL WHERE tenant_id = $1`, [
        shop.tenantId,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('the dock itself', () => {
  test('works in every state of its switch, and its records match the database', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const cardId = await shop.newCard();
    const { ownerKey } = shop;
    const setSwitch = world.setSwitch;
    // Something open: a reward that was not used yet.
    await shop.owner.stamp(cardId);
    await shop.owner.stamp(cardId);
    const headers = { 'x-email-session': ownerKey };
    const problems = await runDockMatrix({
      dock: world.dock,
      controlDb: world.get().databases.control,
      dataDb: world.get().dataDb,
      tenantId: shop.tenantId,
      resolveSession: async (c) =>
        c.req.header('x-email-session') === undefined
          ? { tenantId: shop.tenantId }
          : world.get().staff.resolveTenantSession(c),
      setDockControl: (dockId, stopped) =>
        withClient(world.cluster.url('postgres', 'control'), async (c) => {
          await c.query(
            `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
             ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
            [dockId, stopped],
          );
        }),
      setTenantDock: setSwitch,
      probeWrite: (app, origin, recordId) =>
        app.request('/api/docks/punch-card/cards', {
          method: 'POST',
          headers: {
            ...headers,
            origin,
            'content-type': 'application/json',
            'x-record-id': recordId,
          },
          body: JSON.stringify({ id: recordId, name: 'Dev' }),
        }),
      probeRead: (app) => app.request('/api/docks/punch-card/cards', { headers }),
      probeSearch: (app, origin, recordId) =>
        app.request('/api/docks/punch-card/cards/find', {
          method: 'POST',
          headers: {
            ...headers,
            origin,
            'content-type': 'application/json',
            'x-record-id': recordId,
          },
          body: JSON.stringify({ customerId: randomUUID() }),
        }),
      readContains: async (res, recordId) => {
        const { cards } = (await res.json()) as { cards: { cardId: string }[] };
        return cards.some((c) => c.cardId === recordId);
      },
    });
    expect(problems).toEqual([]);
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, [
        schema.rules,
        schema.cards,
        schema.stamps,
        schema.rewards,
        schema.uses,
        schema.takenBack,
      ]),
    );
    expect(drift).toEqual([]);
  });

  test('switched off, cards stay readable and nothing changes', async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const till = await shop.till();
    const cardId = await shop.newCard();
    const first = await till.stamp(cardId);
    const { earned } = await till.stamp(cardId);
    const off = await shop.owner.send('POST', '/api/docks/punch-card/disable', {});
    expect(off.status).toBe(409);
    expect(await off.json()).toMatchObject({
      openItemsTotal: 1,
      openItems: [{ kind: 'reward', id: earned[0], label: 'A free filter coffee' }],
    });
    await shop.turn('punch-card', false);
    expect((await till.card(cardId)).rewards).toHaveLength(1);
    expect((await till.ok('GET', `/cards/${cardId}/stamps`)).total).toBe(2);
    for (const [path, body] of [
      ['/stamps', till.stampBody(cardId, { reference: 'B-9' })],
      [`/rewards/${earned[0]}/use`, { id: id(), personConfirmed: true }],
      [`/stamps/${first.id}/take-back`, { id: id(), reason: 'misuse' }],
      ['/rules', { id: id(), ...RULES }],
    ] as const) {
      expect((await shop.owner.call('POST', path, body)).status, path).toBe(403);
    }
  });

  test('another restaurant sees and changes nothing', async () => {
    const [a, b] = [
      await world.restaurant({ rules: { stampsNeeded: 2 } }),
      await world.restaurant({ rules: { stampsNeeded: 2 } }),
    ];
    const cardId = await a.newCard();
    const stamp = await a.owner.stamp(cardId, { reference: 'B-1' });
    const { earned } = await a.owner.stamp(cardId);
    const { code, customerId } = await a.owner.card(cardId);
    expect(await b.owner.ok('GET', '/cards')).toMatchObject({ cards: [], total: 0 });
    expect((await b.owner.call('GET', `/cards/${cardId}`)).status).toBe(404);
    for (const path of [`/cards/${cardId}/stamps`, `/cards/${cardId}/rewards`]) {
      expect((await b.owner.ok('GET', path)).total).toBe(0);
    }
    for (const wanted of [{ code }, { customerId }]) {
      expect((await b.owner.ok('POST', '/cards/find', wanted)).card).toBeNull();
    }
    for (const [method, path, body] of [
      ['POST', '/stamps', b.owner.stampBody(cardId, { reference: 'B-9' })],
      ['POST', '/stamps', { id: id(), card: { code }, reference: 'B-9' }],
      ['POST', '/cards', { id: id(), customerId }],
      ['PUT', `/cards/${cardId}/birthday`, { birthday: '05-14' }],
      ['POST', `/cards/${cardId}/link`, {}],
      ['POST', `/cards/${cardId}/birthday-treat`, { id: id() }],
      ['POST', `/rewards/${earned[0]}/use`, { id: id(), personConfirmed: true }],
      ['POST', `/rewards/${earned[0]}/take-back`, { id: id(), reason: 'misuse' }],
      ['POST', `/stamps/${stamp.id}/take-back`, { id: id(), reason: 'misuse' }],
    ] as const) {
      expect((await b.owner.call(method, path, body)).status, path).toBe(404);
    }
    // The same bill number is free in the other restaurant.
    await b.owner.stamp(await b.newCard(), { reference: 'B-1' });
    expect(await a.owner.card(cardId)).toMatchObject({ stamps: 0, rewards: [{ state: 'open' }] });
  });

  test("the owner's download has the cards, stamps, rewards, uses and what was taken back", async () => {
    const shop = await world.restaurant({ rules: { stampsNeeded: 2 } });
    const cardId = await shop.newCard({ name: 'Meera', birthday: '05-14' });
    const stamp = await shop.owner.stamp(cardId, { reference: 'B-77' });
    const { earned } = await shop.owner.stamp(cardId);
    await shop.owner.use(earned[0] ?? '');
    await shop.owner.ok('POST', `/stamps/${stamp.id}/take-back`, { id: id(), reason: 'misuse' });
    const res = await shop.owner.send('POST', '/api/export', {});
    expect(res.status).toBe(200);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const file = (name: string) =>
      strFromU8(files[`dk_punch_card_${name}.csv`] ?? new Uint8Array());
    expect(file('rules')).toContain('A free filter coffee');
    expect(file('cards')).toContain('05-14');
    expect(file('stamps')).toContain('B-77');
    expect(file('rewards')).toContain('A free filter coffee');
    expect(file('uses')).toContain(earned[0]);
    expect(file('taken_back')).toContain('misuse');
  });
});

describe('a guest on their own phone at a table', () => {
  const at = async (code: string) => {
    const origin = 'https://app.flicker.example.com';
    const app = world.get().app;
    const started = await app.request('/api/visits', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-record-id': id() },
      body: JSON.stringify({ code }),
    });
    expect(started.status).toBe(201);
    const cookie = (started.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const { visitId } = (await started.json()) as { visitId: string };
    return {
      visitId,
      start: async (body: object, visit = visitId) => {
        const res = await app.request(`/api/visits/${visit}/docks/punch-card/cards`, {
          method: 'POST',
          headers: { origin, cookie, 'content-type': 'application/json', 'x-record-id': id() },
          body: JSON.stringify(body),
        });
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return { status: res.status, body: (await res.json()) as any };
      },
    };
  };
  const here = async (code: string) => {
    const res = await world.get().app.request(`/api/public/${code}/docks/punch-card/here`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as any };
  };
  const codeOf = async (shop: Awaited<ReturnType<typeof world.restaurant>>) => {
    const cardId = await shop.newCard();
    return shop.owner.ok('POST', `/cards/${cardId}/link`, {}) as Promise<{
      place: string;
      card: string;
    }>;
  };

  test('starts one empty card in a visit, and staff can stamp it', async () => {
    const shop = await world.restaurant();
    const { place, card: other } = await codeOf(shop);
    const phone = await at(place);
    const first = await phone.start({ name: ' Asha ' });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ place, card: expect.stringMatching(/^[0-9a-z]{16}$/) });
    expect(first.body.card).not.toBe(other);
    // Twice, and both at once: the same card, under the first name.
    const more = await Promise.all([phone.start({ name: 'Asha' }), phone.start({ name: 'Ravi' })]);
    expect(more.map((m) => m.body)).toEqual([first.body, first.body]);
    expect(await shop.rows('cards')).toHaveLength(2);

    const till = await shop.till();
    const { card } = await till.ok('POST', '/cards/find', { code: first.body.card });
    expect(card).toMatchObject({ name: 'Asha', hasPhone: false, stamps: 0 });
    await till.stamp(card.cardId);
    const open = await shop.open(place, first.body.card);
    const page = (await open.json()) as { mark: string; card: { stamps: number } };
    expect(page.card.stamps).toBe(1);
    // By this the phone knows at the table which card is from here.
    expect((await here(place)).body.restaurant).toBe(page.mark);
    expect(JSON.stringify(page)).not.toContain('Asha');

    // Another phone at the same table has its own.
    const second = await (await at(place)).start({ name: 'Asha' });
    expect(second.body.card).not.toBe(first.body.card);
  });

  test('a phone number is refused, so nobody reaches the card of somebody else with one', async () => {
    const shop = await world.restaurant();
    const theirs = await shop.newCard({ name: 'Ravi', phone: '90000 12345' });
    const { place } = await codeOf(shop);
    const phone = await at(place);
    const before = (await shop.rows('cards')).length;
    for (const body of [
      { name: 'Ravi', phone: '9000012345' },
      { phone: '9000012345' },
      { name: 'Ravi', customerId: await shop.customerOf(theirs) },
      { name: 'Ravi', id: theirs },
      { name: '  ' },
      // Nor as the name, which staff read who may not see numbers.
      { name: '9000012345' },
      { name: 'Ravi +91 90000-12345' },
      { name: '९००००१२३४५' },
      {},
    ]) {
      expect((await phone.start(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await shop.rows('cards')).toHaveLength(before);
    // A digit or two in a name is fine, and somebody else's name gives an empty card of one's own.
    await shop.owner.stamp(theirs);
    const { status, body } = await phone.start({ name: 'Ravi 22' });
    expect(status).toBe(200);
    const page = (await (await shop.open(place, body.card)).json()) as { card: { stamps: number } };
    expect(page.card.stamps).toBe(0);
    expect(await shop.rows('cards')).toHaveLength(before + 1);
  });

  test('no restaurant reaches another, and a deleted guest is not brought back', async () => {
    const [mine, theirs] = [await world.restaurant(), await world.restaurant()];
    const [a, b] = [await codeOf(mine), await codeOf(theirs)];
    expect((await here(a.place)).body.restaurant).not.toBe((await here(b.place)).body.restaurant);
    const [phone, stranger] = [await at(a.place), await at(b.place)];
    // Somebody else's visit, with this phone's own cookie.
    expect([401, 403, 404]).toContain(
      (await phone.start({ name: 'Asha' }, stranger.visitId)).status,
    );
    const { body } = await phone.start({ name: 'Asha' });
    expect(await theirs.rows('cards')).toHaveLength(1);
    expect((await theirs.open(b.place, body.card)).status).toBe(404);

    const { card } = await mine.owner.ok('POST', '/cards/find', { code: body.card });
    await mine.deleteCustomer(card.cardId);
    expect((await phone.start({ name: 'Asha' })).status).toBe(404);
    expect((await mine.open(a.place, body.card)).status).toBe(404);
  });

  test('nothing is offered without rules, while stamps are paused, or with the dock off', async () => {
    const shop = await world.restaurant();
    const { place } = await codeOf(shop);
    const phone = await at(place);
    expect((await here(place)).body.offer).toEqual({
      ...{ stampsNeeded: 3, reward: 'A free filter coffee', theme: 'plain' },
    });
    await shop.setRules({ active: false });
    expect((await here(place)).body.offer).toBeNull();
    expect((await phone.start({ name: 'Asha' })).status).toBe(409);
    await shop.turn('punch-card', false);
    expect((await here(place)).status).toBe(403);
    expect((await phone.start({ name: 'Asha' })).status).toBe(403);
    expect(await shop.rows('cards')).toHaveLength(1);
  });
});
