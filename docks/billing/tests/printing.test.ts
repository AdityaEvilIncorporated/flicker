import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import type { BillSlip } from '@flicker/schemas';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { billingWorld, GSTIN, LEGAL, offlineBill, orderLine, RULES, typed } from './world';

/** Bills go to the Printing dock, here a pretend one. */
vi.setConfig({ testTimeout: 30_000 });
const world = billingWorld();
beforeEach(() => {
  world.clock.now = new Date();
});
const CHARGE = { percent: 10, taxClass: 'gst_5' };
const agreed = () => ({ agreedAt: new Date().toISOString() });

async function setUp(rules: object = RULES) {
  const shop = await world.restaurant({ rules });
  await shop.turn('printing', true);
  return { shop, till: await shop.till(), manager: await shop.till('manager') };
}
type At = Awaited<ReturnType<typeof setUp>>['till'];
const press = async (at: At, bill: { billId: string }) =>
  (await at.ok(`/bills/${bill.billId}/print`, {})).slip;
const change = async (shop: Awaited<ReturnType<typeof setUp>>['shop'], at: At, bill: Bill) => ({
  reason: 'Wrong table',
  approvalId: await shop.approve(at, 'bills.void', bill.billId, bill.totalPaise),
});
type Bill = Awaited<ReturnType<At['issue']>>;

/** The lines above the total come to the total, as on paper. */
const addsUp = (s: BillSlip) =>
  s.subtotalPaise -
  (s.discount?.amountPaise ?? 0) +
  (s.serviceCharge?.amountPaise ?? 0) +
  s.taxes.reduce((sum, t) => sum + t.cgstPaise + t.sgstPaise, 0) +
  s.vat.reduce((sum, v) => sum + v.vatPaise, 0) -
  s.includedTaxPaise +
  s.roundOffPaise;

describe('a new bill', () => {
  test('is asked for once, with exactly what is on it', async () => {
    const { till } = await setUp({ ...RULES, serviceCharge: CHARGE });
    const input = await till.input({
      lines: [
        typed('Thali', 12_345, { amount: { unit: 'piece', count: 2 } }),
        typed('Sweets', 80_000, { amount: { unit: 'gram', grams: 250 }, taxClass: 'gst_18' }),
      ],
      label: 'Table 4',
      discount: { type: 'percent', value: 10, reason: 'Regular' },
      serviceCharge: agreed(),
    });
    const made = await till.ok('/bills', input);
    expect(made.slip).toEqual({ state: 'waiting', copy: false, losesText: false });
    // The answer was lost, so the device sends it again.
    await till.ok('/bills', input);
    const [slip, ...more] = world.paper();
    expect(more).toEqual([]);
    const { bill } = made;
    expect(slip).toMatchObject({
      ...{ thingId: bill.billId, partId: null, customerId: null },
      ...{ asked: false, copy: false, madeOffline: false, practice: false },
    });
    expect(slip?.content).toMatchObject({
      business: { name: 'Cafe', address: `${LEGAL.legalName}, ${LEGAL.address}`, gstin: GSTIN },
      number: bill.number,
      place: { kind: 'label', name: 'Table 4' },
      lines: [
        { name: 'Thali', unitPaise: 12_345, linePaise: 24_690 },
        { name: 'Sweets', amount: { unit: 'gram', grams: 250 }, linePaise: 20_000 },
      ],
      discount: { label: 'Discount 10%', amountPaise: 4_469 },
      serviceCharge: { percent: 10, amountPaise: 4_022, takenOffPaise: null },
      includedTaxPaise: 0,
      totalPaise: bill.totalPaise,
      void: false,
    });
    expect(addsUp(slip?.content as BillSlip)).toBe(bill.totalPaise);
  });

  test('from an order, with its size and extras, and tax inside the price', async () => {
    const { shop, till } = await setUp();
    const orderId = await shop.order([
      orderLine({ variantName: 'Large', taxClass: 'vat_10_incl' }),
      orderLine({ name: 'Lassi' }),
    ]);
    const bill = await till.issue({ orderIds: [orderId] });
    const [slip] = world.paper();
    expect(slip?.content).toMatchObject({
      place: null,
      lines: [{ name: 'Thali', variantName: 'Large' }, { variantName: null }],
    });
    expect(slip?.content.includedTaxPaise).toBeGreaterThan(0);
    expect(addsUp(slip?.content as BillSlip)).toBe(bill.totalPaise);
  });

  test('with a name that the printer cannot write says so to whoever made it', async () => {
    const { till } = await setUp();
    const made = await till.ok('/bills', await till.input({ lines: [typed('थाली')] }));
    expect(made.slip).toMatchObject({ losesText: true });
    expect(world.paper()[0]?.content.lines[0]?.name).toBe('थाली');
  });
});

