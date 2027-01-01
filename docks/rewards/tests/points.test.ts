import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { rewardsWorld } from './world';

const world = rewardsWorld();
const at = (text: string) => {
  world.clock.now = new Date(text);
};

describe('points for a bill', () => {
  test('come at once when it is paid, and only once', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const guest = await shop.newGuest();
    expect(await till.guest(guest)).toBeNull();
    const billId = shop.bill(25_990);
    const { guest: seen, visitId } = await till.note(guest, billId);
    expect(seen).toMatchObject({ name: 'Meera', points: 25, worthPaise: 1_250, visits: 1 });
    expect((await till.note(guest, billId)).visitId).toBe(visitId);
    await shop.tell('payments.bill.paid', billId);
    await shop.tell('billing.bill.issued', billId);
    expect(await till.guest(guest)).toMatchObject({ points: 25, visits: 1 });
    expect(await till.ok('GET', `/bills/${billId}`)).toMatchObject({
      ...{ visitId, earned: 25, hasOffer: false },
      guest: { name: 'Meera' },
    });
  });

  test('wait until it is paid', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const billId = shop.bill(10_000, { paid: false });
    expect((await shop.owner.note(guest, billId)).guest.points).toBe(0);
    await shop.tell('billing.bill.issued', billId);
    expect((await shop.owner.guest(guest)).points).toBe(0);
    world.payments().paid.add(billId);
    await shop.tell('payments.bill.paid', billId);
    expect((await shop.owner.guest(guest)).points).toBe(10);
  });

  test('come at once in a restaurant without Payments', async () => {
    const shop = await world.restaurant({ docks: ['billing'] });
    world.payments().setSwitch('off');
    const guest = await shop.newGuest();
    const { guest: seen } = await shop.owner.note(guest, shop.bill(10_000, { paid: false }));
    expect(seen.points).toBe(10);
  });

  test('do not come before the restaurant set them, or while they are off', async () => {
    const shop = await world.restaurant({ rules: null });
    const guest = await shop.newGuest();
    expect((await shop.owner.ok('GET', '/points')).rules).toBeNull();
    await shop.owner.note(guest, shop.bill(10_000));
    await shop.setRules({ active: false });
    await shop.owner.note(guest, shop.bill(10_000));
    expect(await shop.owner.guest(guest)).toMatchObject({ points: 0, visits: 2 });
  });

  test('a bill belongs to one guest, and a wrong one is taken off with a manager', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const [wrong, right] = [await shop.newGuest('Asha'), await shop.newGuest('Ravi')];
    const billId = shop.bill(10_000);
    const { visitId } = await till.note(wrong, billId);
    const note = { id: randomUUID(), customerId: right, billId };
    expect(await till.refused('/visits', note)).toBe('other_guest');
    const remove = { id: randomUUID(), reason: 'wrong_guest' };
    const path = `/visits/${visitId}/remove`;
    expect(await till.refused(path, remove)).toBe('needs_approval');
    const approvalId = await shop.approve(till, visitId);
    await till.ok('POST', path, { ...remove, approvalId });
    // Sent again, it is the same change.
    await till.ok('POST', path, { ...remove, approvalId });
    expect(await till.refused(path, { ...remove, id: randomUUID() })).toBe('already_removed');
    expect(await till.guest(wrong)).toMatchObject({ points: 0, visits: 0 });
    await till.ok('POST', '/visits', note);
    expect(await till.guest(right)).toMatchObject({ points: 10, visits: 1 });
  });

  test('a bill that is void, or is not there, brings nobody anything', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const body = (billId: string) => ({ id: randomUUID(), customerId: guest, billId });
    expect(await shop.owner.refused('/visits', body(randomUUID()))).toBe('bill_missing');
    expect(await shop.owner.refused('/visits', body(shop.bill(100, { isVoid: true })))).toBe(
      'bill_void',
    );
  });
});

