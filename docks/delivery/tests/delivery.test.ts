import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { unzipSync } from 'fflate';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { DAY, deliveryWorld, line, NOON } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = deliveryWorld();
const { billing, clock, orders } = world;
const later = (minutes: number) =>
  void (clock.now = new Date(clock.now.getTime() + minutes * 60_000));

beforeEach(() => {
  clock.now = NOON;
  orders.setSwitch('on');
});

let n = 0;
const ADDRESS = '4 Test Lane, behind the made-up temple';
const appOrder = (more: object = {}) => ({
  ...{ app: { name: 'Sample App', number: `#T ${(n += 1)}` }, customer: null, address: null },
  ...{ lines: [{ name: 'Masala Dosa', count: 2 }], totalPaise: 28_000, collectPaise: 0 },
  ...more,
});
const homeOrder = (more: object = {}) =>
  appOrder({
    ...{ app: null, address: ADDRESS, collectPaise: 28_000 },
    customer: {
      ...{ id: randomUUID(), name: 'Meera' },
      phone: `90000${String(20_000 + (n += 1))}`,
    },
    ...more,
  });
type Person = Awaited<ReturnType<typeof shop>>['boss'];
const shop = async () => {
  const place = await world.restaurant();
  const rider = await place.till('waiter');
  return { ...place, rider };
};
/** Ticks everything and says that it is packed. */
async function pack(who: Person, id: string) {
  const { lines } = await who.get(`/deliveries/${id}`);
  for (const one of lines) {
    if (!one.isCancelled) await who.ok(`/lines/${one.id}/tick`, { packed: true });
  }
  await who.ok(`/deliveries/${id}/packed`, {});
}
/** One that is with a rider, or with the app's rider. */
async function onTheWay(who: Person, riderStaffId: string | null, input: object = homeOrder()) {
  const { id } = await who.ok('/deliveries', input);
  await pack(who, id);
  await who.ok(`/deliveries/${id}/steps`, { step: 'sent', riderStaffId });
  return id as string;
}
const stageOf = async (who: Person, id: string) => (await who.get(`/deliveries/${id}`)).stage;

describe('the log', () => {
  test('has each order of an app once, however its number is typed', async () => {
    const { boss } = await shop();
    const id = randomUUID();
    const input = appOrder({ app: { name: 'Sample App', number: '# 12ab 7' } });
    await boss.ok('/deliveries', input, id);
    await boss.ok('/deliveries', input, id);
    expect(await boss.refused('/deliveries', appOrder({ lines: [] }), id)).toBe('id_used');
    const again = appOrder({ app: { name: 'sample  app', number: '12AB7' } });
    expect(await boss.refused('/deliveries', again)).toBe('number_taken');
    // The same number of another app is another order.
    await boss.ok('/deliveries', appOrder({ app: { name: 'Other App', number: '12AB7' } }));
    const { deliveries, total } = await boss.get('/deliveries');
    expect(total).toBe(2);
    expect(deliveries.map((one: { app: string }) => one.app).sort()).toEqual([
      'Other App',
      'Sample App',
    ]);
    expect((await boss.get('/choices')).apps).toEqual(['Other App', 'Sample App']);
    // A change cannot take a number either.
    const other = await boss.ok('/deliveries', appOrder());
    const taken = { app: { name: 'SAMPLE APP', number: '12ab7' } };
    expect(await boss.refused(`/deliveries/${other.id}`, taken)).toBe('number_taken');
    await boss.ok(`/deliveries/${other.id}`, { app: { name: 'SAMPLE APP', number: '99' } });
    expect((await boss.get(`/deliveries/${other.id}`)).app).toBe('Sample App');
  });

  test('two people typing one number at the same moment make one order', async () => {
    const { boss } = await shop();
    const app = { name: 'Sample App', number: 'RACE1' };
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => boss.call('POST', '/deliveries', appOrder({ app }))),
    );
    expect(answers.map((one) => one.status).sort()).toEqual([200, 409, 409, 409]);
  });

  test('comes in pages that never stop early without saying so', async () => {
    const { boss } = await shop();
    for (let i = 0; i < 5; i += 1) await boss.ok('/deliveries', appOrder());
    const first = await boss.get('/deliveries?limit=3');
    expect(first).toMatchObject({ total: 5 });
    const second = await boss.get(`/deliveries?limit=3&after=${first.next}`);
    expect(second.next).toBeNull();
    const ids = [...first.deliveries, ...second.deliveries].map((one: { id: string }) => one.id);
    expect(new Set(ids).size).toBe(5);
  });

  test('an address needs somebody it belongs to', async () => {
    const { boss } = await shop();
    const bad = await boss.call('POST', '/deliveries', appOrder({ address: ADDRESS }));
    expect(bad.status).toBe(400);
    const { id } = await boss.ok('/deliveries', appOrder());
    expect(await boss.refused(`/deliveries/${id}`, { address: ADDRESS })).toBe('customer_needed');
    const customer = { id: randomUUID(), name: 'Gita' };
    await boss.ok(`/deliveries/${id}`, { customer, address: ADDRESS });
    expect(await boss.get(`/deliveries/${id}`)).toMatchObject({
      ...{ address: ADDRESS, customer: { name: 'Gita', hasPhone: false } },
    });
  });

  test('who calls again is known with their last address', async () => {
    const { boss } = await shop();
    const input = homeOrder();
    await boss.ok('/deliveries', input);
    const { phone } = (input as unknown as { customer: { phone: string } }).customer;
    const spaced = `0${phone.slice(0, 5)} ${phone.slice(5)}`;
    expect(await boss.ok('/known', { phone: spaced })).toEqual({
      known: { name: 'Meera', address: ADDRESS },
    });
    expect(await boss.ok('/known', { phone: '9000099999' })).toEqual({ known: null });
  });
});