describe('the bill is made whatever happens to the paper', () => {
  test('with Printing off, as before', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const made = await till.ok('/bills', await till.input());
    expect(made.slip).toBeNull();
    expect(await press(till, made.bill)).toBeNull();
    expect(world.printing().asked).toEqual([]);
  });

  test('when Printing refuses, or breaks', async () => {
    const { till } = await setUp();
    const printing = world.printing();
    printing.refuseNext('outlet_needed');
    const refused = await till.ok('/bills', await till.input());
    expect(refused.slip).toMatchObject({ state: 'not_asked' });
    printing.answerNext('print', { ok: true, value: 'nonsense' } as never);
    const broken = await till.ok('/bills', await till.input());
    expect(broken.slip).toMatchObject({ state: 'not_asked' });
    for (const { bill } of [refused, broken]) {
      expect(await till.read(bill.billId)).toEqual(bill);
      expect(await press(till, bill)).toMatchObject({ state: 'waiting', copy: false });
    }
  });
});

describe('pressing Print', () => {
  test('gives the bill first, and a copy once it is out', async () => {
    const { till } = await setUp();
    const printing = world.printing();
    printing.setWish('ask');
    const { bill, slip } = await till.ok('/bills', await till.input());
    expect(slip.state).toBe('asking');
    // Pressed twice while it waits is still one bill.
    await press(till, bill);
    expect(await press(till, bill)).toMatchObject({ copy: false });
    expect(world.paper().map((s) => [s.thingId, s.asked, s.copy])).toEqual([
      [bill.billId, false, false],
      [bill.billId, true, false],
      [bill.billId, true, false],
    ]);
    printing.setPrinted(bill.billId);
    expect(await press(till, bill)).toMatchObject({ state: 'waiting', copy: true });
    expect(world.paper().at(-1)).toMatchObject({ copy: true, asked: true });
  });

  test('on an old bill gives a copy, because nobody remembers whether it was printed', async () => {
    const { till } = await setUp();
    const bill = await till.issue();
    world.clock.now = new Date(Date.now() + 15 * 24 * 3_600_000);
    expect(await press(till, bill)).toMatchObject({ copy: true });
    expect(world.paper().at(-1)).toMatchObject({ copy: true });
  });

  test('is for whoever takes money, and never for another restaurant', async () => {
    const { shop, till } = await setUp();
    const bill = await till.issue();
    const waiter = await shop.till('waiter');
    expect(await press(waiter, bill)).not.toBeNull();
    const cook = await shop.till('kitchen');
    const path = `/bills/${bill.billId}/print`;
    expect((await cook.call('POST', path, {})).status).toBe(403);
    const other = await setUp();
    const before = world.paper().length;
    expect(await other.till.refused(path, {})).toEqual({ reason: 'not_found' });
    expect(world.paper()).toHaveLength(before);
  });

  test('still works while Billing is read-only', async () => {
    const { shop, till } = await setUp();
    const bill = await till.issue();
    await wait(20);
    await shop.readOnly(new Date());
    expect(await press(till, bill)).toMatchObject({ state: 'waiting', copy: false });
  });
});