describe('when a bill changes', () => {
  test('a refund takes points back, and a void takes the rest', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const billId = shop.bill(50_000);
    await shop.owner.note(guest, billId);
    await shop.changeBill(billId, { refundedPaise: 20_000 });
    expect((await shop.owner.guest(guest)).points).toBe(30);
    // The same news twice changes nothing more.
    await shop.tell('billing.bill.changed', billId);
    expect((await shop.owner.guest(guest)).points).toBe(30);
    await shop.changeBill(billId, { isVoid: true });
    expect(await shop.owner.guest(guest)).toMatchObject({ points: 0, visits: 0 });
  });

  test('a corrected bill keeps its guest, with the points of the new sum', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const first = shop.bill(50_000);
    await shop.owner.note(guest, first);
    const second = await shop.correct(first, 30_000);
    expect(await shop.owner.guest(guest)).toMatchObject({ points: 30, visits: 1 });
    const third = await shop.correct(second, 40_000);
    expect(await shop.owner.guest(guest)).toMatchObject({ points: 40, visits: 1 });
    for (const billId of [first, second, third]) {
      expect((await shop.owner.ok('GET', `/bills/${billId}`)).guest.name).toBe('Meera');
    }
  });

  test('points that were used already are owed, and the next bill pays them', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const first = shop.bill(100_000);
    await shop.owner.note(guest, first);
    const pick = await shop.owner.pick(40_000, { points: 80 }, { customerId: guest });
    expect(pick).toMatchObject({ name: '80 points', type: 'amount', amountPaise: 4_000 });
    await shop.billWith(pick);
    // 100 less 80, and 36 for the Rs 360 that were paid.
    expect((await shop.owner.guest(guest)).points).toBe(56);
    await shop.changeBill(first, { refundedPaise: 100_000 });
    expect(await shop.owner.guest(guest)).toMatchObject({ points: -44, worthPaise: 0 });
    expect((await shop.owner.choices(10_000, { customerId: guest })).points).toMatchObject({
      ...{ has: 0, most: 0 },
    });
    await shop.owner.note(guest, shop.bill(50_000));
    expect((await shop.owner.guest(guest)).points).toBe(6);
  });
});

describe('the last day', () => {
  test('points keep the one they were given, whatever the rules say later', async () => {
    const shop = await world.restaurant({ rules: { ends: { kind: 'months', months: 1 } } });
    const guest = await shop.newGuest();
    await shop.owner.note(guest, shop.bill(10_000));
    await shop.setRules({ ends: { kind: 'never' } });
    await shop.owner.note(guest, shop.bill(20_000));
    expect(await shop.owner.guest(guest)).toMatchObject({
      points: 30,
      ending: { points: 10, lastDay: '2027-01-28' },
    });
    at('2027-01-28T17:00:00Z');
    expect((await shop.owner.guest(guest)).points).toBe(30);
    at('2027-01-28T23:00:00Z');
    expect(await shop.owner.guest(guest)).toMatchObject({ points: 20, ending: null });
  });

  test('those that end first are used first, and come back with their day', async () => {
    const shop = await world.restaurant({ rules: { ends: { kind: 'never' } } });
    const guest = await shop.newGuest();
    await shop.owner.note(guest, shop.bill(10_000));
    await shop.setRules({ ends: { kind: 'date', date: '03-31' } });
    await shop.owner.note(guest, shop.bill(10_000));
    const ending = { points: 10, lastDay: '2027-03-31' };
    expect((await shop.owner.guest(guest)).ending).toEqual(ending);
    await shop.setRules({ active: false });
    const pick = await shop.owner.pick(50_000, { points: 8 }, { customerId: guest });
    const billId = await shop.billWith(pick);
    expect(await shop.owner.guest(guest)).toMatchObject({
      ...{ points: 12, ending: { points: 2 } },
    });
    await shop.changeBill(billId, { isVoid: true });
    expect(await shop.owner.guest(guest)).toMatchObject({ points: 20, ending });
  });
});