describe('from the kitchen to the door', () => {
  test('packed with every tick, then sent and delivered, each once', async () => {
    const { boss, rider } = await shop();
    const lines = [
      { name: 'Dosa', count: 1 },
      { name: 'Vada', count: 3 },
    ];
    const { id } = await boss.ok('/deliveries', homeOrder({ lines }));
    expect(await boss.refused(`/deliveries/${id}/packed`, {})).toBe('not_ticked');
    const before = await boss.get(`/deliveries/${id}`);
    await boss.ok(`/lines/${before.lines[0].id}/tick`, { packed: true });
    expect(await boss.refused(`/deliveries/${id}/packed`, {})).toBe('not_ticked');
    await boss.ok(`/lines/${before.lines[1].id}/tick`, { packed: true });
    const send = { step: 'sent', riderStaffId: rider.staffId };
    expect(await boss.refused(`/deliveries/${id}/steps`, send)).toBe('moved_on');
    await boss.ok(`/deliveries/${id}/packed`, {});
    await boss.ok(`/deliveries/${id}/packed`, {});
    // A tick taken off again is noticed before it leaves.
    await boss.ok(`/lines/${before.lines[1].id}/tick`, { packed: false });
    expect(await boss.refused(`/deliveries/${id}/steps`, send)).toBe('not_ticked');
    await boss.ok(`/lines/${before.lines[1].id}/tick`, { packed: true });
    const nobody = { step: 'sent', riderStaffId: randomUUID() };
    expect(await boss.refused(`/deliveries/${id}/steps`, nobody)).toBe('no_rider');
    const change = randomUUID();
    await boss.ok(`/deliveries/${id}/steps`, send, change);
    await boss.ok(`/deliveries/${id}/steps`, send, change);
    expect(await boss.refused(`/lines/${before.lines[1].id}/tick`, { packed: false })).toBe(
      'moved_on',
    );
    later(20);
    await boss.ok(`/deliveries/${id}/steps`, { step: 'delivered', cashPaise: 28_000 });
    const after = await boss.get(`/deliveries/${id}`);
    expect(after.stage).toBe('delivered');
    expect(after.steps.map((one: { step: string }) => one.step)).toEqual([
      ...['packed', 'sent', 'delivered'],
    ]);
    expect((await boss.get('/open')).deliveries).toEqual([]);
  });

  test('one that came back goes out again or is cancelled, and a wrong tap is taken back', async () => {
    const { boss, rider } = await shop();
    const id = await onTheWay(boss, rider.staffId);
    const cancel = { step: 'cancelled', reason: 'guest' };
    expect(await boss.refused(`/deliveries/${id}/steps`, cancel)).toBe('moved_on');
    await boss.ok(`/deliveries/${id}/steps`, { step: 'came_back', reason: 'nobody_there' });
    expect((await boss.get('/open')).deliveries).toMatchObject([{ id, stage: 'came_back' }]);
    await boss.ok(`/deliveries/${id}/steps`, { step: 'sent', riderStaffId: rider.staffId });
    await boss.ok(`/deliveries/${id}/steps`, { step: 'came_back', reason: 'refused' });
    await boss.ok(`/deliveries/${id}/steps`, { step: 'reopened' });
    expect(await stageOf(boss, id)).toBe('sent');
    expect((await rider.get('/runs')).runs).toHaveLength(1);
    await boss.ok(`/deliveries/${id}/steps`, { step: 'came_back', reason: 'refused' });
    await boss.ok(`/deliveries/${id}/steps`, cancel);
    expect(await boss.refused(`/deliveries/${id}/steps`, { step: 'reopened' })).toBe('moved_on');
  });

  test('an app’s own rider leaves nothing open, and brings no cash', async () => {
    const { boss } = await shop();
    const id = await onTheWay(boss, null, appOrder());
    expect((await boss.get('/open')).deliveries).toEqual([]);
    const cash = { step: 'delivered', cashPaise: 100 };
    expect(await boss.refused(`/deliveries/${id}/steps`, cash)).toBe('no_rider');
    await boss.ok(`/deliveries/${id}/steps`, { step: 'delivered', cashPaise: 0 });
    expect(await stageOf(boss, id)).toBe('delivered');
  });

  test('who packs sees what goes in, without a customer or money', async () => {
    const { boss, cook } = await shop();
    const { id } = await boss.ok('/deliveries', homeOrder());
    const at = await cook();
    for (const path of ['/open', `/deliveries/${id}`]) {
      const text = JSON.stringify(await at.get(path));
      expect(text).toContain('Masala Dosa');
      for (const secret of ['Meera', 'Lane', '28000', 'Paise":2']) {
        expect(text).not.toContain(secret);
      }
    }
    await pack(at as unknown as Person, id);
    for (const path of ['/deliveries', '/cash', '/runs', '/payouts', '/choices']) {
      expect((await at.call('GET', path)).status, path).toBe(403);
    }
  });
});

