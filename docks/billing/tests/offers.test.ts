import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { billingWorld } from './world';

const world = billingWorld();
/** What staff chose in Rewards, for a bill of Rs 100. */
function choose(value = 50, type: 'percent' | 'amount' = 'percent', subtotalPaise = 10_000) {
  const pickId = randomUUID();
  world.rewards().picks.set(pickId, { pickId, name: 'Half off', type, value, subtotalPaise });
  return { offer: { pickId }, discount: { type, value, reason: 'Anything' } };
}
async function shopWith(on = true) {
  const shop = await world.restaurant();
  await shop.turn('rewards', on);
  return { shop, till: await shop.till() };
}

describe('an offer from Rewards', () => {
  test('comes off without a manager, under the name that Rewards gives it', async () => {
    const { shop, till } = await shopWith();
    // Half of a bill is far above what a cashier may give.
    const bill = await till.issue(choose());
    expect(bill.discount).toMatchObject({
      ...{ type: 'percent', value: 50, amountPaise: 5_000 },
      ...{ reason: 'Half off', approvedBy: null },
    });
    expect(world.rewards().asked).toMatchObject([
      { input: { billId: bill.billId, subtotalPaise: 10_000, replaces: [] } },
    ]);
    expect((await shop.log()).at(-1)).toMatchObject({
      ...{ action: 'discounts.give', amount_paise: '5000', approved_by: null },
    });
  });

  test('is confirmed for the orders that are on the bill', async () => {
    const { shop, till } = await shopWith();
    const orderIds = [await shop.order()];
    await till.issue({ orderIds, ...choose() });
    expect(world.rewards().asked).toMatchObject([{ input: { orderIds } }]);
  });

  test('a cashier cannot pass their own discount off as one', async () => {
    const { till } = await shopWith();
    const made = choose(10);
    const more = { ...made, discount: { ...made.discount, value: 90 } };
    expect(await till.refused('/bills', await till.input(more))).toMatchObject({
      reason: 'offer_changed',
    });
    const unknown = { ...choose(), offer: { pickId: randomUUID() } };
    expect(await till.refused('/bills', await till.input(unknown))).toMatchObject({
      reason: 'offer_changed',
    });
    const alone = await till.input({ ...choose(), discount: null });
    expect((await till.call('POST', '/bills', alone)).status).toBe(400);
  });

  test('is not used by a bill that was refused, and is used once', async () => {
    const { till } = await shopWith();
    const made = choose();
    const input = await till.input(made);
    const wrong = { ...input, totalPaise: input.totalPaise + 100 };
    expect(await till.refused('/bills', wrong)).toMatchObject({ reason: 'total_changed' });
    expect(world.rewards().used.size).toBe(0);
    await till.ok('/bills', input);
    // The answer got lost and the same bill is sent again.
    await till.ok('/bills', input);
    expect(world.rewards().used.size).toBe(1);
    expect(await till.refused('/bills', await till.input(made))).toMatchObject({
      reason: 'offer_ended',
    });
  });

  test('a correction names the bills before it', async () => {
    const { shop } = await shopWith();
    const manager = await shop.till('manager');
    const correct = (billId: string) => ({
      corrects: { billId, reason: 'Wrong', approvalId: null },
      ...choose(),
    });
    const first = await manager.issue(choose());
    const second = await manager.issue(correct(first.billId));
    await manager.issue(correct(second.billId));
    expect(world.rewards().asked.at(-1)).toMatchObject({
      input: { replaces: [second.billId, first.billId] },
    });
  });

  test('with Rewards off there is none, and a plain bill is made as ever', async () => {
    const { till } = await shopWith(false);
    expect(await till.refused('/bills', await till.input(choose()))).toMatchObject({
      reason: 'offer_off',
    });
    expect((await till.issue()).discount).toBeNull();
  });
});
