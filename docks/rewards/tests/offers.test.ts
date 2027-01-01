import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { rewardsWorld } from './world';

const world = rewardsWorld();
const at = (text: string) => {
  world.clock.now = new Date(text);
};
const percent = (value: number) => ({ discount: { type: 'percent', value } });
const amount = (value: number) => ({ discount: { type: 'amount', value } });
const names = (choices: { offers: { name: string }[] }) => choices.offers.map((o) => o.name);

/** An accepted order of Rs 100 that was begun then. */
const order = async (begunAt: string): Promise<string> => {
  const orderId = randomUUID();
  await world.orders().calls.takeOrder({
    ...{ changeId: randomUUID(), orderId, channel: 'parcel', place: null, note: null },
    lines: [
      {
        ...{ lineId: randomUUID(), itemId: null, categoryId: null, name: 'Thali' },
        ...{ variantName: null, choices: [], parts: [], amount: { unit: 'piece', count: 1 } },
        ...{ unitPaise: 10_000, linePaise: 10_000, taxClass: null, note: null },
        ...{ course: null, hold: false },
      },
    ],
    begunAt,
  });
  return orderId;
};

describe('an offer', () => {
  test('is shown when it fits the bill, the best one in front, and comes off it', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const ten = await shop.offer(percent(10));
    await shop.offer({ ...amount(7_500), name: 'Rs 75 off', minSpendPaise: 50_000 });
    expect(names(await till.choices(49_999))).toEqual(['Ten percent off']);
    expect((await till.choices(60_000)).offers).toMatchObject([
      { name: 'Rs 75 off', amountPaise: 7_500 },
      { offerId: ten, name: 'Ten percent off', amountPaise: 6_000 },
    ]);
    const pick = await till.pick(60_000, { offerId: ten });
    expect(pick).toMatchObject({ type: 'percent', value: 10, amountPaise: 6_000 });
    const billId = await shop.billWith(pick);
    expect(await till.ok('GET', `/bills/${billId}`)).toMatchObject({
      ...{ guest: null, hasOffer: true },
    });
    expect((await shop.owner.ok('GET', '/offers')).offers).toMatchObject([
      { name: 'Rs 75 off', used: 0 },
      { name: 'Ten percent off', used: 1 },
    ]);
  });

  test('has a highest amount, and is never more than the bill', async () => {
    const shop = await world.restaurant();
    const offerId = await shop.offer({ ...percent(50), mostPaise: 10_000 });
    const pick = await shop.owner.pick(100_000, { offerId });
    expect(pick).toMatchObject({ type: 'amount', value: 10_000, amountPaise: 10_000 });
    const big = await shop.offer(amount(50_000));
    expect((await shop.owner.pick(20_000, { offerId: big })).amountPaise).toBe(20_000);
  });

  test('has its days, and can be switched off', async () => {
    const shop = await world.restaurant();
    const terms = { ...percent(10), firstDay: '2026-12-29', lastDay: '2026-12-30' };
    const offerId = await shop.offer(terms);
    expect(await shop.owner.cannotPick(10_000, { offerId })).toBe('offer_not_yet');
    at('2026-12-30T06:30:00Z');
    await shop.owner.pick(10_000, { offerId });
    at('2026-12-31T06:30:00Z');
    expect(await shop.owner.cannotPick(10_000, { offerId })).toBe('offer_ended');
    await shop.offer({ ...percent(10), active: false }, offerId);
    expect(await shop.owner.cannotPick(10_000, { offerId })).toBe('offer_off');
    expect(names(await shop.owner.choices(10_000))).toEqual([]);
  });

  test('after every three visits is there once for each three', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const offerId = await shop.offer({ ...percent(20), everyVisits: 3 });
    const about = { customerId: guest };
    expect(await shop.owner.cannotPick(10_000, { offerId })).toBe('guest_needed');
    await shop.owner.note(guest, shop.bill(10_000));
    await shop.owner.note(guest, shop.bill(10_000));
    expect(await shop.owner.cannotPick(10_000, { offerId }, about)).toBe('too_few_visits');
    await shop.owner.note(guest, shop.bill(10_000));
    const first = await shop.owner.pick(10_000, { offerId }, about);
    await shop.billWith(first);
    expect(await shop.owner.guest(guest)).toMatchObject({ visits: 4 });
    expect(await shop.owner.cannotPick(10_000, { offerId }, about)).toBe('too_few_visits');
  });
});

