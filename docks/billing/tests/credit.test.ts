import { randomUUID } from 'node:crypto';
import { withClient } from '@flicker/db/testing';
import { gstinCheckDigit } from '@flicker/station/legal/check';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test, vi } from 'vitest';
import type { BillView } from '../api/store';
import { billingWorld, LEGAL, offlineBill, RULES, typed } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = billingWorld();

const CHARGE = { percent: 10, taxClass: 'gst_5' };
const agreed = () => ({ agreedAt: world.clock.now.toISOString() });
const at = (iso: string) => (world.clock.now = new Date(iso));
const KEYS = ['taxablePaise', 'cgstPaise', 'sgstPaise', 'vatPaise', 'roundOffPaise'] as const;
const sum = <T>(all: readonly T[], of: (one: T) => number) => all.reduce((n, x) => n + of(x), 0);
/** Three taxes, a service charge and a total that is rounded. */
const mixed = () => ({
  lines: [
    typed('Thali', 33_333),
    typed('Cake', 7_777, { taxClass: 'gst_18' }),
    typed('Beer', 25_050, { taxClass: 'vat_2000_incl' }),
  ],
  serviceCharge: agreed(),
});
const BUYER = {
  name: 'Blue Door LLP',
  address: '4 Hill Road, Pune 411001',
  gstin: `27ABCDE1234F1Z${gstinCheckDigit('27ABCDE1234F1Z')}`,
};
const NONE = { legal: { ...LEGAL, gstin: null }, rules: { ...RULES, regime: 'unregistered' } };

/** All of the bill is given back, no more and no less, in every tax and every line. */
function expectAllBack(bill: BillView) {
  for (const key of KEYS)
    expect(
      sum(bill.creditNotes, (n) => n[key]),
      key,
    ).toBe(bill[key]);
  const back = (position: number) =>
    sum(bill.creditNotes, (n) => n.lines.find((l) => l.position === position)?.taxablePaise ?? 0);
  for (const l of bill.lines) expect(back(l.position)).toBe(l.taxablePaise);
  expect(back(0)).toBe(bill.serviceCharge?.amountPaise ?? 0);
}

