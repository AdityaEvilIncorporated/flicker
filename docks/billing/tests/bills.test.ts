import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { billingWorld, GSTIN, LEGAL, orderLine, RULES, typed } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = billingWorld();
const agreed = () => ({ agreedAt: world.clock.now.toISOString() });
const CHARGE = { percent: 10, taxClass: 'gst_5' };

describe('making a bill', () => {
  test('alone: typed items, with tax, whole rupees and everything a tax invoice says', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    await shop.turn('orders', false);
    const bill = await till.issue({
      lines: [
        typed('Thali', 12_345, { amount: { unit: 'piece', count: 2 } }),
        typed('Sweets', 80_000, { amount: { unit: 'gram', grams: 250 }, taxClass: 'gst_18' }),
      ],
      label: 'Table 4',
    });
    expect(bill).toMatchObject({
      number: 'A/2627/000001',
      title: 'TAX INVOICE',
      day: '2026-12-28',
      label: 'Table 4',
      business: { name: 'Cafe', ...LEGAL },
      subtotalPaise: 44_690,
      discount: null,
      serviceCharge: null,
      taxablePaise: 44_690,
      cgstPaise: 617 + 1_800,
      sgstPaise: 617 + 1_800,
      roundOffPaise: -24,
      totalPaise: 49_500,
      payablePaise: 49_500,
      void: null,
      refunds: [],
    });
    expect(bill.taxes).toEqual([
      { rate: 5, taxable: 24_690, cgst: 617, sgst: 617 },
      { rate: 18, taxable: 20_000, cgst: 1_800, sgst: 1_800 },
    ]);
    expect(await till.read(bill.billId)).toEqual(bill);
    expect((await shop.log()).map((l) => [l.action, l.amount_paise])).toEqual([
      ['bills.tax_changed', null],
      ['bills.issue', '49500'],
    ]);
  });

  test("an order's lines come from Orders, once: later items get a bill of their own", async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const gone = orderLine({ name: 'Lassi' });
    const orderId = await shop.order([orderLine({ taxClass: null }), gone]);
    await world.orders().calls.cancelLine({
      changeId: randomUUID(),
      orderId,
      lineId: gone.lineId,
      reason: 'No',
      approvalId: randomUUID(),
    });
    const bill = await till.issue({ orderIds: [orderId] });
    expect(bill.lines).toHaveLength(1);
    expect(bill.lines[0]).toMatchObject({ name: 'Thali', orderId, taxClass: 'gst_5' });
    expect(bill.totalPaise).toBe(10_500);

    const again = { orderIds: [orderId], number: await till.nextNumber(), totalPaise: 10_500 };
    expect(await till.refused('/bills', await till.input(again))).toEqual({
      reason: 'already_billed',
      billId: bill.billId,
      number: bill.number,
    });
    const more = orderLine({ name: 'Tea', unitPaise: 2_000, linePaise: 2_000 });
    await world.orders().calls.addLines({ changeId: randomUUID(), orderId, lines: [more] });
    const second = await till.issue({ orderIds: [orderId] });
    expect(second.lines.map((l) => l.name)).toEqual(['Tea']);
    const { body } = await till.call('GET', `/bills?orderId=${orderId}`);
    expect(body.bills.map((b: { number: string }) => b.number).sort()).toEqual([
      bill.number,
      second.number,
    ]);
  });

  test('says which lines are billed, until the bill is void', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const [one, two] = [await shop.order(), await shop.order()];
    const billed = async () => (await till.call('GET', `/billed?orders=${one},${two}`)).body.lines;
    expect(await billed()).toEqual([]);
    const bill = await till.issue({ orderIds: [one] });
    expect(await billed()).toEqual(
      bill.lines.map((l) => ({
        orderId: one,
        lineId: l.lineId,
        billId: bill.billId,
        number: bill.number,
      })),
    );
    await till.change(bill, '/void', { reason: 'Mistake', approvalId: null });
    expect(await billed()).toEqual([]);
    expect((await till.call('GET', '/billed?orders=x')).status).toBe(400);
    const kitchen = await shop.till('kitchen');
    expect((await kitchen.call('GET', `/billed?orders=${one}`)).status).toBe(403);
  });

  test('one bill for a table that ordered six times', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const place = { kind: 'table', placeId: randomUUID(), name: '4', sittingId: randomUUID() };
    const orderIds: string[] = [];
    for (let i = 0; i < 6; i++) orderIds.push(await shop.order(undefined, place));
    expect((await till.issue({ orderIds })).totalPaise).toBe(6 * 10_500);
    const again = await till.input({ lines: [typed()] });
    for (const orderId of orderIds) {
      const refusal = await till.refused('/bills', { ...again, lines: [], orderIds: [orderId] });
      expect(refusal.reason).toBe('already_billed');
    }
  });

  test('orders that cannot be billed: practice, held, cancelled, unknown, other tables, off', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const why = async (...orderIds: string[]) =>
      (
        await till.refused('/bills', {
          ...(await till.input({ lines: [typed()] })),
          lines: [],
          orderIds,
        })
      ).reason;
    const practice = await shop.order();
    world.orders().markPractice(practice);
    expect(await why(practice)).toBe('practice_order');
    const held = await shop.order();
    world.orders().setStage(held, 'draft');
    expect(await why(held)).toBe('order_held');
    world.orders().setStage(held, 'cancelled');
    expect(await why(held)).toBe('order_cancelled');
    expect(await why(randomUUID())).toBe('order_not_found');
    const at = (sittingId: string) => ({
      kind: 'table',
      placeId: randomUUID(),
      name: '4',
      sittingId,
    });
    const party = randomUUID();
    const [one, two, other] = [
      await shop.order(undefined, at(party)),
      await shop.order(undefined, at(party)),
      await shop.order(undefined, at(randomUUID())),
    ];
    expect(await why(one, other)).toBe('different_tables');
    expect((await till.issue({ orderIds: [one, two] })).totalPaise).toBe(21_000);
    // An order that was taken can still be billed once Orders is switched off.
    await shop.turn('orders', false);
    expect((await till.issue({ orderIds: [other] })).totalPaise).toBe(10_500);
    await world.setSwitch(shop.tenantId, 'orders', { approved: false, enabled: false });
    expect(await why(await shop.order())).toBe('orders_not_available');
    const rows = await world.superuser('SELECT 1 FROM dk_billing_bills WHERE tenant_id = $1', [
      shop.tenantId,
    ]);
    expect(rows).toHaveLength(2);
  });

  test('two devices bill the same order at once: one bill', async () => {
    const shop = await world.restaurant();
    const tills = [await shop.till(), await shop.till(), await shop.till('manager')];
    for (let round = 0; round < 5; round++) {
      const orderId = await shop.order([orderLine(), orderLine()], {
        kind: 'table',
        placeId: randomUUID(),
        name: '4',
        sittingId: randomUUID(),
      });
      const inputs = await Promise.all(tills.map((t) => t.input({ orderIds: [orderId] })));
      const answers = await Promise.all(tills.map((t, i) => t.call('POST', '/bills', inputs[i])));
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409]);
      const bill = answers.find((a) => a.status === 200)?.body.bill;
      for (const lost of answers.filter((a) => a.status === 409)) {
        expect(lost.body.refusal).toEqual({
          reason: 'already_billed',
          billId: bill.billId,
          number: bill.number,
        });
      }
      const { body } = await shop.bills.call('GET', `/bills?orderId=${orderId}`);
      expect(body.bills).toHaveLength(1);
    }
  });

  test('sent twice, also at once, it is one bill. The same id with other contents is refused', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const input = await till.input();
    const [a, b] = await Promise.all([
      till.call('POST', '/bills', input),
      till.call('POST', '/bills', input),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body).toEqual(b.body);
    const other = await till.input({ id: input.id, lines: [typed('Tea', 2_000)] });
    expect(await till.refused('/bills', other)).toEqual({ reason: 'id_used' });
  });

  test('no tax invoice before the restaurant is approved and its legal details are there', async () => {
    const shop = await world.restaurant({ legal: null });
    const till = await shop.till();
    const input = await till.input();
    expect(await till.refused('/bills', input)).toEqual({ reason: 'legal_details_needed' });
    await shop.giveDetails(LEGAL);
    const control = (status: string) =>
      withClient(world.cluster.url('postgres', 'control'), (c) =>
        c.query('UPDATE tenants SET status = $2 WHERE id = $1', [shop.tenantId, status]),
      );
    await control('pending');
    expect((await till.call('POST', '/bills', input)).status).not.toBe(200);
    await control('active');
    expect((await till.ok('/bills', input)).bill.number).toBe('A/2627/000001');
  });

  test('no bill before the tax is set, or with a tax type that does not fit the GSTIN', async () => {
    const shop = await world.restaurant({ rules: null });
    const till = await shop.till();
    const input = await till.input({ totalPaise: 10_500 });
    expect(await till.refused('/bills', input)).toEqual({ reason: 'tax_not_set' });
    await shop.setRules({ regime: 'unregistered' });
    expect(await till.refused('/bills', { ...input, totalPaise: 10_000 })).toEqual({
      reason: 'tax_type_mismatch',
    });
    await shop.setRules({ regime: 'composition' });
    const bill = (await till.ok('/bills', { ...input, totalPaise: 10_000 })).bill;
    expect(bill).toMatchObject({ title: 'BILL OF SUPPLY', cgstPaise: 0, taxes: [] });
  });

  test('a restaurant without a GST or an FSSAI number bills, and never charges GST', async () => {
    const legal = { ...LEGAL, gstin: null, fssai: null };
    const shop = await world.restaurant({ legal, rules: { ...RULES, regime: 'unregistered' } });
    const till = await shop.till();
    const input = await till.input({ totalPaise: 10_000 });
    const { bill } = await till.ok('/bills', input);
    expect(bill).toMatchObject({
      business: { gstin: null, fssai: null },
      totalPaise: 10_000,
      cgstPaise: 0,
      sgstPaise: 0,
      taxes: [],
    });
    await shop.setRules({ regime: 'regular' });
    expect(await till.refused('/bills', await till.input({ totalPaise: 10_500 }))).toEqual({
      reason: 'tax_type_mismatch',
    });
  });

  test('the setup list asks for the tax until bills can be made', async () => {
    const legal = { ...LEGAL, gstin: null };
    const shop = await world.restaurant({ legal, rules: null });
    const steps = () =>
      world.get().dataDb.withTenant({ tenantId: shop.tenantId }, async (tx) => {
        const session = { tenantId: shop.tenantId };
        return world.dock.setup?.steps({ tx, session, states: { billing: 'on' } });
      });
    expect(await steps()).toMatchObject([{ screen: 'tax', done: false }]);
    const till = await shop.till();
    // The till asked for its numbers, which copies the details. They have no GSTIN.
    await till.input({ totalPaise: 10_000 });
    await shop.setRules({ regime: 'regular' });
    expect(await steps()).toMatchObject([{ done: false }]);
    await shop.setRules({ regime: 'unregistered' });
    expect(await steps()).toMatchObject([{ done: true }]);
  });

  test('a total other than the one shown is not saved', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    expect(await till.refused('/bills', await till.input({ totalPaise: 10_000 }))).toEqual({
      reason: 'total_changed',
      totalPaise: 10_500,
    });
  });

  test('who may: a cashier bills, a waiter only sees bills, the kitchen sees none', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const input = await till.input();
    const waiter = await shop.till('waiter');
    const kitchen = await shop.till('kitchen');
    expect((await waiter.call('POST', '/bills', input)).status).toBe(403);
    expect((await kitchen.call('POST', '/bills', input)).status).toBe(403);
    expect((await till.call('POST', '/tax', RULES)).status).toBe(403);
    // The owner by email has no device, so no numbers.
    expect((await shop.bills.call('POST', '/bills', input)).status).not.toBe(200);
    const { bill } = await till.ok('/bills', input);
    expect((await waiter.read(bill.billId)).number).toBe(bill.number);
    expect((await shop.bills.read(bill.billId)).number).toBe(bill.number);
    expect((await kitchen.call('GET', `/bills/${bill.billId}`)).status).toBe(403);
    expect((await kitchen.call('GET', '/bills')).status).toBe(403);
    // Not the whole day's takings, only the bills of an order.
    expect((await waiter.call('GET', '/bills')).status).toBe(403);
    expect((await waiter.call('GET', '/bills?day=2026-12-28')).status).toBe(403);
    expect((await waiter.call('GET', `/bills?orderId=${randomUUID()}`)).status).toBe(200);
    expect((await till.call('GET', '/bills')).status).toBe(200);
  });

  test('lists pages, newest first, and one day', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const made: string[] = [];
    for (let i = 0; i < 5; i++) {
      world.clock.now = new Date(Date.parse('2026-12-28T06:30:00Z') + i * 6 * 3_600_000);
      made.unshift((await till.issue()).number);
    }
    const first = (await till.call('GET', '/bills?limit=2')).body;
    const rest = (await till.call('GET', `/bills?after=${first.next}`)).body;
    const numbers = [...first.bills, ...rest.bills].map((b: { number: string }) => b.number);
    expect(numbers).toEqual(made);
    // Midnight in India is between the second and the third.
    const day = (await till.call('GET', '/bills?day=2026-12-28')).body;
    expect(day.bills.map((b: { number: string }) => b.number)).toEqual(made.slice(3));
  });
});

