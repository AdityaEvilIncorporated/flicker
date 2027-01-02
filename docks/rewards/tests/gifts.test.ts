import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { rewardsWorld } from './world';

const world = rewardsWorld();
const at = (text: string) => {
  world.clock.now = new Date(text);
};

describe('a gift for one guest', () => {
  test('comes off one bill by its code, and the bill counts for that guest', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const guest = await shop.newGuest();
    const code = await shop.giveCode(guest);
    expect(code).toMatch(/^[A-Z0-9]{6}$/);
    expect(await till.ok('GET', '/ready')).toMatchObject({ toUse: true });
    const typed = ` ${code.slice(0, 3).toLowerCase()} ${code.slice(3)}`;
    const pick = await till.pick(50_000, { code: typed });
    expect(pick).toMatchObject({ name: '20% off', type: 'percent', value: 20 });
    expect(pick.amountPaise).toBe(10_000);
    const other = await till.pick(50_000, { code });
    await shop.billWith(pick);
    expect(await shop.owner.guest(guest)).toMatchObject({ visits: 1 });
    expect(await shop.putOn(other, randomUUID())).toBe('offer_ended');
    expect(await till.cannotPick(50_000, { code })).toBe('gift_used');
  });

  test('goes to one of two tills that use it at the same moment', async () => {
    const shop = await world.restaurant();
    const code = await shop.giveCode(await shop.newGuest());
    const picks = [
      await shop.owner.pick(10_000, { code }),
      await shop.owner.pick(10_000, { code }),
      await shop.owner.pick(10_000, { code }),
    ];
    const answers = await Promise.all(picks.map((p) => shop.putOn(p, randomUUID())));
    expect(answers.toSorted()).toEqual(['offer_ended', 'offer_ended', 'ok']);
  });

  test('is listed once staff chose its guest, and never helps another one', async () => {
    const shop = await world.restaurant();
    const [guest, other] = [await shop.newGuest(), await shop.newGuest('Ravi')];
    const code = await shop.giveCode(guest);
    const about = { customerId: guest };
    const { gifts } = await shop.owner.choices(10_000, about);
    expect(gifts).toMatchObject([{ name: '20% off', amountPaise: 2_000, lastDay: '2027-01-11' }]);
    expect(JSON.stringify(gifts)).not.toContain(code);
    expect((await shop.owner.choices(10_000, { customerId: other })).gifts).toEqual([]);
    expect((await shop.owner.choices(10_000)).gifts).toEqual([]);
    const what = { giftId: gifts[0].giftId };
    expect(await shop.owner.cannotPick(10_000, what, { customerId: other })).toBe('gift_of_other');
    expect(await shop.owner.cannotPick(10_000, { code }, { customerId: other })).toBe(
      'gift_of_other',
    );
    const body = { id: randomUUID(), subtotalPaise: 10_000, what };
    expect((await shop.owner.call('POST', '/picks', body)).status).toBe(400);
    await shop.billWith(await shop.owner.pick(10_000, what, about));
    expect((await shop.owner.choices(10_000, about)).gifts).toEqual([]);
  });

  test('has its last day, its smallest bill and its highest amount', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const code = await shop.giveCode(guest, { mostPaise: 15_000, minSpendPaise: 50_000 });
    expect(await shop.owner.cannotPick(49_999, { code })).toBe('spend_too_low');
    expect((await shop.owner.choices(49_999, { customerId: guest })).gifts).toEqual([]);
    at('2027-01-11T18:00:00Z');
    expect((await shop.owner.pick(100_000, { code })).amountPaise).toBe(15_000);
    at('2027-01-11T18:31:00Z');
    expect(await shop.owner.cannotPick(100_000, { code })).toBe('offer_ended');
    expect((await shop.owner.choices(100_000, { customerId: guest })).gifts).toEqual([]);
    const dish = { name: 'Free kulfi', discount: { type: 'amount', value: 12_000 } };
    const free = await shop.giveCode(guest, { ...dish, lastDay: '2027-02-01' });
    expect((await shop.owner.pick(50_000, { code: free })).amountPaise).toBe(12_000);
    expect((await shop.owner.pick(9_000, { code: free })).amountPaise).toBe(9_000);
  });

  test('is free again when its bill is cancelled, and moves along with a corrected one', async () => {
    const shop = await world.restaurant();
    const code = await shop.giveCode(await shop.newGuest());
    const first = await shop.billWith(await shop.owner.pick(10_000, { code }));
    const correctsBillId = first;
    const again = await shop.owner.pick(20_000, { code }, { correctsBillId });
    const second = await shop.correct(first, 16_000, again);
    expect(await shop.owner.cannotPick(10_000, { code })).toBe('gift_used');
    await shop.changeBill(second, { isVoid: true });
    expect((await shop.owner.pick(10_000, { code })).amountPaise).toBe(2_000);
  });

  test('is made once for the same change, and not for a deleted guest', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const changeId = randomUUID();
    const code = await shop.giveCode(guest, { changeId });
    expect(await shop.giveCode(guest, { changeId })).toBe(code);
    expect(await shop.rows('gifts')).toHaveLength(1);
    const pick = await shop.owner.pick(10_000, { code });
    await shop.deleteGuest(guest);
    expect(await shop.give(guest)).toMatchObject({ refusal: { reason: 'not_found' } });
    expect(await shop.owner.cannotPick(10_000, { code })).toBe('code_unknown');
    expect(await shop.putOn(pick, randomUUID())).toBe('offer_ended');
  });

  test('ends when the guest was never told, unless it is on a bill already', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const [told, used] = [await shop.giveCode(guest), await shop.giveCode(guest)];
    await shop.billWith(await shop.owner.pick(10_000, { code: used }));
    await shop.endGift(told);
    await shop.endGift(used);
    await shop.endGift('NOSUCH');
    expect(await shop.owner.cannotPick(10_000, { code: told })).toBe('offer_ended');
    expect(await shop.owner.cannotPick(10_000, { code: used })).toBe('gift_used');
    expect((await shop.owner.choices(10_000, { customerId: guest })).gifts).toEqual([]);
  });

  test('of one restaurant is nothing in another', async () => {
    const [shop, other] = [await world.restaurant(), await world.restaurant()];
    const guest = await shop.newGuest();
    const code = await shop.giveCode(guest);
    expect(await other.owner.cannotPick(10_000, { code })).toBe('code_unknown');
    expect(await other.give(guest)).toMatchObject({ refusal: { reason: 'not_found' } });
    const coupon = { id: randomUUID(), kind: 'coupon', code, active: true, name: 'Mine' };
    const terms = { ...coupon, discount: { type: 'percent', value: 5 } };
    expect(await shop.owner.refused(`/offers/${randomUUID()}`, terms)).toBe('code_taken');
    await other.owner.ok('POST', `/offers/${randomUUID()}`, terms);
  });
});