describe('a refund of a tax invoice', () => {
  test('makes a credit note with its own number and the tax of what is given back', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const bill = await till.issue();
    expect(bill.creditNotes).toEqual([]);
    at('2027-01-02T06:30:00Z');
    const id = randomUUID();
    const refund = { amountPaise: 4_000, reason: 'Cold food' };
    const after = await till.change(bill, '/refunds', refund, id);
    expect(after.creditNotes).toEqual([
      {
        id: expect.any(String),
        number: 'C-A/2627/000001',
        day: '2027-01-02',
        issuedAt: '2027-01-02T06:30:00.000Z',
        refundId: id,
        reason: 'Cold food',
        lines: [{ position: 1, taxablePaise: 3_810, cgstPaise: 95, sgstPaise: 95, vatPaise: 0 }],
        taxablePaise: 3_810,
        cgstPaise: 95,
        sgstPaise: 95,
        vatPaise: 0,
        taxes: [{ rate: 5, taxable: 3_810, cgst: 95, sgst: 95 }],
        vatTotals: [],
        roundOffPaise: 0,
        totalPaise: 4_000,
      },
    ]);
    // The bill itself is as it was, and the same request again makes no second note.
    expect(after).toMatchObject({ totalPaise: 10_500, number: bill.number, void: null });
    expect(await till.change(bill, '/refunds', refund, id)).toEqual(after);
    const done = await till.change(bill, '/refunds', { amountPaise: 6_500, reason: 'All of it' });
    expect(done.creditNotes.map((n) => n.number)).toEqual(['C-A/2627/000001', 'C-A/2627/000002']);
    expectAllBack(done);
    expect((await shop.log()).filter((l) => l.action === 'bills.credit_note')).toHaveLength(2);
  });

  test('in parts, with several taxes, a service charge and rounding, adds up to the bill', async () => {
    const shop = await world.restaurant({ rules: { ...RULES, serviceCharge: CHARGE } });
    const till = await shop.till('manager');
    let bill = await till.issue(mixed());
    expect(bill.roundOffPaise).not.toBe(0);
    for (const amountPaise of [1, 9_999, 20_000]) {
      bill = await till.change(bill, '/refunds', { amountPaise, reason: 'Part' });
    }
    const left = bill.payablePaise - bill.refundedPaise;
    bill = await till.change(bill, '/refunds', { amountPaise: left, reason: 'Rest' });
    expect(bill.creditNotes).toHaveLength(4);
    expectAllBack(bill);
  });

  test('one line made smaller has the tax of that line, and no more than the line', async () => {
    const shop = await world.restaurant({ rules: { ...RULES, serviceCharge: CHARGE } });
    const till = await shop.till('manager');
    const bill = await till.issue(mixed());
    const path = `/bills/${bill.billId}/refunds`;
    const cake = (amountPaise: number, position = 2) => ({
      amountPaise,
      reason: 'One cake less',
      lines: [{ position, amountPaise }],
    });
    const { creditNotes } = await till.change(bill, '/refunds', cake(1_180));
    expect(creditNotes[0]).toMatchObject({
      lines: [{ position: 2, taxablePaise: 1_000, cgstPaise: 90, sgstPaise: 90 }],
      taxes: [{ rate: 18, taxable: 1_000, cgst: 90, sgst: 90 }],
      totalPaise: 1_180,
    });
    // 77.77 and twice 7.00 of tax, less what went back.
    expect(await till.refused(path, cake(8_000))).toEqual({
      reason: 'more_than_line',
      position: 2,
      leftPaise: 9_177 - 1_180,
    });
    expect((await till.refused(path, cake(100, 9))).reason).toBe('lines_do_not_match');
    expect((await till.call('POST', path, { ...cake(100), amountPaise: 99 })).status).toBe(400);
    expect((await till.read(bill.billId)).creditNotes).toHaveLength(1);
    const left = bill.payablePaise - 1_180;
    expectAllBack(await till.change(bill, '/refunds', { amountPaise: left, reason: 'Rest' }));
  });

  test('two devices at once: never more than the bill, and no number twice or left out', async () => {
    const shop = await world.restaurant();
    const [a, b] = [await shop.till('manager'), await shop.till('manager')];
    const bills = [await a.issue(), await a.issue()] as const;
    const tries = Array.from({ length: 24 }, (_, i) =>
      (i % 2 === 0 ? a : b).call('POST', `/bills/${bills[i % 3 === 0 ? 1 : 0].billId}/refunds`, {
        amountPaise: 1_500,
        reason: 'Cold',
      }),
    );
    const saved = (await Promise.all(tries)).filter((r) => r.status === 200).length;
    const now = await Promise.all(bills.map((b) => a.read(b.billId)));
    expect(saved).toBe(14);
    for (const bill of now) {
      expect(bill.refundedPaise).toBe(10_500);
      expectAllBack(bill);
    }
    const numbers = now.flatMap((b) => b.creditNotes.map((n) => n.number));
    const letters = new Set(numbers.map((n) => n.split('/')[0]));
    const expected = [...letters].flatMap((s) =>
      Array.from(
        { length: numbers.filter((n) => n.startsWith(`${s}/`)).length },
        (_, i) => `${s}/2627/${String(i + 1).padStart(6, '0')}`,
      ),
    );
    expect(numbers.sort()).toEqual(expected.sort());
  });

  test('an owner without a device has a series too, and a new year begins at 1', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const bill = await till.issue();
    const part = { amountPaise: 1_000, reason: 'Cold' };
    const last = async (by: Pick<typeof till, 'change'>) =>
      (await by.change(bill, '/refunds', part)).creditNotes.at(-1)?.number;
    expect(await last(shop.bills)).toBe('C-0/2627/000001');
    expect(await last(till)).toBe('C-A/2627/000001');
    // Half past midnight in India on 1 April.
    at('2027-03-31T19:00:00Z');
    expect(await last(till)).toBe('C-A/2728/000001');
    expect(await last(shop.bills)).toBe('C-0/2728/000001');
  });

  test('an owner without a device refunds at two outlets, and no number is given out twice', async () => {
    const shop = await world.restaurant();
    const there = await shop.openSecond();
    const here = await (await shop.till('manager')).issue();
    const second = await there.manager.issue();
    const last = async (by: typeof shop.bills, bill: BillView) =>
      (await by.change(bill, '/refunds', { amountPaise: 1_000, reason: 'Cold' })).creditNotes.at(-1)
        ?.number;
    expect(await last(shop.bills, here)).toBe('C-0/2627/000001');
    const first = await last(there.bills, second);
    expect(first).toMatch(/^C-0[0-9A-Z]{3}\/2627\/0001$/);
    // Each goes on with its own.
    expect(await last(shop.bills, here)).toBe('C-0/2627/000002');
    expect(await last(there.bills, second)).toBe(first?.replace(/1$/, '2'));
  });

  test('without GST registration, and in the composition scheme, there is no credit note', async () => {
    const open = [
      await world.restaurant(NONE),
      await world.restaurant({ rules: { ...RULES, regime: 'composition' } }),
    ];
    for (const shop of open) {
      await shop.setRules({
        regime: shop === open[0] ? 'unregistered' : 'composition',
        serviceCharge: CHARGE,
      });
      const till = await shop.till('manager');
      const bill = await till.issue({ serviceCharge: agreed() });
      const lines = [{ position: 1, amountPaise: 100 }];
      expect(
        await till.refused(`/bills/${bill.billId}/refunds`, {
          amountPaise: 100,
          reason: 'x',
          lines,
        }),
      ).toEqual({ reason: 'no_credit_note' });
      const back = await till.change(bill, '/refunds', { amountPaise: 100, reason: 'x' });
      expect(back).toMatchObject({ refundedPaise: 100, creditNotes: [], serviceCode: null });
      const other = await till.issue({ serviceCharge: agreed() });
      await till.ok(`/bills/${other.billId}/service-charge/off`, {});
      expect((await till.change(other, '/void', { reason: 'x' })).creditNotes).toEqual([]);
    }
  });
});

