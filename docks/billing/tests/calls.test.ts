import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { billingWorld, NOON, offlineBill, RULES, typed } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = billingWorld();

const events = async (tenantId: string) =>
  (
    await world.superuser<{ type: string; record_id: string }>(
      `SELECT type, record_id FROM events WHERE tenant_id = $1 `,
      [tenantId],
    )
  ).map((e) => `${e.type.slice('billing.bill.'.length)} ${e.record_id}`);

test('another dock reads a bill, what came after it, and what it replaces', async () => {
  const shop = await world.restaurant({
    rules: { ...RULES, serviceCharge: { percent: 10, taxClass: 'gst_5' } },
  });
  const till = await shop.till('manager');
  const orderId = await shop.order();
  const first = await till.issue({
    orderIds: [orderId],
    label: 'T4',
    serviceCharge: { agreedAt: NOON.toISOString() },
  });
  const ask = world.ask(shop.tenantId);
  const before = await ask.readBill({ billId: first.billId });
  expect(before).toEqual({
    ok: true,
    value: {
      billId: first.billId,
      number: first.number,
      label: 'T4',
      issuedAt: first.issuedAt,
      day: '2026-12-28',
      deviceId: till.deviceId,
      outletId: shop.outletId,
      orderIds: [orderId],
      orders: [{ orderId, linesPaise: 10_000 }],
      totalPaise: first.totalPaise,
      payablePaise: first.totalPaise,
      refundedPaise: 0,
      discountPaise: 0,
      isVoid: false,
      replaces: [],
      shares: [],
      replacedBy: null,
    },
  });
  await till.change(first, '/split', {
    payablePaise: first.totalPaise,
    split: { kind: 'equal', people: 2 },
  });
  const [half] = [first.totalPaise / 2];
  expect(await ask.readBills({ billIds: [randomUUID(), first.billId] })).toMatchObject({
    value: {
      bills: [
        {
          billId: first.billId,
          shares: [
            { index: 0, payablePaise: half },
            { index: 1, payablePaise: half },
          ],
        },
      ],
    },
  });
  const less = await till.ok(`/bills/${first.billId}/service-charge/off`, {});
  expect(await ask.readBill({ billId: first.billId })).toMatchObject({
    value: { totalPaise: first.totalPaise, payablePaise: less.payablePaise, shares: [] },
  });

  const other = await shop.order();
  const plain = await till.issue({ orderIds: [other] });
  const correct = (billId: string) =>
    till.issue({
      orderIds: [other],
      corrects: { billId, reason: 'Wrong table', approvalId: null },
    });
  const second = await correct(plain.billId);
  const third = await correct(second.billId);
  await till.change(third, '/refunds', { amountPaise: 1_000, reason: 'Cold' });
  expect(await ask.listOrderBills({ orderId: other })).toMatchObject({
    value: {
      bills: [
        {
          billId: third.billId,
          replaces: [second.billId, plain.billId],
          refundedPaise: 1_000,
          isVoid: false,
        },
      ],
    },
  });
  expect(await ask.readBill({ billId: plain.billId })).toMatchObject({
    value: { isVoid: true, payablePaise: 0, replacedBy: second.billId },
  });

  const all = await events(shop.tenantId);
  expect(all.sort()).toEqual(
    [
      `issued ${first.billId}`,
      `changed ${first.billId}`,
      `issued ${plain.billId}`,
      `changed ${plain.billId}`,
      `issued ${second.billId}`,
      `changed ${second.billId}`,
      `issued ${third.billId}`,
      `changed ${third.billId}`,
    ].sort(),
  );
});

test('a repeat tells nobody twice, and a bill made twice without internet is told as changed', async () => {
  const shop = await world.restaurant();
  const till = await shop.till('manager');
  const orderId = await shop.order();
  const input = await till.input({ orderIds: [orderId] });
  const { bill } = await till.ok('/bills', input);
  await till.ok('/bills', input);
  expect(await events(shop.tenantId)).toEqual([`issued ${bill.billId}`]);

  const numbers = await till.numbers();
  const line = { ...offlineBill(numbers).lines[0], orderId, lineId: bill.lines[0].lineId };
  const send = await shop.offline(till);
  const id = randomUUID();
  world.clock.now = new Date();
  expect(await send('bill.issue', offlineBill(numbers, { lines: [line] as never }), { id })).toBe(
    'held: already_billed',
  );
  expect(await shop.decide(till, id)).toBe('review: already_billed');
  expect(await events(shop.tenantId)).toEqual([`issued ${bill.billId}`, `changed ${id}`]);
});

test('old bills are read while Billing is off, and never those of another restaurant', async () => {
  const [mine, theirs] = [await world.restaurant(), await world.restaurant()];
  const till = await mine.till('manager');
  const { billId } = await till.issue({ lines: [typed()] });
  expect((await world.ask(mine.tenantId, 'off').readBill({ billId })).ok).toBe(true);
  expect(await world.ask(theirs.tenantId).readBill({ billId })).toEqual({
    ok: false,
    refusal: { reason: 'not_found' },
  });
});