describe('levels', () => {
  const levels = [
    { name: 'Silver', fromPoints: 100, percent: 150 },
    { name: 'Gold', fromPoints: 200, percent: 200 },
  ];
  test('follow what was earned in a year, and bring more points', async () => {
    const shop = await world.restaurant({ rules: { levels } });
    const guest = await shop.newGuest();
    const points = async (paise: number) => {
      const { guest: seen } = await shop.owner.note(guest, shop.bill(paise));
      return [seen.points, seen.level];
    };
    expect(await points(99_000)).toEqual([99, null]);
    expect(await points(1_000)).toEqual([100, 'Silver']);
    expect(await points(70_000)).toEqual([205, 'Gold']);
    expect(await points(1_000)).toEqual([207, 'Gold']);
    // Using points does not lower the level.
    const pick = await shop.owner.pick(100_000, { points: 200 }, { customerId: guest });
    expect(await shop.useOffer(pick, randomUUID())).toBe('ok');
    expect(await shop.owner.guest(guest)).toMatchObject({ points: 7, level: 'Gold' });
    at('2028-01-15T06:30:00Z');
    expect((await shop.owner.guest(guest)).level).toBeNull();
  });
});

describe('the rules for using points', () => {
  test('the least, the most of a bill, and never more than the guest has', async () => {
    const shop = await world.restaurant({ rules: { leastPoints: 20, mostPercent: 50 } });
    const guest = await shop.newGuest();
    await shop.owner.note(guest, shop.bill(100_000));
    const about = { customerId: guest };
    const { points } = await shop.owner.choices(6_000, about);
    expect(points).toEqual({ has: 100, most: 60, least: 20, pointPaise: 50 });
    expect((await shop.owner.choices(1_000, about)).points.most).toBe(0);
    expect(await shop.owner.cannotPick(6_000, { points: 19 }, about)).toBe('more_points');
    expect(await shop.owner.cannotPick(6_000, { points: 61 }, about)).toBe('too_many_points');
    expect(await shop.owner.cannotPick(600_000, { points: 101 }, about)).toBe('too_few_points');
    const res = await shop.owner.call('POST', '/picks', {
      ...{ id: randomUUID(), subtotalPaise: 6_000, what: { points: 20 } },
    });
    expect(res.status).toBe(400);
  });

  test('two tills cannot use the same points', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    await shop.owner.note(guest, shop.bill(100_000));
    const pick = () => shop.owner.pick(50_000, { points: 70 }, { customerId: guest });
    const picks = [await pick(), await pick()];
    const answers = await Promise.all(picks.map((p) => shop.useOffer(p, randomUUID())));
    expect(answers.sort()).toEqual(['offer_ended', 'ok']);
    expect((await shop.owner.guest(guest)).points).toBe(30);
  });
});

describe('without Billing', () => {
  test('staff type the bill number, and the same bill counts once a day', async () => {
    const shop = await world.restaurant({ docks: [] });
    world.billing().setSwitch('not_approved');
    world.payments().setSwitch('not_approved');
    const till = await shop.till();
    const guest = await shop.newGuest();
    const visit = (changes: object = {}) => ({
      ...{ id: randomUUID(), customerId: guest, reference: 'a 12', subtotalPaise: 10_000 },
      ...changes,
    });
    const first = visit();
    expect((await till.ok('POST', '/visits', first)).guest.points).toBe(10);
    expect((await till.ok('POST', '/visits', first)).guest.points).toBe(10);
    expect(await till.refused('/visits', visit({ reference: 'A  12' }))).toBe('already_noted');
    // The offer comes off what the points are for.
    const pick = await till.pick(10_000, { points: 10 }, { customerId: guest });
    const second = visit({ reference: 'A 13', pickId: pick.pickId });
    expect((await till.ok('POST', '/visits', second)).guest.points).toBe(9);
    // Taken off again, the ten points are back and the nine are gone.
    const approvalId = await shop.approve(till, second.id);
    const reason = { id: randomUUID(), reason: 'mistake', approvalId };
    expect((await till.ok('POST', `/visits/${second.id}/remove`, reason)).guest.points).toBe(10);
    expect((await till.ok('POST', '/visits', visit({ reference: 'A 13' }))).guest.points).toBe(20);
    // The number itself is not kept.
    expect(JSON.stringify(await shop.rows('visits'))).not.toMatch(/A 1[23]/);
    at('2026-12-29T06:30:00Z');
    await till.ok('POST', '/visits', visit());
  });

  test('with Billing on, the bill itself is needed', async () => {
    const shop = await world.restaurant();
    const typed = { id: randomUUID(), reference: '12', subtotalPaise: 10_000 };
    const customerId = await shop.newGuest();
    expect(await shop.owner.refused('/visits', { ...typed, customerId })).toBe('bill_needed');
  });
});