describe('a service charge taken off after the bill', () => {
  test('makes a credit note for the charge and its tax', async () => {
    const shop = await world.restaurant({ rules: { ...RULES, serviceCharge: CHARGE } });
    const till = await shop.till('manager');
    const bill = await till.issue({ serviceCharge: agreed() });
    await till.ok(`/bills/${bill.billId}/service-charge/off`, {});
    const off = await till.read(bill.billId);
    expect(off.creditNotes).toMatchObject([
      {
        number: 'C-A/2627/000001',
        refundId: null,
        reason: 'Service charge taken off',
        lines: [{ position: 0, taxablePaise: 1_000, cgstPaise: 25, sgstPaise: 25 }],
        roundOffPaise: 50,
        totalPaise: 1_100,
      },
    ]);
    // Voided as well, the same tax would come off twice.
    const reason = 'Wrong';
    expect(await till.refused(`/bills/${bill.billId}/void`, { reason })).toEqual({
      reason: 'has_credit_note',
    });
    const corrects = { billId: bill.billId, reason, approvalId: null };
    expect(await till.refused('/bills', await till.input({ corrects }))).toEqual({
      reason: 'has_credit_note',
    });
    expectAllBack(
      await till.change(bill, '/refunds', { amountPaise: off.payablePaise, reason: 'Rest' }),
    );
  });

  test('also after a refund, until one took a part of the charge', async () => {
    const shop = await world.restaurant({ rules: { ...RULES, serviceCharge: CHARGE } });
    const till = await shop.till('manager');
    const off = (bill: { billId: string }) => `/bills/${bill.billId}/service-charge/off`;
    const part = { amountPaise: 1_000, reason: 'Cold' };
    // From everything in proportion, and from one line.
    for (const lines of [null, [{ position: 1, amountPaise: 1_000 }]]) {
      const bill = await till.issue(mixed());
      const { creditNotes } = await till.change(bill, '/refunds', { ...part, lines });
      expect(creditNotes[0]?.lines.map((l) => l.position)).not.toContain(0);
      const { payablePaise } = await till.ok(off(bill), {});
      const rest = { amountPaise: payablePaise - 1_000, reason: 'Rest' };
      expectAllBack(await till.change(bill, '/refunds', rest));
    }
    const bill = await till.issue(mixed());
    const big = { amountPaise: bill.payablePaise - 100, reason: 'Cold' };
    await till.change(bill, '/refunds', big);
    expect(await till.refused(off(bill), {})).toEqual({ reason: 'has_refunds' });
  });

  test('a bill that was rounded down goes back whole when its lines are named', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    // 105.00 and 52.31 with their tax. The bill is for 157.
    const bill = await till.issue({ lines: [typed('Tea', 10_000), typed('Bun', 4_981)] });
    expect(bill.roundOffPaise).toBeLessThan(0);
    const [tea, bun] = bill.lines.map((l) => l.taxablePaise + l.cgstPaise + l.sgstPaise);
    const back = (lines: { position: number; amountPaise: number }[]) => ({
      amountPaise: lines.reduce((sum, l) => sum + l.amountPaise, 0),
      reason: 'Cold',
      lines,
    });
    await till.change(bill, '/refunds', back([{ position: 1, amountPaise: tea ?? 0 }]));
    // All that is left to pay is a little less than the bun.
    const amountPaise = bill.payablePaise - (tea ?? 0);
    expect(amountPaise).toBe((bun ?? 0) + bill.roundOffPaise);
    expectAllBack(await till.change(bill, '/refunds', back([{ position: 2, amountPaise }])));
  });

  test('made without internet, the note is numbered when the record arrives', async () => {
    world.clock.now = new Date();
    const shop = await world.restaurant({ rules: { ...RULES, serviceCharge: CHARGE } });
    const till = await shop.till();
    const numbers = await till.numbers();
    world.clock.now = new Date();
    const send = await shop.offline(till);
    const id = randomUUID();
    const serviceCharge = { agreedAt: new Date().toISOString() };
    await send('bill.issue', offlineBill(numbers, { serviceCharge }), { id });
    const off = { id: randomUUID(), madeAt: new Date().toISOString() };
    expect(await send('charge.off', { billId: id }, off)).toBe('saved');
    expect(await send('charge.off', { billId: id }, off)).toBe('saved');
    const { creditNotes } = await till.read(id);
    expect(creditNotes).toHaveLength(1);
    expect(creditNotes[0]?.number).toMatch(/^C-A\/\d{4}\/000001$/);
  });
});

