import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { BillLine } from '../offline-bodies';
import { billingWorld, LEGAL, offlineBill, orderLine, printed, RULES } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = billingWorld();
beforeEach(() => {
  // Records carry the time of the device, and sign-ins are checked against it.
  world.clock.now = new Date();
});

const CHARGE = { percent: 10, taxClass: 'gst_5' };
type Shop = Awaited<ReturnType<typeof world.restaurant>>;
const setUp = async (rules: object = RULES) => {
  const shop = await world.restaurant({ rules });
  const till = await shop.till();
  const numbers = await till.numbers();
  // The device's copies are older than what it makes with them.
  world.clock.now = new Date();
  return { shop, till, numbers, send: await shop.offline(till) };
};
const billedLine = (orderId: string, line: ReturnType<typeof orderLine>): BillLine => ({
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
const count = async (shop: Shop) =>
  (await world.superuser('SELECT 1 FROM dk_billing_bills WHERE tenant_id = $1', [shop.tenantId]))
    .length;

describe('bills made without internet', () => {
  test('arrive as they are on paper, once, and numbers go on after them', async () => {
    const { shop, till, numbers, send } = await setUp({ ...RULES, serviceCharge: CHARGE });
    const id = randomUUID();
    const record = { id, madeAt: new Date().toISOString() };
    const body = offlineBill(numbers, {
      label: 'Table 4',
      discount: { type: 'percent', value: 10, reason: 'Regular' },
      serviceCharge: { agreedAt: new Date().toISOString() },
    });
    expect(await send('bill.issue', body, record)).toBe('saved');
    expect(await send('bill.issue', body, record)).toBe('saved');
    const bill = await till.read(id);
    expect(bill).toMatchObject({
      number: printed(numbers, 1),
      madeOffline: true,
      issuedAt: record.madeAt,
      totalPaise: body.totalPaise,
      label: 'Table 4',
      business: LEGAL,
      staffId: shop.pins.cashier.id,
      serviceCharge: { percent: 10, addedBy: shop.pins.cashier.id },
      discount: { approvedBy: null },
    });
    expect(await count(shop)).toBe(1);
    expect((await till.issue()).number).toBe(printed(numbers, 2));
    // An earlier one may arrive after a later one.
    const late = offlineBill(numbers, { sequence: 9 });
    const early = offlineBill(numbers, { sequence: 8 });
    expect(await send('bill.issue', late)).toBe('saved');
    expect(await send('bill.issue', early)).toBe('saved');
  });

  test('belong to the outlet that made them, also when a device of another one brings them first', async () => {
    const { shop, till, numbers, send } = await setUp();
    const there = await shop.openSecond();
    const { pass } = (await (await till.send('POST', '/api/offline/start', {})).json()) as {
      pass: string;
    };
    const id = randomUUID();
    const record = { id, madeAt: new Date().toISOString(), pass };
    const body = offlineBill(numbers);
    expect(await (await shop.offline(there.manager))('bill.issue', body, record)).toBe('saved');
    expect((await there.manager.call('GET', `/bills/${id}`)).status).toBe(404);
    expect((await till.read(id)).number).toBe(printed(numbers, 1));
    // The one that made it sends it too, and hears that it is there.
    expect(await send('bill.issue', body, record)).toBe('saved');
    expect(await count(shop)).toBe(1);
  });

  test('a wrong amount, a taken number or other details are held, and no manager can force them', async () => {
    const { shop, till, numbers, send } = await setUp();
    const manager = await shop.till('manager');
    await till.issue();
    const good = offlineBill(numbers, { sequence: 5 });
    for (const [reason, body] of [
      ['amount_wrong', { ...good, totalPaise: good.totalPaise - 100 }],
      ['number_taken', offlineBill(numbers, { sequence: 1 })],
      ['details_differ', { ...good, business: { ...good.business, legalName: 'Not us' } }],
      ['tax_differs', { ...good, rules: { ...good.rules, discountLimitPercent: 100 } }],
      ['tax_type_mismatch', { ...good, business: { ...good.business, gstin: null } }],
    ] as const) {
      const id = randomUUID();
      expect(await send('bill.issue', body, { id })).toBe(`held: ${reason}`);
      expect(await shop.decide(manager, id)).toBe(`held: ${reason}`);
    }
    expect(await count(shop)).toBe(1);
  });

  test('another device billed the same order: held, then kept with its number but void', async () => {
    const { shop, till, numbers, send } = await setUp();
    const manager = await shop.till('manager');
    const line = orderLine();
    const orderId = await shop.order([line]);
    const first = await manager.issue({ orderIds: [orderId] });
    const id = randomUUID();
    const body = offlineBill(numbers, { lines: [billedLine(orderId, line)] });
    expect(await send('bill.issue', body, { id })).toBe('held: already_billed');
    expect(await count(shop)).toBe(1);
    expect(await shop.decide(manager, id)).toBe('review: already_billed');
    expect(await till.read(id)).toMatchObject({
      number: printed(numbers, 1),
      payablePaise: 0,
      void: {
        kind: 'duplicate',
        otherBillId: first.billId,
        approvedBy: shop.people.manager,
      },
    });
    // The first still counts, and can be voided and billed again.
    expect((await till.read(first.billId)).void).toBeNull();
    await manager.change(first, '/void', { reason: 'Wrong' });
    expect((await manager.issue({ orderIds: [orderId] })).totalPaise).toBe(10_500);
  });

  test('two devices without internet bill the same order, and both arrive at once', async () => {
    const { shop, numbers, send } = await setUp();
    const second = await shop.till();
    const other = await second.numbers();
    const sendOther = await shop.offline(second);
    const line = orderLine();
    const orderId = await shop.order([line]);
    const lines = [billedLine(orderId, line)];
    const answers = await Promise.all([
      send('bill.issue', offlineBill(numbers, { lines })),
      sendOther('bill.issue', offlineBill(other, { lines })),
    ]);
    expect(answers.sort()).toEqual(['held: already_billed', 'saved']);
    expect(await count(shop)).toBe(1);
  });

  test('practice orders never get a bill. A changed or unknown order is saved, to look at', async () => {
    const { shop, numbers, send } = await setUp();
    const manager = await shop.till('manager');
    const line = orderLine();
    const practice = await shop.order([line]);
    world.orders().markPractice(practice);
    const id = randomUUID();
    const body = offlineBill(numbers, { lines: [billedLine(practice, line)] });
    expect(await send('bill.issue', body, { id })).toBe('held: practice_order');
    expect(await shop.decide(manager, id)).toBe('held: practice_order');

    const dearer = orderLine({ unitPaise: 12_000, linePaise: 12_000 });
    const orderId = await shop.order([dearer]);
    const old = { ...billedLine(orderId, dearer), unitPaise: 10_000, linePaise: 10_000 };
    expect(await send('bill.issue', offlineBill(numbers, { lines: [old] }))).toBe(
      'review: order_changed',
    );
    const unknown = billedLine(randomUUID(), orderLine());
    expect(await send('bill.issue', offlineBill(numbers, { sequence: 2, lines: [unknown] }))).toBe(
      'review: order_missing',
    );
  });

  test('a discount above the limit needs the PIN of a manager', async () => {
    const { shop, till, numbers, send } = await setUp();
    const body = offlineBill(numbers, {
      discount: { type: 'percent', value: 20, reason: 'Long wait' },
    });
    const id = randomUUID();
    const madeAt = new Date().toISOString();
    expect(await send('bill.issue', body, { id, madeAt })).toBe('held: approval_missing');
    const approvalPass = await shop.approvalPass(till, 'discounts.give', id);
    const approvedAt = new Date().toISOString();
    expect(await send('bill.issue', body, { id, madeAt, approvalPass, approvedAt })).toBe('saved');
    expect((await till.read(id)).discount).toMatchObject({
      approvedBy: shop.people.manager,
      amountPaise: 2_000,
    });
  });

  test('tax rules that changed meanwhile: the bill keeps what is printed, and staff look', async () => {
    const { shop, till, numbers, send } = await setUp();
    await shop.setRules({ typedTaxClass: 'gst_18' });
    // A device counts in whole milliseconds: in the same one, the bill would seem older than the rules.
    await new Promise((done) => setTimeout(done, 5));
    const id = randomUUID();
    const body = offlineBill(numbers);
    expect(await send('bill.issue', body, { id })).toBe('review: old_tax_rules');
    expect((await till.read(id)).cgstPaise).toBe(250);
  });

  test('details and rules that the server never gave out: no manager can accept them', async () => {
    const { shop, till, numbers, send } = await setUp();
    const manager = await shop.till('manager');
    for (const [reason, made] of [
      ['details_unknown', { business: { ...numbers.business, id: randomUUID() } }],
      ['tax_unknown', { rules: { ...numbers.rules, id: randomUUID() } }],
    ] as const) {
      const id = randomUUID();
      const body = offlineBill({ ...numbers, ...made });
      expect(await send('bill.issue', body, { id })).toBe(`held: ${reason}`);
      expect(await shop.decide(manager, id)).toBe(`held: ${reason}`);
      expect((await till.call('GET', `/bills/${id}`)).status).toBe(404);
    }
  });

  test('a discount without its PIN on a bill that another device made too: staff are told', async () => {
    const { shop, till, numbers, send } = await setUp();
    const manager = await shop.till('manager');
    const line = orderLine();
    const orderId = await shop.order([line]);
    const first = await manager.issue({ orderIds: [orderId] });
    const id = randomUUID();
    const body = offlineBill(numbers, {
      lines: [billedLine(orderId, line)],
      discount: { type: 'percent', value: 50, reason: 'Long wait' },
    });
    expect(await send('bill.issue', body, { id })).toBe('held: approval_missing');
    expect(await shop.decide(manager, id)).toBe('review: already_billed');
    expect((await till.read(id)).void).toMatchObject({
      kind: 'duplicate',
      otherBillId: first.billId,
    });
  });

  test('a series or a year that does not fit waits for a manager', async () => {
    const { shop, numbers, send } = await setUp();
    const manager = await shop.till('manager');
    const wrong = randomUUID();
    const body = offlineBill({ ...numbers, series: 'Z' });
    expect(await send('bill.issue', body, { id: wrong })).toBe('held: wrong_series');
    expect(await shop.decide(manager, wrong)).toBe('saved');
    const year = randomUUID();
    const old = offlineBill({ ...numbers, financialYear: '1920' });
    expect(await send('bill.issue', old, { id: year })).toBe('held: wrong_year');
    expect(await shop.decide(manager, year)).toBe('saved');
  });

  test('a waiter cannot make one, and nothing is saved while Billing is off', async () => {
    const { shop, numbers, send } = await setUp();
    const asWaiter = await shop.offline(await shop.till('waiter'));
    expect(await asWaiter('bill.issue', offlineBill(numbers))).toBe('held: not_allowed');
    await shop.turn('billing', false);
    expect(await send('bill.issue', offlineBill(numbers))).toBe('held: dock_off');
    expect(await count(shop)).toBe(0);
  });

  test('a bill of another restaurant cannot be named', async () => {
    const { send, numbers } = await setUp();
    const theirs = await setUp();
    // Their copies are unknown here.
    const body = offlineBill({ ...numbers, business: theirs.numbers.business });
    expect(await send('bill.issue', body)).toBe('held: details_unknown');
    const bill = await theirs.till.issue();
    expect(await send('charge.off', { billId: bill.billId })).toBe('held: missing_record');
  });
});

describe('changes made without internet', () => {
  test('anyone takes the service charge off, twice is once, and a split follows', async () => {
    const { shop, till, numbers, send } = await setUp({ ...RULES, serviceCharge: CHARGE });
    const id = randomUUID();
    const serviceCharge = { agreedAt: new Date().toISOString() };
    await send('bill.issue', offlineBill(numbers, { serviceCharge }), { id });
    const kitchen = await shop.offline(await shop.till('kitchen'));
    expect(await kitchen('charge.off', { billId: id })).toBe('saved');
    expect(await send('charge.off', { billId: id })).toBe('saved');
    const split = { kind: 'equal', people: 4 };
    expect(await send('bill.split', { billId: id, split, payablePaise: 11_600 })).toBe(
      'held: total_changed',
    );
    expect(await send('bill.split', { billId: id, split, payablePaise: 10_500 })).toBe('saved');
    expect((await till.read(id)).split?.parts).toHaveLength(4);
    expect(await kitchen('bill.split', { billId: id, split, payablePaise: 10_500 })).toBe(
      'held: not_allowed',
    );
  });

  test('a bill that has not arrived yet: the change waits', async () => {
    const { send } = await setUp();
    expect(await send('charge.off', { billId: randomUUID() })).toBe('held: missing_record');
  });
});