describe('a rider', () => {
  test('sees only their own runs, and no address once a run ended', async () => {
    const { boss, rider, till } = await shop();
    const input = homeOrder();
    const id = await onTheWay(boss, rider.staffId, input);
    const theirs = await onTheWay(boss, (await till('manager')).staffId);
    const { runs } = await rider.get('/runs');
    const { phone } = (input as unknown as { customer: { phone: string } }).customer;
    expect(runs).toMatchObject([
      { id, name: 'Meera', phone: `+91${phone}`, address: ADDRESS, collectPaise: 28_000 },
    ]);
    const end = { step: 'delivered', cashPaise: 28_000 };
    expect(await rider.refused('/runs/end', { ...end, deliveryId: theirs })).toBe('not_yours');
    expect((await rider.call('GET', '/deliveries')).status).toBe(403);
    expect(JSON.stringify(await rider.get(`/deliveries/${id}`))).not.toContain('Lane');
    const change = randomUUID();
    await rider.ok('/runs/end', { ...end, deliveryId: id }, change);
    await rider.ok('/runs/end', { ...end, deliveryId: id }, change);
    const after = await rider.get('/runs');
    expect(after).toMatchObject({
      runs: [],
      ended: [{ id, step: 'delivered' }],
      heldPaise: 28_000,
    });
    for (const secret of ['Meera', 'Lane', phone]) {
      expect(JSON.stringify(after)).not.toContain(secret);
    }
  });

  test('without internet, a run ends once, also when the counter said it too', async () => {
    const { boss, rider, offline } = await shop();
    const save = await offline(rider);
    const [first, second, third] = [
      await onTheWay(boss, rider.staffId),
      await onTheWay(boss, rider.staffId),
      await onTheWay(boss, null, appOrder()),
    ];
    const madeAt = new Date();
    const body = { step: 'delivered', deliveryId: first, cashPaise: 28_000, shown: 'T 1' };
    const id = randomUUID();
    expect(await save('delivery.end', body, madeAt, id)).toBe('saved');
    expect(await save('delivery.end', body, madeAt, id)).toBe('saved');
    await boss.ok(`/deliveries/${second}/steps`, { step: 'delivered', cashPaise: 28_000 });
    expect(await save('delivery.end', { ...body, deliveryId: second }, madeAt)).toBe('saved');
    expect((await rider.get('/runs')).heldPaise).toBe(56_000);
    // Another sum than the counter typed is for people to look at.
    const other = { ...body, deliveryId: second, cashPaise: 20_000 };
    expect(await save('delivery.end', other, madeAt)).toBe('held: moved_on');
    expect(await save('delivery.end', { ...body, deliveryId: third }, madeAt)).toBe(
      'held: not_yours',
    );
  });
});