describe('a void', () => {
  test('only in the month of the bill, by the clock in India. After it, a full credit note', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const [one, two] = [await till.issue(), await till.issue()];
    // One minute before midnight in India on 31 December, and midnight.
    at('2026-12-31T18:29:00Z');
    expect((await till.change(one, '/void', { reason: 'Wrong' })).void).not.toBeNull();
    at('2026-12-31T18:30:00Z');
    const reason = 'Wrong';
    expect(await till.refused(`/bills/${two.billId}/void`, { reason })).toEqual({
      reason: 'month_over',
    });
    const corrects = { billId: two.billId, reason, approvalId: null };
    expect(await till.refused('/bills', await till.input({ corrects }))).toEqual({
      reason: 'month_over',
    });
    await expect(
      world.superuser(
        `INSERT INTO dk_billing_voids (tenant_id, id, bill_id, kind, reason, voided_at)
         VALUES ($1, $2, $3, 'void', 'x', $4)`,
        [shop.tenantId, randomUUID(), two.billId, world.clock.now],
      ),
    ).rejects.toThrow('month of the bill is over');
    const back = await till.change(two, '/refunds', { amountPaise: 10_500, reason });
    expect(back.creditNotes).toMatchObject([{ day: '2027-01-01', totalPaise: 10_500 }]);
    expectAllBack(back);
  });
});