describe('a coupon', () => {
  test('needs its code, which is written in any way, and is never listed', async () => {
    const shop = await world.restaurant();
    await shop.offer({ ...percent(15), kind: 'coupon', code: 'diwali 15', name: 'Diwali' });
    expect(names(await shop.owner.choices(10_000))).toEqual([]);
    expect(await shop.owner.cannotPick(10_000, { code: 'DIWALI51' })).toBe('code_unknown');
    const pick = await shop.owner.pick(10_000, { code: ' Diwali-15 ' });
    expect(pick).toMatchObject({ name: 'Diwali', amountPaise: 1_500 });
    const again = { id: randomUUID(), kind: 'coupon', code: 'DIWALI15', active: true };
    expect(
      await shop.owner.refused(`/offers/${randomUUID()}`, { ...again, name: 'B', ...percent(1) }),
    ).toBe('code_taken');
  });

  test('is not told to a cashier, and its id alone takes nothing off', async () => {
    const shop = await world.restaurant();
    const offerId = await shop.offer({ ...percent(50), kind: 'coupon', code: 'SECRET50' });
    const till = await shop.till();
    expect((await till.call('GET', '/offers')).status).toBe(403);
    const pick = { id: randomUUID(), subtotalPaise: 10_000, what: { offerId } };
    for (const person of [till, shop.owner]) {
      expect((await person.call('POST', '/picks', pick)).status).toBe(404);
    }
    const wrong = { ...pick, id: randomUUID(), what: { code: 'SECRET' } };
    const seen = [
      await till.call('POST', '/choices', { subtotalPaise: 10_000 }),
      await till.call('GET', '/ready'),
      await till.call('GET', '/points'),
      await till.call('POST', '/picks', wrong),
    ];
    expect(JSON.stringify(seen.map((r) => r.body))).not.toContain('SECRET50');
    expect((await till.pick(10_000, { code: 'secret50' })).amountPaise).toBe(5_000);
  });

  test('with a limit cannot be used more often, also from two tills at once', async () => {
    const shop = await world.restaurant();
    await shop.offer({ ...percent(15), kind: 'coupon', code: 'FIRST2', totalLimit: 2 });
    const picks = [];
    for (let i = 0; i < 4; i += 1) picks.push(await shop.owner.pick(10_000, { code: 'FIRST2' }));
    const billIds = picks.map(() => randomUUID());
    const answers = await Promise.all(picks.map((p, i) => shop.putOn(p, billIds[i] ?? '')));
    expect(answers.toSorted()).toEqual(['offer_ended', 'offer_ended', 'ok', 'ok']);
    expect(await shop.owner.cannotPick(10_000, { code: 'FIRST2' })).toBe('offer_used_up');
    // A bill that is void gives its use back.
    const used = billIds[answers.indexOf('ok')] ?? '';
    shop.bill(8_500, { billId: used });
    await shop.changeBill(used, { isVoid: true });
    await shop.owner.pick(10_000, { code: 'FIRST2' });
  });

  test('once for each guest asks who it is', async () => {
    const shop = await world.restaurant();
    const [one, two] = [await shop.newGuest('Asha'), await shop.newGuest('Ravi')];
    await shop.offer({ ...percent(15), kind: 'coupon', code: 'HELLO', guestLimit: 1 });
    expect(await shop.owner.cannotPick(10_000, { code: 'HELLO' })).toBe('guest_needed');
    await shop.billWith(await shop.owner.pick(10_000, { code: 'HELLO' }, { customerId: one }));
    expect(await shop.owner.cannotPick(10_000, { code: 'HELLO' }, { customerId: one })).toBe(
      'offer_used',
    );
    await shop.owner.pick(10_000, { code: 'HELLO' }, { customerId: two });
  });
});