test('an app order typed without internet arrives once, and a number twice is held', async () => {
  const { boss, till, offline } = await shop();
  const manager = await till('manager');
  const save = await offline(manager);
  const body = {
    app: { name: 'Sample App', number: 'OFF1' },
    ...{ lines: [], totalPaise: 10_000, collectPaise: 0 },
  };
  const [id, madeAt] = [randomUUID(), new Date()];
  expect(await save('delivery.add', body, madeAt, id)).toBe('saved');
  expect(await save('delivery.add', body, madeAt, id)).toBe('saved');
  expect(await save('delivery.add', body, madeAt)).toBe('held: number_taken');
  expect((await boss.get('/deliveries')).total).toBe(1);
});

describe('cash', () => {
  test('is counted once and handed in to somebody else', async () => {
    const { boss, rider, till, cook } = await shop();
    const manager = await till('manager');
    for (let i = 0; i < 2; i += 1) {
      const id = await onTheWay(boss, rider.staffId);
      await rider.ok('/runs/end', { step: 'delivered', deliveryId: id, cashPaise: 28_000 });
    }
    expect((await manager.get('/cash')).holders).toMatchObject([
      { staffId: rider.staffId, heldPaise: 56_000, runs: 2 },
    ]);
    const all = { staffId: rider.staffId, heldPaise: 56_000, countedPaise: 56_000, reason: null };
    expect((await (await cook()).call('POST', '/handovers', all)).status).toBe(403);
    expect((await rider.call('POST', '/handovers', all)).status).toBe(403);
    expect(await manager.refused('/handovers', { ...all, heldPaise: 28_000 })).toBe('held_changed');
    const less = { ...all, countedPaise: 55_000 };
    expect(await manager.refused('/handovers', less)).toBe('reason_needed');
    const change = randomUUID();
    await manager.ok('/handovers', { ...less, reason: 'Gave change' }, change);
    await manager.ok('/handovers', { ...less, reason: 'Gave change' }, change);
    expect(await manager.refused('/handovers', all)).toBe('held_changed');
    const { holders, handovers } = await manager.get('/cash');
    expect(holders).toEqual([]);
    expect(handovers).toMatchObject([{ expectedPaise: 56_000, countedPaise: 55_000 }]);
    expect((await rider.get('/runs')).heldPaise).toBe(0);
  });

  test('two people taking it in at the same moment get it once', async () => {
    const { boss, rider, superuserCount } = await withCount();
    const id = await onTheWay(boss, rider.staffId);
    await rider.ok('/runs/end', { step: 'delivered', deliveryId: id, cashPaise: 28_000 });
    const all = { staffId: rider.staffId, heldPaise: 28_000, countedPaise: 28_000, reason: null };
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => boss.call('POST', '/handovers', all)),
    );
    expect(answers.map((one) => one.status).sort()).toEqual([200, 409, 409, 409]);
    expect(await superuserCount()).toBe(1);
  });

  test('a wrong sum is taken back until it was handed in', async () => {
    const { boss, rider } = await shop();
    const id = await onTheWay(boss, rider.staffId);
    await rider.ok('/runs/end', { step: 'delivered', deliveryId: id, cashPaise: 82_000 });
    await boss.ok(`/deliveries/${id}/steps`, { step: 'reopened' });
    expect((await rider.get('/runs')).heldPaise).toBe(0);
    await rider.ok('/runs/end', { step: 'delivered', deliveryId: id, cashPaise: 28_000 });
    expect((await rider.get('/runs')).heldPaise).toBe(28_000);
    await boss.ok('/handovers', {
      ...{ staffId: rider.staffId, heldPaise: 28_000, countedPaise: 28_000, reason: null },
    });
    expect(await boss.refused(`/deliveries/${id}/steps`, { step: 'reopened' })).toBe(
      'cash_handed_in',
    );
  });

  async function withCount() {
    const place = await shop();
    const superuserCount = async () => {
      const rows = await world.superuser<{ n: number }>(
        'SELECT count(*)::int AS n FROM dk_delivery_handovers WHERE tenant_id = $1',
        [place.tenantId],
      );
      return rows[0]?.n;
    };
    return { ...place, superuserCount };
  }
});