describe('a guest with a GSTIN', () => {
  test('is on the bill and on the paper, with the code of the service', async () => {
    const shop = await world.restaurant();
    await shop.turn('printing', true);
    const till = await shop.till('manager');
    const typedIn = { ...BUYER, gstin: ` ${BUYER.gstin.toLowerCase()} ` };
    const input = await till.input({ buyer: typedIn });
    const { bill } = await till.ok('/bills', input);
    expect(bill).toMatchObject({ buyer: BUYER, serviceCode: '9963', title: 'TAX INVOICE' });
    expect((await till.ok('/bills', input)).bill).toEqual(bill);
    const other = { ...input, buyer: { ...BUYER, name: 'Red Door LLP' } };
    expect(await till.refused('/bills', other)).toEqual({ reason: 'id_used' });
    expect(world.paper()[0]?.content).toMatchObject({ buyer: BUYER, serviceCode: '9963' });
    const plain = await till.issue();
    expect(plain).toMatchObject({ buyer: null, serviceCode: '9963' });
    // Names and numbers of guests are not in the activity log.
    expect(JSON.stringify(await shop.log())).not.toContain(BUYER.name);
  });

  test('has the longer code for a restaurant that chose it, on new bills only', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const old = await till.issue({ lines: [typed('Tea', 2_000)] });
    await till.ok('/tax', { ...RULES, serviceCode: '996331' });
    const made = await till.issue({ lines: [typed('Tea', 2_000)] });
    expect(made.serviceCode).toBe('996331');
    expect((await till.read(old.billId)).serviceCode).toBe('9963');
    expect((await till.call('POST', '/tax', { ...RULES, serviceCode: '1234' })).status).toBe(400);
  });

  test('needs all three, a GSTIN of the right form, and a restaurant with GST', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const input = await till.input();
    const wrong = BUYER.gstin.slice(0, 14) + (BUYER.gstin.endsWith('1') ? '2' : '1');
    for (const buyer of [
      { ...BUYER, gstin: wrong },
      { ...BUYER, address: ' ' },
      { name: BUYER.name, gstin: BUYER.gstin },
    ]) {
      expect((await till.call('POST', '/bills', { ...input, buyer })).status).toBe(400);
    }
    const small = await world.restaurant(NONE);
    const other = await small.till();
    expect(await other.refused('/bills', await other.input({ buyer: BUYER }))).toEqual({
      reason: 'buyer_needs_gst',
    });
  });

  test('without internet too, also from a device that knows no such guests', async () => {
    world.clock.now = new Date();
    const shop = await world.restaurant();
    const till = await shop.till();
    const numbers = await till.numbers();
    world.clock.now = new Date();
    const send = await shop.offline(till);
    const id = randomUUID();
    expect(await send('bill.issue', offlineBill(numbers, { buyer: BUYER }), { id })).toBe('saved');
    expect((await till.read(id)).buyer).toEqual(BUYER);
    const old: Partial<ReturnType<typeof offlineBill>> = offlineBill(numbers, { sequence: 2 });
    delete old.buyer;
    expect(await send('bill.issue', old)).toBe('saved');
  });
});

