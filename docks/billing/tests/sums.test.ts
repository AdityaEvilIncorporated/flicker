import { readFileSync } from 'node:fs';
import type { BillChange } from '@flicker/schemas';
import { expect, test, vi } from 'vitest';
import type { BillView } from '../api/store';
import { billingWorld, LEGAL, NOON, orderLine, RULES, typed } from './world';

vi.setConfig({ testTimeout: 60_000 });
const world = billingWorld();
const DAY = { fromDay: '2026-12-28', toDay: '2026-12-28' };
const at = (time: string) => new Date(`${time}+05:30`);

/** Unwraps what Billing answers to another dock. */
function asked(tenantId: string) {
  const ask = world.ask(tenantId);
  const got = async <V>(answer: Promise<{ ok: true; value: V } | { ok: false }>): Promise<V> => {
    const all = await answer;
    if (!all.ok) throw new Error(JSON.stringify(all));
    return all.value;
  };
  return {
    days: async (span = DAY) => (await got(ask.sumBillDays(span))).rows,
    taxes: async (span = DAY) => (await got(ask.sumTaxes(span))).rows,
    items: async (span = DAY) => (await got(ask.sumBillItems(span))).items,
    hours: async (span = DAY) => (await got(ask.sumBillHours(span))).hours,
    changes: async (span = DAY) => (await got(ask.sumBillChanges(span))).rows,
    list: (kind: BillChange, span = DAY, after: string | null = null, limit = 50) =>
      got(ask.listBillChanges({ span, kind, after, limit })),
  };
}

test('the golden trading day adds up as the old app reported it', async () => {
  const file = readFileSync(new URL('./__golden__/tax-day.json', import.meta.url), 'utf8');
  const golden = JSON.parse(file) as {
    bills: {
      issuedAt: string;
      table: string;
      discountKind: string | null;
      discountValue: number | null;
      voidReason: string | null;
      refunds: { amount: number; reason: string }[];
      lines: { name: string; qty: number; rate: number; amount: number; gstRate: number }[];
    }[];
    daily: {
      days: Record<string, number | string>[];
      topItems: { name: string; quantity: number; amount: number }[];
      taxTotals: { rate: number; taxable: number; cgst: number; sgst: number }[];
    };
    summary: { voids: { count: number; amount: number } };
  };
  const shop = await world.restaurant({
    legal: LEGAL,
    rules: { ...RULES, discountLimitPercent: 100 },
  });
  const till = await shop.till('manager');
  const made: BillView[] = [];
  for (const was of golden.bills) {
    world.clock.now = new Date(was.issuedAt);
    const orderId = await shop.order(
      was.lines.map((l) =>
        orderLine({
          name: l.name,
          amount: { unit: 'piece', count: l.qty },
          unitPaise: l.rate,
          linePaise: l.amount,
          taxClass: `gst_${l.gstRate}`,
        }),
      ),
    );
    const discount =
      was.discountKind === null
        ? null
        : { type: was.discountKind, value: was.discountValue, reason: 'As on the day' };
    made.push(await till.issue({ orderIds: [orderId], label: was.table, discount }));
  }
  world.clock.now = new Date('2026-09-17T10:30:00Z');
  for (const [i, was] of golden.bills.entries()) {
    const bill = made[i] as BillView;
    if (was.voidReason !== null) await till.change(bill, '/void', { reason: was.voidReason });
    for (const { amount: amountPaise, reason } of was.refunds) {
      await till.change(bill, '/refunds', { amountPaise, reason });
    }
  }

  const span = { fromDay: '2026-09-17', toDay: '2026-09-17' };
  const ask = asked(shop.tenantId);
  const [day] = golden.daily.days;
  expect(await ask.days(span)).toEqual([
    {
      day: '2026-09-17',
      bills: day?.['bills'],
      taxablePaise: day?.['taxable'],
      cgstPaise: day?.['cgst'],
      sgstPaise: day?.['sgst'],
      vatPaise: 0,
      roundOffPaise: day?.['roundOff'],
      totalPaise: day?.['total'],
      discountPaise: day?.['discount'],
      serviceChargePaise: 0,
      refundedPaise: day?.['refunds'],
      chargeOffPaise: 0,
    },
  ]);
  const taxes = await ask.taxes(span);
  expect(
    taxes
      .filter((t) => t.billed.taxablePaise > 0)
      .map(({ taxClass, billed }) => ({
        rate: Number(taxClass.replace('gst_', '')),
        taxable: billed.taxablePaise,
        cgst: billed.cgstPaise,
        sgst: billed.sgstPaise,
      }))
      .sort((a, b) => a.rate - b.rate),
  ).toEqual(golden.daily.taxTotals);
  const items = await ask.items(span);
  for (const { name, quantity, amount } of golden.daily.topItems) {
    expect(items.find((i) => i.name === name)).toMatchObject({ quantity, amountPaise: amount });
  }
  const { count, amount } = golden.summary.voids;
  expect(await ask.changes(span)).toContainEqual({ kind: 'void', count, amountPaise: amount });
});