describe('with Orders', () => {
  const dosa = () => line({ unitPaise: 14_000, linePaise: 14_000 });

  test('an accepted delivery order is in the log once, and follows its order', async () => {
    const { boss, order, hear, rider } = await shop();
    const [one, two] = [dosa(), line({ name: 'Idli', unitPaise: 6_000, linePaise: 6_000 })];
    const id = await order([one, two]);
    await Promise.all([hear(id), hear(id)]);
    expect((await boss.get('/deliveries')).total).toBe(1);
    expect(await boss.get(`/deliveries/${id}`)).toMatchObject({
      ...{ orderId: id, stage: 'new', totalPaise: 20_000, collectPaise: 20_000 },
      lines: [{ name: 'Masala Dosa', quantity: 1 }, { name: 'Idli' }],
    });
    await boss.ok(`/deliveries/${id}`, {
      ...{ customer: { id: randomUUID(), name: 'Gita' }, address: ADDRESS, collectPaise: 21_000 },
    });
    expect(await boss.refused(`/deliveries/${id}`, { totalPaise: 1 })).toBe('in_orders');
    await pack(boss, id);
    // Something more, after it was packed: it cannot leave without it.
    const more = line({ name: 'Vada', unitPaise: 5_000, linePaise: 5_000 });
    await orders.calls.addLines({ changeId: randomUUID(), orderId: id, lines: [more] });
    await hear(id);
    const send = { step: 'sent', riderStaffId: rider.staffId };
    expect(await boss.refused(`/deliveries/${id}/steps`, send)).toBe('not_ticked');
    await orders.calls.cancelLine({
      ...{ changeId: randomUUID(), orderId: id, lineId: more.lineId },
      ...{ reason: 'Changed', approvalId: randomUUID() },
    });
    await hear(id);
    expect(await boss.get(`/deliveries/${id}`)).toMatchObject({
      ...{ address: ADDRESS, totalPaise: 20_000, collectPaise: 21_000 },
    });
    await orders.calls.markPaid({
      ...{ changeId: randomUUID(), orderId: id, amountPaise: 20_000, method: 'upi' },
    });
    await hear(id);
    await boss.ok(`/deliveries/${id}/steps`, send);
    expect((await rider.get('/runs')).runs).toMatchObject([{ id, collectPaise: 0 }]);
  });

  /** A bill of the order, whose lines on it come to `lines`. */
  const billOf = (id: string, totalPaise: number, lines: number, change: object = {}) => ({
    billId: randomUUID(),
    ...{ orderIds: [id], orders: [{ orderId: id, linesPaise: lines }] },
    ...{ totalPaise, payablePaise: totalPaise, ...change },
  });

  test('what to collect is what the bill comes to, until somebody types a sum', async () => {
    const { boss, order, hear, rider } = await shop();
    const id = await order([dosa(), dosa()]);
    const collect = async () => {
      const { collectPaise, taxMayFollow } = await boss.get(`/deliveries/${id}`);
      return [collectPaise, taxMayFollow];
    };
    expect(await collect()).toEqual([28_000, true]);
    const first = billOf(id, 29_400, 28_000);
    const bill = (change: object, type = 'billing.bill.changed') => {
      billing.setBill({ ...first, ...change });
      return hear(first.billId, { type });
    };
    await bill({}, 'billing.bill.issued');
    expect(await collect()).toEqual([29_400, false]);
    // News of the order does not bring the sum without tax back.
    await hear(id);
    expect(await collect()).toEqual([29_400, false]);
    await pack(boss, id);
    await boss.ok(`/deliveries/${id}/steps`, { step: 'sent', riderStaffId: rider.staffId });
    expect((await rider.get('/runs')).runs).toMatchObject([{ id, collectPaise: 29_400 }]);
    await bill({ refundedPaise: 10_000 });
    expect(await collect()).toEqual([19_400, false]);
    // Together with another order, nobody can say what is paid at this door.
    await bill({ orderIds: [id, randomUUID()] });
    expect(await collect()).toEqual([28_000, true]);
    await bill({ isVoid: true });
    expect(await collect()).toEqual([28_000, true]);
    await bill({ isVoid: false });
    await boss.ok(`/deliveries/${id}`, { collectPaise: 15_000 });
    await bill({ refundedPaise: 100 });
    expect(await collect()).toEqual([15_000, false]);
  });

  test('dishes added after the bill are collected too, and a second bill brings their tax', async () => {
    const { boss, order, hear } = await shop();
    const id = await order([dosa(), dosa()]);
    const collect = async () => {
      const { collectPaise, taxMayFollow } = await boss.get(`/deliveries/${id}`);
      return [collectPaise, taxMayFollow];
    };
    const issue = (bill: { billId: string }) => {
      billing.setBill(bill);
      return hear(bill.billId, { type: 'billing.bill.issued' });
    };
    await issue(billOf(id, 29_400, 28_000));
    await orders.calls.addLines({ changeId: randomUUID(), orderId: id, lines: [dosa()] });
    await hear(id);
    expect(await collect()).toEqual([43_400, true]);
    await issue(billOf(id, 14_700, 14_000));
    expect(await collect()).toEqual([44_100, false]);
  });

  test('a bill that was there before the order was heard of counts too', async () => {
    const { boss, order, hear } = await shop();
    const id = randomUUID();
    const bill = billOf(id, 14_700, 14_000);
    billing.setBill(bill);
    // Its order is not in the log, so nothing happens.
    await hear(bill.billId, { type: 'billing.bill.issued' });
    await order([dosa()], 'delivery', id);
    expect((await boss.get(`/deliveries/${id}`)).collectPaise).toBe(14_700);
  });

  test('one cancelled there is cancelled here, and not the other way round', async () => {
    const { boss, order, hear } = await shop();
    const only = dosa();
    const id = await order([only]);
    const cancel = { step: 'cancelled', reason: 'guest' };
    expect(await boss.refused(`/deliveries/${id}/steps`, cancel)).toBe('in_orders');
    await orders.calls.cancelLine({
      ...{ changeId: randomUUID(), orderId: id, lineId: only.lineId },
      ...{ reason: 'Changed', approvalId: randomUUID() },
    });
    await hear(id);
    await hear(id);
    expect(await stageOf(boss, id)).toBe('cancelled');
  });

  test('other orders stay out, and nothing new comes in while it is read-only', async () => {
    const { boss, order, hear } = await shop();
    await order([dosa()], 'parcel');
    const id = randomUUID();
    await orders.calls.takeOrder({
      ...{ changeId: randomUUID(), orderId: id, channel: 'delivery', place: null },
      ...{ note: null, lines: [dosa()] },
    });
    await hear(id, { mayBegin: false });
    expect((await boss.get('/deliveries')).total).toBe(0);
  });
});