describe('the numbers of a month', () => {
  const used = async (
    by: { call: (m: string, p: string) => Promise<{ body: unknown }> },
    m: string,
  ) =>
    (await by.call('GET', `/numbers/used?month=${m}`)).body as {
      series: Record<string, unknown>[];
      apart: object[];
    };

  test('first, last, issued, voided, and what is missing', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const { series, financialYear } = await till.numbers();
    const take = (sequence: number) => till.issue({ number: { series, financialYear, sequence } });
    const first = await take(1);
    await take(4);
    await till.change(first, '/void', { reason: 'Wrong' });
    at('2027-01-05T06:30:00Z');
    const later = await take(6);
    await till.change(later, '/refunds', { amountPaise: 500, reason: 'Cold' });
    const bills = { kind: 'bill', series: 'A', financialYear: '2627' };
    expect(await used(till, '2026-12')).toMatchObject({
      month: '2026-12',
      series: [
        {
          ...bills,
          first: 'A/2627/000001',
          last: 'A/2627/000004',
          issued: 2,
          voided: 1,
          missing: [{ from: 2, to: 3, reason: 'not_used' }],
        },
      ],
      apart: [],
    });
    expect((await used(till, '2027-01')).series).toEqual([
      {
        ...bills,
        first: 'A/2627/000006',
        last: 'A/2627/000006',
        issued: 1,
        voided: 0,
        missing: [{ from: 5, to: 5, reason: 'not_used' }],
      },
      {
        kind: 'credit_note',
        series: 'C-A',
        financialYear: '2627',
        first: 'C-A/2627/000001',
        last: 'C-A/2627/000001',
        issued: 1,
        voided: 0,
        missing: [],
      },
    ]);
    expect((await used(till, '2026-11')).series).toEqual([]);
    expect((await till.call('GET', '/numbers/used?month=2026-13')).status).toBe(400);
    // The day's takings are not for a cashier.
    const cashier = await shop.till();
    expect((await cashier.call('GET', '/numbers/used?month=2026-12')).status).toBe(403);
  });

  test('says when a missing bill waits for a manager', async () => {
    world.clock.now = new Date();
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const numbers = await till.numbers();
    world.clock.now = new Date();
    const send = await shop.offline(till);
    const month = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
    const wrong = offlineBill(numbers, { sequence: 2, totalPaise: 1 });
    expect(await send('bill.issue', wrong)).toBe('held: amount_wrong');
    expect(await used(till, month)).toMatchObject({
      series: [],
      apart: [{ series: 'A', sequence: 2, reason: 'waiting' }],
    });
    expect(await send('bill.issue', offlineBill(numbers, { sequence: 4 }))).toBe('saved');
    expect(await used(till, month)).toMatchObject({
      series: [
        {
          issued: 1,
          missing: [
            { from: 1, to: 1, reason: 'not_used' },
            { from: 2, to: 2, reason: 'waiting' },
            { from: 3, to: 3, reason: 'not_used' },
          ],
        },
      ],
      apart: [],
    });
  });
});

