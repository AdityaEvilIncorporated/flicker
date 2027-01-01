import { randomUUID } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { rewardsWorld } from './world';

/** Prepaid credit on the real routes and database, beside pretend docks. */
vi.setConfig({ testTimeout: 30_000 });
const world = rewardsWorld();

async function shopWith(about: Parameters<typeof world.restaurant>[0] = {}) {
  const shop = await world.restaurant(about);
  world.sellers.add(shop.tenantId);
  const till = await shop.till();
  const customerId = await shop.newGuest();
  const sellBody = (amountPaise: number, more: object = {}) => ({
    ...{ id: randomUUID(), customerId, amountPaise, method: 'cash' },
    ...more,
  });
  const sell = async (amountPaise: number, more: object = {}) =>
    (await till.ok('POST', '/credit', sellBody(amountPaise, more))).guest;
  const { memberId } = await sell(50_000);
  const spend = (amountPaise: number, bill: object | null, id = randomUUID()) => ({
    path: `/guests/${memberId}/credit/use`,
    body: { id, amountPaise, bill },
  });
  const pay = async (billId: string, amountPaise: number, duePaise = amountPaise) => {
    const { path, body } = spend(amountPaise, { billId, duePaise });
    await till.ok('POST', path, body);
    return body.id;
  };
  const left = async () => (await till.guest(customerId)).creditPaise;
  const entries = async () =>
    (await till.ok('GET', `/guests/${memberId}/credit`)).entries.map(
      (e: { why: string; amountPaise: number }) => [e.why, e.amountPaise],
    );
  const onAccount = (billId: string) => world.payments().bills.get(billId)?.onAccountPaise;
  return {
    ...{ shop, till, customerId, memberId, sellBody, sell, spend, pay, left, entries, onAccount },
  };
}

describe('selling credit', () => {
  test('is not there unless the server says so, and what was sold stays usable', async () => {
    const { shop, till, sellBody, left, spend } = await shopWith({ docks: [] });
    world.sellers.delete(shop.tenantId);
    expect((await till.ok('GET', '/ready')).toSell).toBe(false);
    expect(await till.refused('/credit', sellBody(1_000))).toBe('credit_not_here');
    const { path, body } = spend(20_000, null);
    await till.ok('POST', path, body);
    expect(await left()).toBe(30_000);
  });

  test('counts once, and cash is in the drawer', async () => {
    const { till, sell, sellBody, left } = await shopWith();
    const body = sellBody(20_000, { method: 'upi' });
    await till.ok('POST', '/credit', body);
    const again = await till.call('POST', '/credit', body);
    expect(again.headers.get('X-Idempotent-Replay')).toBe('true');
    expect(await till.refused('/credit', { ...body, amountPaise: 1 })).toBe('id_used');
    expect(await left()).toBe(70_000);
    expect(world.payments().otherCash).toEqual([50_000]);
    await sell(1_930_000);
    expect(await till.refused('/credit', sellBody(1))).toBe('too_much_credit');
  });

  test('a waiter neither sees nor sells it', async () => {
    const { shop, sellBody, memberId } = await shopWith();
    const waiter = await shop.till('waiter');
    expect((await waiter.call('POST', '/credit', sellBody(1_000))).status).toBe(403);
    expect((await waiter.call('GET', `/guests/${memberId}/credit`)).status).toBe(403);
  });
});