describe('what a bill keeps', () => {
  test('old bills keep names, tax and business details when these change', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const orderId = await shop.order();
    const old = await till.issue({ orderIds: [orderId] });
    await shop.setRules({ regime: 'composition', roundToRupee: false });
    await shop.giveDetails({ ...LEGAL, legalName: 'Another Name', address: '2 New Road' });
    expect(await till.read(old.billId)).toEqual(old);
    const next = await till.issue();
    expect(next).toMatchObject({
      regime: 'composition',
      totalPaise: 10_000,
      business: { legalName: 'Another Name', address: '2 New Road', gstin: GSTIN },
    });
  });

  test('the database refuses to change or delete anything, for the app and for its owner', async () => {
    const shop = await world.restaurant({ rules: { ...RULES, serviceCharge: CHARGE } });
    const till = await shop.till('manager');
    const bill = await till.issue({ serviceCharge: agreed() });
    await till.ok(`/bills/${bill.billId}/service-charge/off`, {});
    const payablePaise = (await till.read(bill.billId)).payablePaise;
    await till.change(bill, '/split', { split: { kind: 'equal', people: 2 }, payablePaise });
    await till.change(bill, '/refunds', { amountPaise: 100, reason: 'Cold' });
    await till.change(await till.issue(), '/void', { reason: 'Wrong' });
    const { tables } = world.dock.manifest;
    expect(tables).toHaveLength(12);
    for (const table of tables) {
      const [row] = await world.superuser<{ n: string }>(
        `SELECT count(*) AS n FROM ${table} WHERE tenant_id = $1`,
        [shop.tenantId],
      );
      expect(Number(row?.n), table).toBeGreaterThan(0);
      for (const role of ['flicker_app', 'postgres'] as const) {
        for (const change of [
          `UPDATE ${table} SET created_at = now()`,
          `DELETE FROM ${table}`,
          `TRUNCATE ${table} CASCADE`,
        ]) {
          await expect(
            withClient(world.cluster.url(role, 'data'), async (c) => {
              await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [shop.tenantId]);
              await c.query(change);
            }),
            `${role}: ${change}`,
          ).rejects.toMatchObject({ code: '42501' });
        }
      }
    }
  });

  test('the database itself refuses what the app would never save', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const orderId = await shop.order();
    const bill = await till.issue({ orderIds: [orderId] });
    const other = await till.issue();
    const run = (text: string, values: unknown[]) =>
      world.superuser(text, [shop.tenantId, randomUUID(), ...values]);
    const refund = `INSERT INTO dk_billing_refunds (tenant_id, id, bill_id, amount_paise, reason, refunded_at)
                    VALUES ($1, $2, $3, $4, 'x', now())`;
    await expect(run(refund, [bill.billId, 10_501])).rejects.toThrow('More than the bill');
    await expect(
      run(
        `INSERT INTO dk_billing_splits (tenant_id, id, bill_id, kind, payable_paise, parts, split_at)
         VALUES ($1, $2, $3, 'equal', 100, '[{"amountPaise": 50}, {"amountPaise": 49}]', now())`,
        [bill.billId],
      ),
    ).rejects.toThrow('do not add up');
    // The same order's line on another bill, and one line more than the bill says.
    const copy = `INSERT INTO dk_billing_lines
        (tenant_id, id, bill_id, position, line_count, order_id, order_line_id, turn, name, unit,
         quantity, unit_paise, amount_paise, tax_class, discount_paise, taxable_paise, cgst_paise,
         sgst_paise, vat_paise)
      SELECT tenant_id, $2, $3, $4, $4, order_id, order_line_id, $5, name, unit, quantity, unit_paise,
             amount_paise, tax_class, 0, taxable_paise, cgst_paise, sgst_paise, vat_paise
        FROM dk_billing_lines WHERE tenant_id = $1 AND bill_id = $6`;
    await expect(run(copy, [other.billId, 1, 2, bill.billId])).rejects.toThrow('already on a bill');
    await expect(run(copy, [other.billId, 1, null, bill.billId])).rejects.toThrow('second bill');
    await expect(run(copy, [other.billId, 2, null, other.billId])).rejects.toMatchObject({
      code: '23503',
    });
    await till.change(other, '/refunds', { amountPaise: 100, reason: 'Cold' });
    await expect(
      run(
        `INSERT INTO dk_billing_voids (tenant_id, id, bill_id, kind, reason, voided_at)
         VALUES ($1, $2, $3, 'void', 'x', now())`,
        [other.billId],
      ),
    ).rejects.toThrow('has a refund');
  });
});