describe('a happy hour', () => {
  /** Monday to Friday, 3 to 6. */
  const hours = { days: [0, 1, 2, 3, 4], fromMinute: 900, toMinute: 1080 };
  const happy = { ...percent(20), kind: 'happy_hour', name: 'Happy hour', hours };

  test('is there in its hours, in India, on its days', async () => {
    const shop = await world.restaurant();
    const offerId = await shop.offer(happy);
    expect(await shop.owner.cannotPick(10_000, { offerId })).toBe('not_in_hours');
    at('2026-12-28T09:30:00Z');
    expect(names(await shop.owner.choices(10_000))).toEqual(['Happy hour']);
    at('2026-12-28T12:30:00Z');
    expect(names(await shop.owner.choices(10_000))).toEqual([]);
    at('2026-12-27T10:30:00Z');
    expect(names(await shop.owner.choices(10_000))).toEqual([]);
  });

  test('goes by when the food was ordered, not by when the bill is made', async () => {
    const shop = await world.restaurant();
    await shop.offer(happy);
    const [inTime, late] = [
      await order('2026-12-28T12:20:00.000Z'),
      await order('2026-12-28T12:40:00.000Z'),
    ];
    at('2026-12-28T13:30:00Z');
    expect(names(await shop.owner.choices(10_000, { orderIds: [inTime] }))).toEqual(['Happy hour']);
    expect(names(await shop.owner.choices(20_000, { orderIds: [inTime, late] }))).toEqual([]);
  });
});

describe('a choice made in the happy hour', () => {
  const hours = { days: [0, 1, 2, 3, 4], fromMinute: 900, toMinute: 1080 };
  const happy = { ...percent(20), kind: 'happy_hour', name: 'Happy hour', hours };
  const orderIdsOf = (...orderIds: string[]) => ({ orderIds });

  test('goes only on the orders that it was made for', async () => {
    const shop = await world.restaurant();
    const offerId = await shop.offer(happy);
    const early = await order('2026-12-28T12:10:00.000Z');
    const late = await order('2026-12-28T12:45:00.000Z');
    // 5.50 pm.
    at('2026-12-28T12:20:00Z');
    const typed = await shop.owner.pick(10_000, { offerId });
    const forEarly = await shop.owner.pick(10_000, { offerId }, orderIdsOf(early));
    // 7 pm.
    at('2026-12-28T13:30:00Z');
    const putOn = (pick: typeof typed, ...orderIds: string[]) =>
      shop.putOn(pick, randomUUID(), [], { orderIds });
    expect(await putOn(typed, late)).toBe('offer_changed');
    expect(await putOn(forEarly, late)).toBe('offer_changed');
    expect(await putOn(forEarly, early, late)).toBe('offer_changed');
    expect(await putOn(forEarly)).toBe('offer_changed');
    expect(await putOn(forEarly, early)).toBe('ok');
    expect(await shop.owner.cannotPick(10_000, { offerId }, orderIdsOf(late))).toBe('not_in_hours');
  });

  test('the same orders in another order are the same', async () => {
    const shop = await world.restaurant();
    const offerId = await shop.offer(happy);
    const ids = [
      await order('2026-12-28T12:10:00.000Z'),
      await order('2026-12-28T12:15:00.000Z'),
    ].sort();
    at('2026-12-28T12:20:00Z');
    const pick = await shop.owner.pick(20_000, { offerId }, { orderIds: ids.toReversed() });
    expect(await shop.putOn(pick, randomUUID(), [], { orderIds: ids })).toBe('ok');
  });
});