describe('a bill that changes', () => {
  test('before it came out: only the new paper does, with the service charge taken off', async () => {
    const { till } = await setUp({ ...RULES, serviceCharge: CHARGE });
    const bill = await till.issue({ serviceCharge: agreed() });
    await till.change(bill, '/service-charge/off');
    const after = await till.read(bill.billId);
    const [old, now, ...more] = world.paper();
    expect(more).toEqual([]);
    expect(now?.partId).not.toBeNull();
    expect(now).toMatchObject({ thingId: bill.billId, asked: true, copy: false });
    const { takenOffPaise } = now?.content.serviceCharge ?? {};
    expect(takenOffPaise).toBe(after.totalPaise - after.payablePaise);
    expect(old?.content.serviceCharge?.takenOffPaise).toBeNull();
    // The old one is withdrawn: it never prints.
    const { calls } = world.printing();
    const left = { changeId: randomUUID(), kind: 'bill' as const, thingId: bill.billId };
    expect(await calls.withdraw({ ...left, partId: null })).toMatchObject({
      value: { state: 'skipped' },
    });
    expect(await press(till, bill)).toMatchObject({ copy: false });
  });

  test('while staff are still asked: they are asked about the new one', async () => {
    const { till } = await setUp({ ...RULES, serviceCharge: CHARGE });
    world.printing().setWish('ask');
    const bill = await till.issue({ serviceCharge: agreed() });
    await till.change(bill, '/service-charge/off');
    expect(world.paper().at(-1)).toMatchObject({ asked: false });
  });

  test('after it came out: nothing by itself, and Print gives a copy with the new amount', async () => {
    const { till } = await setUp({ ...RULES, serviceCharge: CHARGE });
    const bill = await till.issue({ serviceCharge: agreed() });
    world.printing().setPrinted(bill.billId);
    await till.change(bill, '/service-charge/off');
    expect(world.paper()).toHaveLength(1);
    expect(await press(till, bill)).toMatchObject({ copy: true });
    expect(world.paper().at(-1)?.content.serviceCharge?.takenOffPaise).toBeGreaterThan(0);
  });

  test('voided: what waited never comes out, and only a person can print it, as void', async () => {
    const { shop, till } = await setUp();
    const bill = await till.issue();
    await till.change(bill, '/void', await change(shop, till, bill));
    expect(world.paper()).toHaveLength(1);
    await press(till, bill);
    expect(world.paper().at(-1)).toMatchObject({ copy: false, content: { void: true } });
  });

  test('corrected: the new bill prints instead of the old one', async () => {
    const { shop, till } = await setUp();
    const bill = await till.issue();
    const right = await till.issue({
      lines: [typed('Thali', 9_000)],
      corrects: { billId: bill.billId, ...(await change(shop, till, bill)) },
    });
    const asked = world
      .printing()
      .asked.map((a) => [a.call, (a.input as { thingId: string }).thingId]);
    expect(asked).toEqual([
      ['print', bill.billId],
      ['withdraw', bill.billId],
      ['print', right.billId],
    ]);
  });
});

describe('made without internet', () => {
  test('is asked for once, and Printing knows that the device may have printed it', async () => {
    const { shop, till } = await setUp({ ...RULES, serviceCharge: CHARGE });
    const numbers = await till.numbers();
    world.clock.now = new Date();
    const send = await shop.offline(till);
    const id = randomUUID();
    const record = { id, madeAt: new Date().toISOString() };
    const body = offlineBill(numbers, { serviceCharge: agreed() });
    expect(await send('bill.issue', body, record)).toBe('saved');
    expect(await send('bill.issue', body, record)).toBe('saved');
    expect(world.paper()).toMatchObject([{ thingId: id, partId: null, madeOffline: true }]);
    const off = { id: randomUUID(), madeAt: new Date().toISOString() };
    expect(await send('charge.off', { billId: id }, off)).toBe('saved');
    expect(await send('charge.off', { billId: id }, off)).toBe('saved');
    // Named after the change, as the device names it.
    expect(world.paper().map((s) => s.partId)).toEqual([null, off.id]);
  });

  test('a second bill for the same food, void from the start, does not print by itself', async () => {
    const { shop, till, manager } = await setUp();
    const numbers = await till.numbers();
    world.clock.now = new Date();
    const send = await shop.offline(till);
    const line = orderLine();
    const orderId = await shop.order([line]);
    await till.issue({ orderIds: [orderId] });
    const { lineId, name, variantName, amount, unitPaise, linePaise } = line;
    const billed = { orderId, lineId, name, variantName, amount, unitPaise, linePaise };
    const body = offlineBill(numbers, {
      sequence: 8,
      lines: [{ ...billed, taxClass: 'gst_5', choices: [] }],
    });
    const id = randomUUID();
    expect(await send('bill.issue', body, { id })).toBe('held: already_billed');
    expect(world.paper()).toHaveLength(1);
    expect(await shop.decide(manager, id)).toContain('already_billed');
    expect(world.paper()).toHaveLength(1);
    expect((await till.read(id)).void).not.toBeNull();
  });
});