describe('payouts', () => {
  const payout = (lines: readonly (readonly [string, number, number | null])[]) => ({
    ...{ app: 'sample app', fromDay: DAY, toDay: DAY },
    lines: lines.map(([number, valuePaise, paidPaise]) => ({ number, valuePaise, paidPaise })),
  });

  test('show what is missing, extra or different, and correct nothing', async () => {
    const { boss, till } = await shop();
    for (const [number, totalPaise] of [
      ['P1', 10_000],
      ['P2', 20_000],
      ['P3', 30_000],
    ] as const) {
      await boss.ok('/deliveries', appOrder({ app: { name: 'Sample App', number }, totalPaise }));
    }
    const id = randomUUID();
    const input = payout([
      ['#p1', 10_000, 7_500],
      ['P2', 18_000, 14_000],
      ['P9', 5_000, 4_000],
    ]);
    await boss.ok('/payouts', input, id);
    await boss.ok('/payouts', input, id);
    expect(await boss.get(`/payouts/${id}`)).toMatchObject({
      ...{ app: 'Sample App', same: 1, paidPaise: 25_500, loggedPaise: 60_000 },
      ...{ missing: [{ number: 'P3' }], extra: [{ number: 'P9' }] },
      different: [{ logged: { number: 'P2', totalPaise: 20_000 }, paid: { valuePaise: 18_000 } }],
    });
    const { deliveries } = await boss.get('/deliveries');
    expect(deliveries.map((one: { totalPaise: number }) => one.totalPaise).sort()).toEqual([
      ...[10_000, 20_000, 30_000],
    ]);
    expect((await boss.get('/payouts')).payouts).toMatchObject([{ id, toCheck: 3 }]);
    const twice = await boss.call(
      'POST',
      '/payouts',
      payout([
        ['A', 1, 1],
        ['#a', 1, 1],
      ]),
    );
    expect(twice.status).toBe(400);
    const waiter = await till('waiter');
    expect((await waiter.call('GET', '/payouts')).status).toBe(403);
    await boss.ok(`/payouts/${id}/remove`, {});
    expect((await boss.get('/payouts')).payouts).toEqual([]);
  });

  test('a file becomes rows and is not kept', async () => {
    const { owner } = await shop();
    const res = await owner.send(
      ...(['POST', '/api/docks/delivery/file/read', 'Order ID,Order value\nP1,100'] as const),
    );
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).toContain('Order value');
  });
});