describe('discounts', () => {
  test('need a reason, and a PIN above the limit of the restaurant', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const small = await till.issue({ discount: { type: 'percent', value: 10, reason: 'Regular' } });
    expect(small.discount).toEqual({
      type: 'percent',
      value: 10,
      reason: 'Regular',
      amountPaise: 1_000,
      approvedBy: null,
    });
    expect(small.totalPaise).toBe(9_500);
    const bare = await till.input();
    const without = { ...bare, discount: { type: 'percent', value: 10 } };
    expect((await till.call('POST', '/bills', without)).status).toBe(400);

    const input = await till.input({
      discount: { type: 'amount', value: 1_001, reason: 'Long wait' },
    });
    expect(await till.refused('/bills', input)).toEqual({
      reason: 'needs_approval',
      action: 'discounts.give',
      amountPaise: 1_001,
    });
    const wrong = await shop.approve(till, 'discounts.give', input.id as string, 500);
    expect((await till.refused('/bills', { ...input, approvalId: wrong })).reason).toBe(
      'needs_approval',
    );
    const approvalId = await shop.approve(till, 'discounts.give', input.id as string, 1_001);
    const { bill } = await till.ok('/bills', { ...input, approvalId });
    expect(bill.discount.approvedBy).toBe(shop.people.manager);
    expect((await shop.log()).at(-1)).toMatchObject({
      action: 'discounts.give',
      amount_paise: '1001',
      approved_by: shop.people.manager,
    });
    // A manager gives it alone.
    const manager = await shop.till('manager');
    const own = await manager.issue({ discount: { type: 'percent', value: 100, reason: 'Us' } });
    expect(own).toMatchObject({ totalPaise: 0, discount: { approvedBy: null } });
  });

  test('more off than the bill is refused', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const discount = { type: 'amount', value: 10_001, reason: 'Oops' };
    expect(await till.refused('/preview', { lines: [typed()], discount })).toEqual({
      reason: 'amount_wrong',
    });
  });
});