describe('what the database holds to by itself', () => {
  test('no refund without its note, and no note that is not exactly the refund', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const bill = await till.issue();
    /** One transaction: a refund of Rs 10, and a note as given. */
    const save = (note: { total: number; line: number } | null, position = 1) =>
      withClient(world.cluster.url('postgres', 'data'), async (c) => {
        const [refund, noteId] = [randomUUID(), randomUUID()];
        await c.query('BEGIN');
        if (note !== null) {
          await c.query(
            `INSERT INTO dk_billing_credit_notes (tenant_id, id, bill_id, refund_id, series,
               financial_year, sequence, number, day, taxable_paise, cgst_paise, sgst_paise,
               vat_paise, round_off_paise, total_paise, issued_at)
             VALUES ($1, $2, $3, $4, 'C-Z', '2627', 1, 'C-Z/2627/000001', '2026-12-28', $5, 0, 0,
               0, 0, $5, now())`,
            [shop.tenantId, noteId, bill.billId, refund, note.total],
          );
          await c.query(
            `INSERT INTO dk_billing_credit_lines
               (tenant_id, note_id, position, taxable_paise, cgst_paise, sgst_paise, vat_paise)
             VALUES ($1, $2, $4, $3, 0, 0, 0)`,
            [shop.tenantId, noteId, note.line, position],
          );
        }
        await c.query(
          `INSERT INTO dk_billing_refunds (tenant_id, id, bill_id, amount_paise, reason, refunded_at)
           VALUES ($1, $2, $3, 1000, 'x', now())`,
          [shop.tenantId, refund, bill.billId],
        );
        await c.query('COMMIT');
      });
    await expect(save(null)).rejects.toThrow('credit note is missing');
    await expect(save({ total: 999, line: 999 })).rejects.toThrow('not what was given back');
    await expect(save({ total: 1_000, line: 999 })).rejects.toThrow('does not add up');
    await expect(save({ total: 1_000, line: 1_000 }, 2)).rejects.toThrow('More than the bill');
    await save({ total: 1_000, line: 1_000 });
    const [note] = await world.superuser<{ id: string }>(
      'SELECT id FROM dk_billing_credit_notes WHERE tenant_id = $1',
      [shop.tenantId],
    );
    await expect(
      world.superuser(
        `INSERT INTO dk_billing_credit_lines
           (tenant_id, note_id, position, taxable_paise, cgst_paise, sgst_paise, vat_paise)
         VALUES ($1, $2, 0, 1, 0, 0, 0)`,
        [shop.tenantId, note?.id],
      ),
    ).rejects.toThrow('given back already');
    await till.change(bill, '/refunds', { amountPaise: 9_500, reason: 'Rest' });
    const read = await till.read(bill.billId);
    expect(read.creditNotes).toHaveLength(2);
    expectAllBack(read);
  });

  test('another restaurant counts for itself, and the download has notes and guests', async () => {
    const [mine, theirs] = [await world.restaurant(), await world.restaurant()];
    const [till, other] = [await mine.till('manager'), await theirs.till('manager')];
    const bill = await till.issue({ buyer: BUYER });
    await till.change(bill, '/refunds', { amountPaise: 500, reason: 'Cold' });
    const path = `/bills/${bill.billId}/refunds`;
    expect(await other.refused(path, { amountPaise: 500, reason: 'x' })).toEqual({
      reason: 'not_found',
    });
    expect((await other.call('GET', '/numbers/used?month=2026-12')).body.series).toEqual([]);
    const own = await other.issue();
    const back = await other.change(own, '/refunds', { amountPaise: 500, reason: 'Cold' });
    expect(back.creditNotes[0]?.number).toBe('C-A/2627/000001');

    const res = await mine.owner.send('POST', '/api/export', {});
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const file = (name: string) => strFromU8(files[`dk_billing_${name}.csv`] ?? new Uint8Array());
    expect(file('credit_notes')).toContain('C-A/2627/000001');
    expect(file('credit_lines').trim().split('\n')).toHaveLength(2);
    expect(file('bills')).toContain(BUYER.gstin);
  });

  test('put back from a backup, it never gives out the number of a lost note', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const bill = await till.issue();
    const next = async () =>
      (await till.change(bill, '/refunds', { amountPaise: 100, reason: 'x' })).creditNotes.at(-1)
        ?.number;
    expect(await next()).toBe('C-A/2627/000001');
    await withClient(world.cluster.url('postgres', 'data'), async (c) => {
      await c.query('SET session_replication_role = replica');
      await c.query(`UPDATE dk_billing_credit_series SET made_in = 'before' WHERE tenant_id = $1`, [
        shop.tenantId,
      ]);
    });
    const again = await next();
    expect(again).toMatch(/^C-A[0-9A-Z]{3}\/2627\/0001$/);
    expect(await next()).toBe(again?.replace(/1$/, '2'));
  });
});