test('deleting a customer empties their address, also as a restore does it', async () => {
  const { boss, owner, tenantId, rider } = await shop();
  const [first, second] = [
    await onTheWay(boss, rider.staffId),
    (await boss.ok('/deliveries', homeOrder())).id as string,
  ];
  const who = (await boss.get(`/deliveries/${first}`)).customer.id as string;
  expect((await owner.send('POST', `/api/customers/${who}/delete`, {})).status).toBe(200);
  expect(await boss.get(`/deliveries/${first}`)).toMatchObject({ address: null, customer: null });
  const [run] = (await rider.get('/runs')).runs;
  expect(run).toMatchObject({ address: null, name: null, phone: null });
  const other = await boss.get(`/deliveries/${second}`);
  expect(other.address).toBe(ADDRESS);
  await world.superuser(
    `UPDATE customers SET name = NULL, phone = NULL, deleted_at = now()
      WHERE tenant_id = $1 AND id = $2`,
    [tenantId, other.customer.id],
  );
  const left = await world.superuser(
    'SELECT 1 AS one FROM dk_delivery_deliveries WHERE tenant_id = $1 AND address IS NOT NULL',
    [tenantId],
  );
  expect(left).toEqual([]);
});

test('two restaurants never meet', async () => {
  const [ours, theirs] = [await shop(), await shop()];
  const id = await onTheWay(theirs.boss, theirs.rider.staffId);
  const app = { name: 'Sample App', number: 'SAME' };
  await theirs.boss.ok('/deliveries', appOrder({ app }));
  await ours.boss.ok('/deliveries', appOrder({ app }));
  const { lines, customer } = await theirs.boss.get(`/deliveries/${id}`);
  const payoutId = randomUUID();
  await theirs.boss.ok(
    '/payouts',
    {
      ...{ app: 'Sample App', fromDay: DAY, toDay: DAY },
      lines: [{ number: 'SAME', valuePaise: 28_000, paidPaise: null }],
    },
    payoutId,
  );
  expect((await ours.boss.get('/deliveries')).total).toBe(1);
  for (const path of [`/deliveries/${id}`, `/payouts/${payoutId}`]) {
    expect((await ours.boss.call('GET', path)).status).toBe(404);
  }
  for (const [path, body] of [
    [`/deliveries/${id}`, { collectPaise: 0 }],
    [`/deliveries/${id}/packed`, {}],
    [`/deliveries/${id}/steps`, { step: 'delivered', cashPaise: 1 }],
    [`/lines/${lines[0].id}/tick`, { packed: false }],
    [`/payouts/${payoutId}/remove`, {}],
  ] as const) {
    expect(await ours.boss.refused(path, body), path).toBe('not_found');
  }
  // Neither their rider nor their customer.
  const mine = await ours.boss.ok('/deliveries', appOrder());
  await pack(ours.boss, mine.id);
  const send = { step: 'sent', riderStaffId: theirs.rider.staffId };
  expect(await ours.boss.refused(`/deliveries/${mine.id}/steps`, send)).toBe('no_rider');
  const steal = { customer: { id: customer.id, name: 'X' } };
  await ours.boss.call('POST', `/deliveries/${mine.id}`, steal);
  expect(JSON.stringify(await ours.boss.get(`/deliveries/${mine.id}`))).not.toContain('Meera');
  expect(await stageOf(theirs.boss, id)).toBe('sent');
});