describe('the service charge', () => {
  test('is on no bill unless staff add it, and who and when is kept', async () => {
    const shop = await world.restaurant({ rules: { ...RULES, serviceCharge: CHARGE } });
    const till = await shop.till();
    expect((await till.issue()).serviceCharge).toBeNull();
    const bill = await till.issue({ serviceCharge: agreed() });
    expect(bill).toMatchObject({
      subtotalPaise: 10_000,
      taxablePaise: 11_000,
      cgstPaise: 275,
      totalPaise: 11_600,
      serviceCharge: {
        percent: 10,
        amountPaise: 1_000,
        addedBy: shop.pins.cashier.id,
        agreedAt: world.clock.now.toISOString(),
        takenOff: null,
      },
    });
    expect((await shop.log()).at(-1)).toMatchObject({ action: 'bills.service_charge_added' });
  });

  test('cannot be added where the restaurant takes none, or agreed to in the future', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    expect(await till.refused('/preview', { lines: [typed()], serviceCharge: agreed() })).toEqual({
      reason: 'no_service_charge',
    });
    await shop.setRules({ serviceCharge: CHARGE });
    const late = new Date(world.clock.now.getTime() + 3_600_000).toISOString();
    const input = await till.input({ serviceCharge: { agreedAt: late } });
    expect(await till.refused('/bills', input)).toEqual({ reason: 'wrong_time' });
  });

  test('anyone on the staff takes it off in one tap, without a PIN. Twice is once', async () => {
    const shop = await world.restaurant({ rules: { ...RULES, serviceCharge: CHARGE } });
    const till = await shop.till();
    for (const role of ['kitchen', 'waiter', 'cashier'] as const) {
      const bill = await till.issue({ serviceCharge: agreed() });
      const person = await shop.till(role);
      const [one, two] = await Promise.all([
        person.ok(`/bills/${bill.billId}/service-charge/off`, {}),
        till.ok(`/bills/${bill.billId}/service-charge/off`, {}),
      ]);
      expect(one).toEqual({ billId: bill.billId, payablePaise: 10_500 });
      expect(two).toEqual(one);
      const now = await till.read(bill.billId);
      expect(now).toMatchObject({ totalPaise: 11_600, payablePaise: 10_500 });
      expect(now.serviceCharge?.takenOff).toMatchObject({ amountPaise: 1_100 });
    }
    const plain = await till.issue();
    expect(await till.refused(`/bills/${plain.billId}/service-charge/off`, {})).toEqual({
      reason: 'no_service_charge',
    });
  });

  test('taken off, what is left is what the bill would have been', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    for (const roundToRupee of [true, false]) {
      await shop.setRules({ roundToRupee, serviceCharge: { percent: 7, taxClass: 'gst_18' } });
      for (const unitPaise of [1, 49, 3_333, 98_765, 1_234_567]) {
        const what = {
          lines: [typed('Thali', unitPaise)],
          discount: { type: 'percent', value: 3, reason: 'Regular' },
        };
        const { totalPaise } = await till.ok('/preview', what);
        const bill = await till.issue({ ...what, serviceCharge: agreed() });
        const off = await till.ok(`/bills/${bill.billId}/service-charge/off`, {});
        expect(off.payablePaise).toBe(totalPaise);
      }
    }
  });
});

