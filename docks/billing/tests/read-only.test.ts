import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { BillLine } from '../offline-bodies';
import { billingWorld, offlineBill, orderLine, RULES } from './world';

/** Billing was not paid for: what is open is finished, put right and paid back. Nothing begins. */
vi.setConfig({ testTimeout: 30_000 });
const world = billingWorld();
beforeEach(() => {
  world.clock.now = new Date();
});

const CHARGE = { percent: 10, taxClass: 'gst_5' };
const READ_ONLY = { reason: 'read_only' };
const agreed = () => ({ agreedAt: new Date().toISOString() });
const percent = (value: number) => ({ type: 'percent', value, reason: 'Regular' });

async function setUp() {
  const shop = await world.restaurant({ rules: { ...RULES, serviceCharge: CHARGE } });
  const till = await shop.till();
  const manager = await shop.till('manager');
  const numbers = await till.numbers();
  world.clock.now = new Date();
  /** From now on, a moment after everything that is there. */
  const stop = async () => {
    await wait(20);
    const since = new Date();
    await shop.readOnly(since);
    await wait(20);
    world.clock.now = new Date();
    return since;
  };
  return { shop, till, manager, numbers, stop, send: await shop.offline(till) };
}
const onBill = (orderId: string, line: ReturnType<typeof orderLine>): BillLine => ({
  orderId,
  lineId: line.lineId,
  name: line.name,
  variantName: null,
  choices: [],
  amount: { unit: 'piece', count: 1 },
  unitPaise: line.unitPaise,
  linePaise: line.linePaise,
  taxClass: 'gst_5',
});

describe('with internet', () => {
  test('an order from before gets its bill, a newer one and typed items do not', async () => {
    const { shop, till, stop } = await setUp();
    const open = await shop.order();
    const waiting = await till.input();
    await stop();
    const fresh = await shop.order();

    const bill = await till.issue({ orderIds: [open], serviceCharge: agreed() });
    expect(bill.serviceCharge).toMatchObject({ percent: 10 });
    const number = await till.nextNumber();
    for (const what of [{ orderIds: [fresh] }, { orderIds: [open, fresh] }]) {
      const input = await till.input({ ...what, number, totalPaise: 10_500 });
      expect(await till.refused('/bills', input)).toMatchObject(READ_ONLY);
      expect(await till.refused('/preview', what)).toMatchObject(READ_ONLY);
    }
    expect(await till.refused('/bills', waiting)).toEqual(READ_ONLY);
    const both = { orderIds: [open], lines: waiting.lines };
    expect(await till.refused('/preview', both)).toEqual(READ_ONLY);
    expect((await shop.bills.call('POST', '/tax', RULES)).status).toBe(403);

    await shop.readOnly(null);
    await till.issue({ orderIds: [fresh] });
    await till.issue();
  });

  test('a bill can be split, voided and refunded, with the same PIN as always', async () => {
    const { shop, till, stop } = await setUp();
    const charged = await till.issue({ serviceCharge: agreed() });
    const [first, second] = [await till.issue(), await till.issue()];
    await stop();
    const off = await till.ok(`/bills/${charged.billId}/service-charge/off`, {});
    expect(off.payablePaise).toBeLessThan(charged.totalPaise);
    const { totalPaise: payablePaise } = second;
    const split = { split: { kind: 'equal', people: 2 }, payablePaise };
    expect((await till.change(second, '/split', split)).split).not.toBeNull();

    const reason = 'Wrong table';
    expect(await till.refused(`/bills/${first.billId}/void`, { reason })).toMatchObject({
      reason: 'needs_approval',
    });
    const mayVoid = await shop.approve(till, 'bills.void', first.billId, first.totalPaise);
    const voided = await till.change(first, '/void', { reason, approvalId: mayVoid });
    expect(voided.void).not.toBeNull();

    const refundId = randomUUID();
    const refund = { amountPaise: 1_000, reason: 'Cold food' };
    expect(await till.refused(`/bills/${second.billId}/refunds`, refund)).toMatchObject({
      reason: 'needs_approval',
    });
    const approvalId = await shop.approve(till, 'payments.reverse', refundId, 1_000);
    const back = await till.change(second, '/refunds', { ...refund, approvalId }, refundId);
    expect(back.refunds).toHaveLength(1);
  });

  test('a closed bill gets no service charge or discount, also not by voiding it first', async () => {
    const { shop, till, manager, stop } = await setUp();
    const [plain, rich] = [await shop.order(), await shop.order()];
    const bill = await manager.issue({ orderIds: [plain] });
    const other = await manager.issue({
      orderIds: [rich],
      discount: percent(10),
      serviceCharge: agreed(),
    });
    await stop();
    const corrects = (billId: string) => ({ billId, reason: 'Wrong name', approvalId: null });
    const more = [{ serviceCharge: agreed() }, { discount: percent(5) }];
    for (const extra of more) {
      const what = { orderIds: [plain], ...extra };
      const input = await manager.input({
        ...what,
        corrects: corrects(bill.billId),
        totalPaise: 1,
      });
      expect(await manager.refused('/bills', input)).toEqual(READ_ONLY);
    }
    expect((await manager.read(bill.billId)).void).toBeNull();
    await manager.change(bill, '/void', { reason: 'Again' });
    for (const extra of more) {
      expect(await till.refused('/preview', { orderIds: [plain], ...extra })).toEqual(READ_ONLY);
    }
    await manager.issue({ orderIds: [plain] });

    // What it had stays, and not more.
    const same = { orderIds: [rich], serviceCharge: agreed(), corrects: corrects(other.billId) };
    expect(
      await till.refused('/preview', {
        orderIds: [rich],
        discount: percent(20),
        correctsBillId: other.billId,
      }),
    ).toEqual(READ_ONLY);
    const corrected = await manager.issue({ ...same, label: 'T5', discount: percent(10) });
    expect(corrected.totalPaise).toBe(other.totalPaise);
  });

  test('a discount given in a correction can stay when that bill is corrected again', async () => {
    const { shop, manager, stop } = await setUp();
    const place = { kind: 'table', placeId: randomUUID(), name: 'T1', sittingId: randomUUID() };
    const [orderId, plain] = [
      await shop.order(undefined, place),
      await shop.order(undefined, place),
    ];
    const reason = 'Wrong name';
    const corrects = (billId: string) => ({ billId, reason, approvalId: null });
    const first = await manager.issue({ orderIds: [orderId] });
    const what = { orderIds: [orderId], discount: percent(10) };
    const second = await manager.issue({ ...what, corrects: corrects(first.billId) });
    const other = await manager.issue({ orderIds: [plain] });
    await manager.change(other, '/void', { reason });
    await stop();
    const third = await manager.issue({ ...what, corrects: corrects(second.billId) });
    expect(third.totalPaise).toBe(second.totalPaise);
    const more = { orderIds: [orderId], discount: percent(20), correctsBillId: third.billId };
    expect(await manager.refused('/preview', more)).toEqual(READ_ONLY);
    // Food whose own bill had none does not get it by joining this one.
    const joined = { ...what, orderIds: [orderId, plain], correctsBillId: third.billId };
    expect(await manager.refused('/preview', joined)).toEqual(READ_ONLY);
    // Taken off again, it does not come back.
    const fourth = await manager.issue({ orderIds: [orderId], corrects: corrects(third.billId) });
    expect(await manager.refused('/preview', { ...what, correctsBillId: fourth.billId })).toEqual(
      READ_ONLY,
    );
  });
});

