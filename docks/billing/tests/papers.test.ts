import { gstinCheckDigit } from '@flicker/station/legal/check';
import { expect, test, vi } from 'vitest';
import { billingWorld, LEGAL, NOON, RULES, typed } from './world';

vi.setConfig({ testTimeout: 60_000 });
const world = billingWorld();
const BUYER = {
  name: 'Blue Door Private Limited',
  address: '4 Lake Road, Pune 411004',
  gstin: `27ABCDE1234F1Z${gstinCheckDigit('27ABCDE1234F1Z')}`,
};
const MONTH = { fromDay: '2026-12-01', toDay: '2026-12-31' };
const KEYS = ['taxablePaise', 'cgstPaise', 'sgstPaise', 'vatPaise'] as const;

async function papersOf(tenantId: string, month = '2026-12') {
  const answer = await world.ask(tenantId).readTaxPapers({ month });
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return answer.value;
}

test('the papers of a month come to what the bills and credit notes themselves say', async () => {
  const shop = await world.restaurant({
    rules: {
      ...RULES,
      discountLimitPercent: 100,
      serviceCharge: { percent: 10, taxClass: 'gst_5' },
    },
  });
  const till = await shop.till('manager');
  world.clock.now = NOON;
  const agreed = { serviceCharge: { agreedAt: NOON.toISOString() } };
  const lines = [
    typed('Thali', 33_333),
    typed('Beer', 25_000, { taxClass: 'vat_2000' }),
    typed('Lassi', 10_500, { taxClass: 'gst_5_incl' }),
  ];
  const business = await till.issue({ lines, buyer: BUYER, ...agreed });
  const guest = await till.issue({ lines, ...agreed });
  const voided = await till.issue({ lines, buyer: BUYER });
  const plain = await till.issue({ lines: [typed('Thali', 20_000)] });
  await till.change(voided, '/void', { reason: 'Wrong table' });
  world.clock.now = new Date(NOON.getTime() + 86_400_000);
  await till.change(business, '/refunds', { amountPaise: 12_345, reason: 'Cold food' });
  await till.change(guest, '/service-charge/off');
  await till.change(plain, '/refunds', { amountPaise: 5_000, reason: 'Waited long' });

  const papers = await papersOf(shop.tenantId);
  expect(papers.bills).toHaveLength(1);
  expect(papers.bills[0]).toMatchObject({
    ...{ billId: business.billId, number: business.number, day: '2026-12-28' },
    ...{ buyerName: BUYER.name, gstin: BUYER.gstin, serviceCode: '9963' },
    totalPaise: business.totalPaise,
  });
  expect(papers.notes).toMatchObject([
    { billNumber: business.number, totalPaise: 12_345, day: '2026-12-29' },
  ]);
  expect(papers.days).toMatchObject([
    { day: '2026-12-28', bills: 2, totalPaise: guest.totalPaise + plain.totalPaise, notes: 0 },
    { day: '2026-12-29', bills: 0, totalPaise: 0, notes: 2 },
  ]);
  expect(papers.refunds).toEqual([]);
  // Each paper and each day adds up by itself.
  for (const paper of [...papers.bills, ...papers.notes]) {
    const inRows = paper.rows.flatMap((r) => KEYS.map((key) => r[key]));
    expect(inRows.reduce((a, b) => a + b, paper.roundOffPaise)).toBe(paper.totalPaise);
  }
  for (const day of papers.days) {
    const of = papers.rows.filter((r) => r.day === day.day);
    const sum = (what: 'billed' | 'credited', off: number) =>
      of.flatMap((r) => KEYS.map((key) => r[what][key])).reduce((a, b) => a + b, off);
    expect(sum('billed', day.roundOffPaise)).toBe(day.totalPaise);
    expect(sum('credited', day.creditedRoundOffPaise)).toBe(day.creditedPaise);
  }
  // Together they are what the reports say.
  const taxes = await world.ask(shop.tenantId).sumTaxes(MONTH);
  if (!taxes.ok) throw new Error('No taxes');
  for (const { taxClass, billed, credited } of taxes.value.rows) {
    for (const key of KEYS) {
      const sum = (rows: readonly { taxClass: string; of: Record<string, number> }[]) =>
        rows.reduce((n, r) => n + (r.taxClass === taxClass ? (r.of[key] ?? 0) : 0), 0);
      const own = (all: typeof papers.bills | typeof papers.notes) =>
        sum(all.flatMap((p) => p.rows.map(({ taxClass: c, ...of }) => ({ taxClass: c, of }))));
      const others = (what: 'billed' | 'credited') =>
        sum(papers.rows.map((r) => ({ taxClass: r.taxClass, of: r[what] })));
      expect(own(papers.bills) + others('billed'), `${taxClass} ${key}`).toBe(billed[key]);
      expect(own(papers.notes) + others('credited'), `${taxClass} ${key}`).toBe(credited[key]);
    }
  }
  expect(papers.numbers).toMatchObject([
    { kind: 'bill', first: business.number, last: plain.number, issued: 4, voided: 1, missing: 0 },
    { kind: 'credit_note', issued: 3, voided: 0, missing: 0 },
  ]);
  expect(await papersOf(shop.tenantId, '2027-01')).toMatchObject({ bills: [], days: [], rows: [] });
});

test('without a GSTIN, what was given back is there without a note, and never for another restaurant', async () => {
  const shop = await world.restaurant({
    legal: { ...LEGAL, gstin: null },
    rules: { ...RULES, regime: 'unregistered' },
  });
  const till = await shop.till('manager');
  world.clock.now = NOON;
  const bill = await till.issue({ lines: [typed('Thali', 20_000)] });
  await till.change(bill, '/refunds', { amountPaise: 5_000, reason: 'Cold food' });
  const papers = await papersOf(shop.tenantId);
  expect(papers.refunds).toEqual([{ day: '2026-12-28', amountPaise: 5_000 }]);
  expect(papers.days).toMatchObject([{ bills: 1, notes: 0, totalPaise: bill.totalPaise }]);
  const other = await papersOf((await world.restaurant()).tenantId);
  expect(other).toEqual({ bills: [], notes: [], days: [], rows: [], refunds: [], numbers: [] });
});