describe('void, refund and correction', () => {
  test('a void needs a manager and a reason, keeps the bill, and frees what was on it', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const orderId = await shop.order();
    const bill = await till.issue({ orderIds: [orderId] });
    const path = `/bills/${bill.billId}/void`;
    expect((await till.call('POST', path, {})).status).toBe(400);
    expect(await till.refused(path, { reason: 'Wrong table' })).toEqual({
      reason: 'needs_approval',
      action: 'bills.void',
      amountPaise: 10_500,
    });
    // A PIN for something else does not count.
    const other = await shop.approve(till, 'payments.reverse', bill.billId, 10_500);
    expect((await till.refused(path, { reason: 'x', approvalId: other })).reason).toBe(
      'needs_approval',
    );
    const approvalId = await shop.approve(till, 'bills.void', bill.billId, 10_500);
    const changeId = randomUUID();
    const body = { reason: 'Wrong table', approvalId };
    const gone = (await till.ok(path, body, changeId)).bill;
    expect(gone).toEqual({
      ...bill,
      people: { ...bill.people, [shop.people.manager]: 'The manager' },
      payablePaise: 0,
      void: {
        kind: 'void',
        reason: 'Wrong table',
        at: world.clock.now.toISOString(),
        staffId: shop.pins.cashier.id,
        approvedBy: shop.people.manager,
        otherBillId: null,
      },
    });
    expect((await till.ok(path, body, changeId)).bill).toEqual(gone);
    expect((await till.refused(path, { reason: 'Again' })).reason).toBe('already_void');
    expect(
      (await till.refused(`/bills/${bill.billId}/refunds`, { amountPaise: 1, reason: 'x' })).reason,
    ).toBe('bill_void');

    const next = await till.issue({ orderIds: [orderId] });
    expect(next.number).not.toBe(bill.number);
    const third = await shop.approve(till, 'bills.void', next.billId, 10_500);
    await till.change(next, '/void', { reason: 'Again', approvalId: third });
    expect((await till.issue({ orderIds: [orderId] })).lines).toHaveLength(1);
  });

  test('refunds need a manager, and never add up to more than the bill, also at once', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const bill = await till.issue();
    const path = `/bills/${bill.billId}/refunds`;
    const id = randomUUID();
    const wanted = { amountPaise: 4_000, reason: 'Cold food' };
    expect((await till.refused(path, wanted, id)).reason).toBe('needs_approval');
    const approvalId = await shop.approve(till, 'payments.reverse', id, 4_000);
    const after = (await till.ok(path, { ...wanted, approvalId }, id)).bill;
    expect(after).toMatchObject({ refundedPaise: 4_000, payablePaise: 10_500 });
    expect(after.refunds[0]).toMatchObject({ id, approvedBy: shop.people.manager });
    // Sent again: no second refund and no second PIN.
    expect((await till.ok(path, { ...wanted, approvalId }, id)).bill).toEqual(after);

    const manager = await shop.till('manager');
    const both = await Promise.all(
      [1, 2].map(() => manager.call('POST', path, { amountPaise: 4_000, reason: 'Cold' })),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)?.body.refusal).toEqual({
      reason: 'more_than_bill',
      leftPaise: 2_500,
    });
    expect((await manager.refused(`/bills/${bill.billId}/void`, { reason: 'x' })).reason).toBe(
      'has_refunds',
    );
  });

  test('a correction voids the old bill and points to it, both or neither', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const orderId = await shop.order();
    const old = await till.issue({ orderIds: [orderId] });
    const corrects = { billId: old.billId, reason: 'Forgot the tea', approvalId: null };
    const input = await till.input({ orderIds: [orderId], lines: [typed('Tea', 2_000)], corrects });
    expect((await till.refused('/bills', input)).reason).toBe('needs_approval');
    const approvalId = await shop.approve(till, 'bills.void', old.billId, 10_500);
    const ready = { ...input, corrects: { ...corrects, approvalId } };
    // Refused for another reason: the old bill stays, and so does the approval.
    expect((await till.refused('/bills', { ...ready, totalPaise: 1 })).reason).toBe(
      'total_changed',
    );
    expect((await till.read(old.billId)).void).toBeNull();
    const { bill } = await till.ok('/bills', ready);
    expect(bill).toMatchObject({ totalPaise: 12_600, correctsBillId: old.billId });
    expect((await till.read(old.billId)).void).toMatchObject({
      kind: 'correction',
      reason: 'Forgot the tea',
      otherBillId: bill.billId,
      approvedBy: shop.people.manager,
    });
  });

  test('the owner by email can void and refund', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const [one, two] = [await till.issue(), await till.issue()];
    await shop.bills.change(one, '/void', { reason: 'Test' });
    const back = await shop.bills.change(two, '/refunds', { amountPaise: 10_500, reason: 'Test' });
    expect(back).toMatchObject({ refundedPaise: 10_500, refunds: [{ staffId: null }] });
  });
});