describe('without internet', () => {
  test('bills from before the moment are saved, later ones only for an older order', async () => {
    const { shop, till, manager, numbers, stop, send } = await setUp();
    const [oldLine, newLine] = [orderLine(), orderLine()];
    const open = await shop.order([oldLine]);
    const before = { madeAt: new Date().toISOString() };
    await stop();
    const fresh = await shop.order([newLine]);
    const after = () => ({ id: randomUUID(), madeAt: new Date().toISOString() });

    expect(await send('bill.issue', offlineBill(numbers, { sequence: 1 }), before)).toBe('saved');
    const billed = after();
    const ofOpen = offlineBill(numbers, { sequence: 2, lines: [onBill(open, oldLine)] });
    expect(await send('bill.issue', ofOpen, billed)).toBe('saved');
    expect(await send('bill.issue', ofOpen, billed)).toBe('saved');
    const { totalPaise: payablePaise } = await till.read(billed.id);
    const split = { billId: billed.id, split: { kind: 'equal', people: 2 }, payablePaise };
    expect(await send('bill.split', split, after())).toBe('saved');
    const chargeOff = await send('charge.off', { billId: billed.id }, after());
    expect(chargeOff).not.toContain('read_only');

    const held = [
      { sequence: 3 },
      { sequence: 4, lines: [onBill(fresh, newLine)] },
      { sequence: 5, lines: [onBill(randomUUID(), orderLine())] },
    ].map((what) => ({ record: after(), body: offlineBill(numbers, what) }));
    for (const { record, body } of held) {
      expect(await send('bill.issue', body, record)).toBe('held: read_only');
      expect(await shop.decide(manager, record.id)).toBe('held: read_only');
    }
    // Paid: the paper that the guests hold can be saved after all, with its number.
    await shop.readOnly(null);
    for (const { record } of held) {
      expect(await shop.decide(manager, record.id)).not.toContain('held');
      await till.read(record.id);
    }
  });
});