test('days, tax classes, items and hours add up to the same bills', async () => {
  const shop = await world.restaurant({
    rules: {
      ...RULES,
      discountLimitPercent: 100,
      serviceCharge: { percent: 10, taxClass: 'gst_18' },
    },
  });
  const till = await shop.till('manager');
  const ask = asked(shop.tenantId);
  expect(await ask.days()).toEqual([]);

  // Half an hour either side of midnight in India, which is one day in UTC.
  world.clock.now = at('2026-12-28T23:30:00');
  const bills = [
    await till.issue({
      lines: [
        typed('Thali', 20_000, { amount: { unit: 'piece', count: 2 } }),
        typed('Beer', 33_300, { taxClass: 'vat_2000' }),
        typed('Lassi', 10_500, { taxClass: 'gst_5_incl' }),
      ],
      discount: { type: 'percent', value: 10, reason: 'Regular guest' },
      serviceCharge: { agreedAt: world.clock.now.toISOString() },
    }),
    await till.issue({ lines: [typed('Thali', 20_000), typed('Rice', 5_555)] }),
  ];
  world.clock.now = at('2026-12-29T00:30:00');
  const next = await till.issue({ lines: [typed('Thali', 20_000)] });

  const sum = (of: (b: BillView) => number) => bills.reduce((n, b) => n + of(b), 0);
  const [day, other] = await ask.days({ ...DAY, toDay: '2026-12-29' });
  expect(day).toMatchObject({
    day: '2026-12-28',
    bills: 2,
    taxablePaise: sum((b) => b.taxablePaise),
    cgstPaise: sum((b) => b.cgstPaise),
    vatPaise: sum((b) => b.vatPaise),
    totalPaise: sum((b) => b.totalPaise),
    serviceChargePaise: bills[0]?.serviceCharge?.amountPaise,
  });
  expect(other).toMatchObject({ day: '2026-12-29', bills: 1, totalPaise: next.totalPaise });
  expect(await ask.days()).toEqual([day]);

  const taxes = await ask.taxes();
  for (const key of ['taxablePaise', 'cgstPaise', 'sgstPaise', 'vatPaise'] as const) {
    expect(
      taxes.reduce((n, t) => n + t.billed[key], 0),
      key,
    ).toBe(day?.[key]);
  }
  const items = await ask.items();
  expect(items.find((i) => i.name === 'Thali')).toMatchObject({ unit: 'piece', quantity: 3 });
  // A service charge is no item.
  expect(items.reduce((n, i) => n + i.amountPaise, 0) + (day?.serviceChargePaise ?? 0)).toBe(
    day?.taxablePaise,
  );
  expect(await ask.hours({ ...DAY, toDay: '2026-12-29' })).toEqual([
    { weekday: 1, hour: 23, count: 2 },
    { weekday: 2, hour: 0, count: 1 },
  ]);
});