describe('splitting', () => {
  test('by person and by item, the parts are exactly what is to be paid', async () => {
    const shop = await world.restaurant({ rules: { ...RULES, serviceCharge: CHARGE } });
    const till = await shop.till();
    const waiter = await shop.till('waiter');
    const bill = await till.issue({
      lines: [
        typed('Thali', 33_333),
        typed('Tea', 1_999),
        typed('Cake', 7_777, { taxClass: 'gst_18' }),
      ],
      serviceCharge: agreed(),
    });
    const { payablePaise } = bill;
    const equal = await waiter.change(bill, '/split', {
      split: { kind: 'equal', people: 7 },
      payablePaise,
    });
    const sum = (b: typeof bill) => b.split?.parts.reduce((s, p) => s + p.amountPaise, 0);
    expect(equal.split?.parts).toHaveLength(7);
    expect(sum(equal)).toBe(payablePaise);
    const people = [
      { lines: [{ position: 1, share: 1 }] },
      {
        lines: [
          { position: 1, share: 2 },
          { position: 2, share: 1 },
        ],
      },
      { lines: [{ position: 3, share: 1 }] },
      { lines: [] },
    ];
    const items = await waiter.change(bill, '/split', {
      split: { kind: 'items', people },
      payablePaise,
    });
    expect(sum(items)).toBe(payablePaise);
    expect(items.split?.parts[3]?.amountPaise).toBe(0);
    expect(items.split?.parts[1]?.lines).toEqual(people[1]?.lines);

    const without = { kind: 'items', people: people.slice(0, 2) };
    expect(
      await waiter.refused(`/bills/${bill.billId}/split`, { split: without, payablePaise }),
    ).toEqual({ reason: 'lines_do_not_match' });
    // Without the service charge the old split no longer fits.
    const off = await waiter.ok(`/bills/${bill.billId}/service-charge/off`, {});
    expect((await till.read(bill.billId)).split).toBeNull();
    expect(
      await waiter.refused(`/bills/${bill.billId}/split`, {
        split: { kind: 'equal', people: 2 },
        payablePaise,
      }),
    ).toEqual({ reason: 'total_changed', payablePaise: off.payablePaise });
  });
});