test('works alone, beside another feature, and in every state', async () => {
  const place = await world.restaurant();
  const problems = await runDockMatrix({
    dock: world.dock,
    controlDb: world.get().databases.control,
    dataDb: world.get().dataDb,
    tenantId: place.tenantId,
    resolveSession: async (c) => {
      c.req.raw.headers.set('x-email-session', place.ownerKey);
      return world.get().staff.resolveTenantSession(c);
    },
    setDockControl: (dockId, stopped) =>
      withClient(world.cluster.url('postgres', 'control'), async (c) => {
        await c.query(
          `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
           ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
          [dockId, stopped],
        );
      }),
    setTenantDock: world.setSwitch,
    probeWrite: (app, origin, recordId) =>
      app.request('/api/docks/delivery/deliveries', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', 'x-record-id': recordId },
        body: JSON.stringify(appOrder()),
      }),
    probeRead: (app) => app.request('/api/docks/delivery/deliveries'),
    readContains: async (res, recordId) => (await res.text()).includes(recordId),
  });
  expect(problems).toEqual([]);
});

describe('the records', () => {
  test('cannot be rewritten, and are in the export', async () => {
    const place = await shop();
    const { boss, rider, owner } = place;
    const id = await onTheWay(boss, rider.staffId);
    await rider.ok('/runs/end', { step: 'delivered', deliveryId: id, cashPaise: 28_000 });
    await boss.ok('/handovers', {
      ...{ staffId: rider.staffId, heldPaise: 28_000, countedPaise: 28_000, reason: null },
    });
    const { dataDb } = world.get();
    type Tx = Parameters<Parameters<typeof dataDb.withTenant>[1]>[0];
    for (const change of [
      (tx: Tx) => tx.update(schema.steps).set({ cashPaise: 1 }),
      (tx: Tx) => tx.delete(schema.steps),
      (tx: Tx) => tx.delete(schema.deliveries),
      (tx: Tx) => tx.delete(schema.lines),
      (tx: Tx) => tx.update(schema.handovers).set({ countedPaise: 1 }),
      (tx: Tx) => tx.delete(schema.handed),
      (tx: Tx) => tx.delete(schema.payouts),
    ]) {
      await expect(dataDb.withTenant({ tenantId: place.tenantId }, change)).rejects.toMatchObject({
        cause: { code: '42501' },
      });
    }
    const res = await owner.send('POST', '/api/export', {});
    const files = Object.keys(unzipSync(new Uint8Array(await res.arrayBuffer())));
    for (const table of world.dock.manifest.tables) expect(files).toContain(`${table}.csv`);
  });

  test('match the database', async () => {
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, Object.values(schema)),
    );
    expect(drift).toEqual([]);
  });
});

test('each outlet has its own deliveries, cash and payouts', async () => {
  const place = await shop();
  const there = await place.second();
  const { manager } = there;
  const app = { name: 'Sample App', number: 'BOTH1' };
  const theirs = (await place.boss.ok('/deliveries', appOrder({ app }))).id;
  const run = await onTheWay(place.boss, place.rider.staffId);
  await place.boss.ok(`/deliveries/${run}/steps`, { step: 'delivered', cashPaise: 1_000 });
  const payout = {
    ...{ app: 'Sample App', fromDay: DAY, toDay: DAY },
    lines: [{ number: 'BOTH1', valuePaise: 100, paidPaise: 90 }],
  };
  const paid = (await place.boss.ok('/payouts', payout)).id;

  expect((await manager.get('/open')).deliveries).toEqual([]);
  expect((await manager.get('/deliveries')).total).toBe(0);
  expect((await manager.get('/cash')).holders).toEqual([]);
  expect((await manager.get('/payouts')).payouts).toEqual([]);
  expect((await manager.call('GET', `/deliveries/${theirs}`)).status).toBe(404);
  expect((await manager.call('GET', `/payouts/${paid}`)).status).toBe(404);
  const cancel = { step: 'cancelled', reason: 'customer' };
  expect((await manager.call('POST', `/deliveries/${theirs}/steps`, cancel)).status).not.toBe(200);
  expect(await stageOf(place.boss, theirs)).toBe('new');

  // The same app may send the same number to both.
  await manager.ok('/deliveries', appOrder({ app }));
  expect((await manager.get('/deliveries')).total).toBe(1);
  expect((await place.boss.get('/deliveries')).total).toBe(2);
});