test('what is done to a bill later counts on its own day, and a void bill on none', async () => {
  const shop = await world.restaurant({
    rules: {
      ...RULES,
      discountLimitPercent: 100,
      serviceCharge: { percent: 10, taxClass: 'gst_5' },
    },
  });
  const till = await shop.till('manager');
  const ask = asked(shop.tenantId);
  world.clock.now = NOON;
  const agreed = { serviceCharge: { agreedAt: NOON.toISOString() } };
  const refunded = await till.issue({ lines: [typed('Thali', 100_000)], label: 'T4' });
  const charged = await till.issue({ lines: [typed('Thali', 50_000)], ...agreed });
  const voided = await till.issue({ lines: [typed('Thali', 70_000)] });
  const before = await ask.days();

  world.clock.now = new Date(NOON.getTime() + 86_400_000);
  const TOMORROW = { fromDay: '2026-12-29', toDay: '2026-12-29' };
  await till.change(refunded, '/refunds', { amountPaise: 21_000, reason: 'Cold food' });
  await till.change(refunded, '/refunds', { amountPaise: 10_500, reason: 'Waited long' });
  await till.change(charged, '/service-charge/off');
  await till.change(voided, '/void', { reason: 'Wrong table' });

  const [monday] = await ask.days();
  expect(monday).toEqual({
    ...before[0],
    bills: 2,
    totalPaise: refunded.totalPaise + charged.totalPaise,
    taxablePaise: refunded.taxablePaise + charged.taxablePaise,
    cgstPaise: refunded.cgstPaise + charged.cgstPaise,
    sgstPaise: refunded.sgstPaise + charged.sgstPaise,
  });
  const [tuesday] = await ask.days(TOMORROW);
  expect(tuesday).toMatchObject({ bills: 0, totalPaise: 0, refundedPaise: 31_500 });
  // 578 rupees became 525, both rounded.
  expect(tuesday?.chargeOffPaise).toBe(5_300);
  // The tax of both comes off again through their credit notes.
  const [tax] = await ask.taxes(TOMORROW);
  expect(tax).toMatchObject({
    taxClass: 'gst_5',
    billed: { taxablePaise: 0 },
    credited: { taxablePaise: 35_000, cgstPaise: 875, sgstPaise: 875, vatPaise: 0 },
  });

  expect(await ask.changes()).toEqual([{ kind: 'service_charge', count: 1, amountPaise: 5_000 }]);
  expect(await ask.changes(TOMORROW)).toEqual([
    { kind: 'refund', count: 2, amountPaise: 31_500 },
    { kind: 'service_charge_off', count: 1, amountPaise: 5_300 },
    { kind: 'void', count: 1, amountPaise: voided.totalPaise },
  ]);
  const first = await ask.list('refund', TOMORROW, null, 1);
  const rest = await ask.list('refund', TOMORROW, first.changes[0]?.id ?? null, 1);
  expect([...first.changes, ...rest.changes].map((c) => c.reason).sort()).toEqual([
    'Cold food',
    'Waited long',
  ]);
  expect(first).toMatchObject({ total: 2, totalPaise: 31_500 });
  expect(first.changes[0]).toMatchObject({
    title: refunded.number,
    about: 'T4',
    staffId: shop.people.manager,
  });
  expect((await ask.list('void', TOMORROW)).changes).toMatchObject([
    { title: voided.number, reason: 'Wrong table', amountPaise: voided.totalPaise },
  ]);
});

test('no restaurant adds up the bills of another, also not through a list', async () => {
  const [mine, theirs] = [await world.restaurant(), await world.restaurant()];
  world.clock.now = NOON;
  const till = await theirs.till('manager');
  const bill = await till.issue({
    lines: [typed()],
    discount: { type: 'percent', value: 5, reason: 'Friend' },
  });
  const ask = asked(mine.tenantId);
  expect([
    ...(await ask.days()),
    ...(await ask.taxes()),
    ...(await ask.items()),
    ...(await ask.hours()),
    ...(await ask.changes()),
    ...(await ask.list('discount')).changes,
  ]).toEqual([]);
  expect((await asked(theirs.tenantId).list('discount')).changes).toMatchObject([
    { id: bill.billId, reason: 'Friend' },
  ]);
});