describe('on a bill', () => {
  test('only what was chosen can come off, once, and not long after', async () => {
    const shop = await world.restaurant();
    const offerId = await shop.offer(percent(10));
    const pick = await shop.owner.pick(10_000, { offerId });
    const billId = randomUUID();
    const other = (changes: object) => shop.putOn(pick, billId, [], changes);
    expect(await other({ subtotalPaise: 10_001 })).toBe('offer_changed');
    expect(await other({ discount: { type: 'percent', value: 11 } })).toBe('offer_changed');
    expect(await other({ discount: { type: 'amount', value: 10 } })).toBe('offer_changed');
    expect(await other({ pickId: randomUUID() })).toBe('offer_changed');
    expect(await shop.putOn(pick, billId)).toBe('ok');
    expect(await shop.putOn(pick, randomUUID())).toBe('offer_ended');
    const old = await shop.owner.pick(10_000, { offerId });
    at('2026-12-28T09:00:00Z');
    expect(await shop.putOn(old, randomUUID())).toBe('offer_changed');
  });

  test('an offer that changed since is chosen again', async () => {
    const shop = await world.restaurant();
    const offerId = await shop.offer(percent(10));
    const pick = await shop.owner.pick(10_000, { offerId });
    await shop.offer(percent(5), offerId);
    expect(await shop.putOn(pick, randomUUID())).toBe('offer_changed');
  });

  test('a pick of another restaurant is nothing here', async () => {
    const [shop, other] = [await world.restaurant(), await world.restaurant()];
    const pick = await other.owner.pick(10_000, { offerId: await other.offer(percent(10)) });
    expect(await shop.putOn(pick, randomUUID())).toBe('offer_changed');
  });

  test('a correction can keep the same one, or leaves it free', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    await shop.offer({ ...percent(10), kind: 'coupon', code: 'ONCE', guestLimit: 1 });
    const about = { customerId: guest };
    const first = await shop.billWith(await shop.owner.pick(10_000, { code: 'ONCE' }, about));
    expect(await shop.owner.cannotPick(20_000, { code: 'ONCE' }, about)).toBe('offer_used');
    const correcting = { ...about, correctsBillId: first };
    const pick = await shop.owner.pick(20_000, { code: 'ONCE' }, correcting);
    const second = await shop.correct(first, 18_000, pick);
    expect(await shop.owner.ok('GET', `/bills/${second}`)).toMatchObject({
      ...{ hasOffer: true, earned: 18 },
    });
    expect(await shop.owner.guest(guest)).toMatchObject({ visits: 1, points: 18 });
    await shop.correct(second, 20_000);
    await shop.owner.pick(20_000, { code: 'ONCE' }, about);
  });

  test('points of the corrected bill can be used on the new one', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    await shop.owner.note(guest, shop.bill(100_000));
    await shop.setRules({ active: false });
    const about = { customerId: guest };
    const first = await shop.billWith(await shop.owner.pick(50_000, { points: 100 }, about));
    expect((await shop.owner.guest(guest)).points).toBe(0);
    const correcting = { ...about, correctsBillId: first };
    expect((await shop.owner.choices(40_000, correcting)).points.has).toBe(100);
    const pick = await shop.owner.pick(40_000, { points: 60 }, correcting);
    await shop.correct(first, 37_000, pick);
    expect((await shop.owner.guest(guest)).points).toBe(40);
  });

  test('a refund of everything frees the offer, a part of it does not', async () => {
    const shop = await world.restaurant();
    const offerId = await shop.offer({ ...percent(10), totalLimit: 1 });
    const billId = await shop.billWith(await shop.owner.pick(10_000, { offerId }));
    await shop.changeBill(billId, { refundedPaise: 1_000 });
    expect(await shop.owner.cannotPick(10_000, { offerId })).toBe('offer_used_up');
    await shop.changeBill(billId, { refundedPaise: 9_000 });
    await shop.owner.pick(10_000, { offerId });
  });

  test('a guest whose bill has an offer is changed by correcting the bill', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const offerId = await shop.offer(percent(10));
    const pick = await shop.owner.pick(10_000, { offerId }, { customerId: guest });
    const billId = await shop.billWith(pick);
    const { visitId } = await shop.owner.ok('GET', `/bills/${billId}`);
    const remove = { id: randomUUID(), reason: 'wrong_guest' };
    expect(await shop.owner.refused(`/visits/${visitId}/remove`, remove)).toBe('offer_on_bill');
  });
});