describe('paying with credit', () => {
  test('settles the bill, or a part of it, and never more than there is', async () => {
    const { shop, till, spend, pay, left, onAccount } = await shopWith();
    const billId = shop.bill(70_000, { paid: false });
    const refused = (amountPaise: number, duePaise: number) => {
      const { path, body } = spend(amountPaise, { billId, duePaise });
      return till.refused(path, body);
    };
    expect(await refused(50_001, 70_000)).toBe('too_little_credit');
    expect(await refused(50_000, 69_000)).toBe('due_changed');
    expect(await left()).toBe(50_000);
    await pay(billId, 50_000, 70_000);
    expect([await left(), onAccount(billId)]).toEqual([0, 50_000]);
    expect((await till.ok('GET', `/bills/${billId}`)).credit).toEqual({
      ...{ paidPaise: 50_000, duePaise: 20_000 },
    });
  });

  test('sent again it counts once, and two tills cannot use the same money', async () => {
    const { shop, till, spend, left } = await shopWith();
    const [one, two] = [shop.bill(40_000, { paid: false }), shop.bill(40_000, { paid: false })].map(
      (billId) => spend(40_000, { billId, duePaise: 40_000 }),
    );
    if (one === undefined || two === undefined) throw new Error('No bills');
    const other = await shop.till('manager');
    const both = await Promise.all([
      till.call('POST', one.path, one.body),
      other.call('POST', two.path, two.body),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = both[0].status === 200 ? one : two;
    expect((await till.call('POST', won.path, won.body)).status).toBe(200);
    expect(await left()).toBe(10_000);
  });

  test('not on a bill of somebody else, nor on one that is void', async () => {
    const { shop, till, spend } = await shopWith();
    const noted = shop.bill(10_000, { paid: false });
    await till.note(await shop.newGuest('Arjun'), noted);
    const about = (billId: string) => spend(10_000, { billId, duePaise: 10_000 });
    const first = about(noted);
    expect(await till.refused(first.path, first.body)).toBe('other_guest');
    const gone = about(randomUUID());
    expect(await till.refused(gone.path, gone.body)).toBe('bill_missing');
  });

  test('without Payments only the amount is noted, and with it a bill is needed', async () => {
    const { shop, till, spend, left } = await shopWith();
    const typed = spend(15_000, null);
    expect(await till.refused(typed.path, typed.body)).toBe('bill_needed');
    await shop.turn('payments', false);
    const billId = shop.bill(10_000, { paid: false });
    const onBill = spend(10_000, { billId, duePaise: 10_000 });
    expect(await till.refused(onBill.path, onBill.body)).toBe('no_payments');
    await till.ok('POST', typed.path, typed.body);
    expect(await left()).toBe(35_000);
  });
});

describe('when a bill becomes less', () => {
  test('credit goes back to the credit, once, and never as money', async () => {
    const { shop, pay, left, entries, onAccount } = await shopWith();
    const billId = shop.bill(40_000, { paid: false });
    await pay(billId, 40_000);
    const state = world.payments().bills.get(billId);
    if (state === undefined) throw new Error('No bill');
    state.totalPaise = 25_000;
    await shop.changeBill(billId, { refundedPaise: 15_000 });
    await shop.tell('billing.bill.changed', billId);
    expect([await left(), onAccount(billId)]).toEqual([25_000, 25_000]);
    state.isVoid = true;
    await shop.changeBill(billId, { isVoid: true });
    expect([await left(), onAccount(billId)]).toEqual([50_000, 0]);
    expect(await entries()).toEqual([
      ...[
        ['returned', 25_000],
        ['returned', 15_000],
        ['used', -40_000],
        ['sold', 50_000],
      ],
    ]);
    expect(world.payments().otherCash).toEqual([50_000]);
  });
});

describe('mistakes and money back', () => {
  test('need a manager, and the bill is open again', async () => {
    const { shop, till, pay, left, onAccount } = await shopWith();
    const billId = shop.bill(40_000, { paid: false });
    const usedId = await pay(billId, 40_000);
    const path = `/credit/${usedId}/undo`;
    expect(await till.refused(path, { id: randomUUID() })).toBe('needs_approval');
    const approvalId = await shop.approve(till, usedId, {
      ...{ action: 'payments.reverse', amountPaise: 40_000 },
    });
    await till.ok('POST', path, { id: randomUUID(), approvalId });
    expect([await left(), onAccount(billId)]).toEqual([50_000, 0]);
    const manager = await shop.till('manager');
    expect(await manager.refused(path, { id: randomUUID() })).toBe('undone_already');
  });

  test('only what is left is paid out, and a sale is undone while nothing of it is used', async () => {
    const { shop, till, memberId, spend, left, entries } = await shopWith();
    const manager = await shop.till('manager');
    const out = (amountPaise: number) => ({
      ...{ id: randomUUID(), amountPaise, method: 'cash' },
    });
    const path = `/guests/${memberId}/credit/pay-out`;
    expect(await till.refused(path, out(10_000))).toBe('needs_approval');
    expect(await manager.refused(path, out(50_001))).toBe('too_little_credit');
    await manager.ok('POST', path, out(10_000));
    expect(world.payments().otherCash).toEqual([50_000, -10_000]);
    const sold = (await till.ok('GET', `/guests/${memberId}/credit`)).entries.at(-1).id;
    expect(await manager.refused(`/credit/${sold}/undo`, { id: randomUUID() })).toBe(
      'too_little_credit',
    );
    await shop.turn('payments', false);
    const used = spend(40_000, null);
    await till.ok('POST', used.path, used.body);
    expect(await left()).toBe(0);
    expect(await entries()).toHaveLength(3);
  });

  test('a deleted guest gets their money back, and cannot pay with it', async () => {
    const { shop, customerId, memberId, spend } = await shopWith({ docks: [] });
    const manager = await shop.till('manager');
    await shop.deleteGuest(customerId);
    const typed = spend(1_000, null);
    expect(await manager.refused(typed.path, typed.body)).toBe('guest_deleted');
    const path = `/guests/${memberId}/credit/pay-out`;
    const body = { id: randomUUID(), amountPaise: 50_000, method: 'upi' };
    expect((await manager.ok('POST', path, body)).guest.creditPaise).toBe(0);
  });
});

test('the guest sees it on their page, and another restaurant cannot touch it', async () => {
  const { shop, customerId, memberId } = await shopWith();
  const { place, guest } = await shop.link(customerId);
  expect(await (await shop.open(place, guest)).json()).toMatchObject({ creditPaise: 50_000 });
  const other = await (await world.restaurant()).till('manager');
  const body = { id: randomUUID(), amountPaise: 1_000, method: 'cash' };
  const res = await other.call('POST', `/guests/${memberId}/credit/pay-out`, body);
  expect(res.status).toBe(404);
  expect((await other.ok('GET', `/guests/${memberId}/credit`)).entries).toEqual([]);
  await expect(
    world.superuser(`UPDATE dk_rewards_credit SET amount_paise = 1 WHERE tenant_id = $1`, [
      shop.tenantId,
    ]),
  ).rejects.toThrow('cannot be changed');
});