describe('the dock itself', () => {
  test('works in every state of its switch, and its records match the database', async () => {
    const shop = await world.restaurant();
    // The matrix sends its own requests, so it needs the cookies of a till that is signed in.
    const till = await shop.till();
    const sent = vi.spyOn(world.get().app, 'request');
    await till.call('GET', '/bills');
    const { cookie = '' } = sent.mock.calls[0]?.[1]?.headers as Record<string, string>;
    sent.mockRestore();
    let sequence = 0;
    const problems = await runDockMatrix({
      dock: world.dock,
      controlDb: world.get().databases.control,
      dataDb: world.get().dataDb,
      tenantId: shop.tenantId,
      resolveSession: async (c) =>
        c.req.header('cookie') === undefined
          ? { tenantId: shop.tenantId }
          : world.get().staff.resolveTenantSession(c),
      setDockControl: (dockId, stopped) =>
        withClient(world.cluster.url('postgres', 'control'), async (c) => {
          await c.query(
            `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
             ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
            [dockId, stopped],
          );
        }),
      setTenantDock: async (tenantId, dockId, flags) => {
        await world.setSwitch(tenantId, dockId, flags);
      },
      // No bill stays open: it is finished when it is made.
      hasOpenItems: false,
      probeWrite: (app, origin, id) =>
        app.request('/api/docks/billing/bills', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', 'x-record-id': id, cookie },
          body: JSON.stringify({
            id,
            lines: [typed()],
            number: { series: 'A', financialYear: '2627', sequence: ++sequence },
            totalPaise: 10_500,
          }),
        }),
      probeRead: (app) => app.request('/api/docks/billing/bills', { headers: { cookie } }),
      readContains: async (res, id) => {
        const { bills } = (await res.json()) as { bills: { billId: string }[] };
        return bills.some((b) => b.billId === id);
      },
    });
    expect(problems).toEqual([]);
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, Object.values(schema)),
    );
    expect(drift).toEqual([]);
  });

  test('switched off, old bills stay readable and nothing changes', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const bill = await till.issue();
    const input = await till.input();
    await shop.turn('billing', false);
    expect(await till.read(bill.billId)).toEqual(bill);
    for (const [path, body] of [
      ['/bills', input],
      [`/bills/${bill.billId}/void`, { reason: 'x' }],
      [`/bills/${bill.billId}/refunds`, { amountPaise: 1, reason: 'x' }],
      ['/tax', RULES],
    ] as const) {
      expect((await till.call('POST', path, body)).status).toBe(403);
    }
    await shop.turn('billing', true);
    expect((await till.ok('/bills', input)).bill.number).toBe('A/2627/000002');
  });

  test('another restaurant sees and changes nothing, and has the same numbers for itself', async () => {
    const mine = await world.restaurant();
    const theirs = await world.restaurant();
    const till = await mine.till('manager');
    const other = await theirs.till('manager');
    const input = await till.input();
    const { bill } = await till.ok('/bills', input);
    expect((await other.call('GET', `/bills/${bill.billId}`)).status).toBe(404);
    expect((await other.call('GET', '/bills')).body).toEqual({ bills: [], next: null });
    for (const [end, body] of [
      ['/void', { reason: 'x' }],
      ['/refunds', { amountPaise: 1, reason: 'x' }],
      ['/service-charge/off', {}],
      ['/split', { split: { kind: 'equal', people: 2 }, payablePaise: 10_500 }],
    ] as const) {
      expect(await other.refused(`/bills/${bill.billId}${end}`, body)).toEqual({
        reason: 'not_found',
      });
    }
    const orderId = await mine.order();
    await till.issue({ orderIds: [orderId] });
    expect((await other.call('GET', `/billed?orders=${orderId}`)).body).toEqual({ lines: [] });
    // Even the same id is another bill there.
    const same = await other.input({ id: input.id });
    expect((await other.ok('/bills', same)).bill.number).toBe(bill.number);
    expect(await till.read(bill.billId)).toEqual(bill);
  });

  test("the owner's download has every bill, its lines, refunds and why it was voided", async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const bill = await till.issue({ label: 'By the window' });
    await till.change(bill, '/void', { reason: 'Left early' });
    await till.change(await till.issue(), '/refunds', { amountPaise: 777, reason: 'Cold soup' });
    const res = await shop.owner.send('POST', '/api/export', {});
    expect(res.status).toBe(200);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const file = (name: string) => strFromU8(files[`dk_billing_${name}.csv`] ?? new Uint8Array());
    expect(file('bills')).toContain('A/2627/000001');
    expect(file('bills')).toContain('By the window');
    expect(file('lines')).toContain('Thali');
    expect(file('voids')).toContain('Left early');
    expect(file('refunds')).toContain('Cold soup');
    expect(file('businesses')).toContain(GSTIN);
    expect(file('tax_rules')).toContain('gst_5');
  });
});
