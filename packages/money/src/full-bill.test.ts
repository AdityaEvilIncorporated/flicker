import { describe, expect, test } from 'vitest';
import {
  computeFullBill,
  computeTaxBill,
  readTaxClass,
  splitByWeights,
  taxRows,
  type Discount,
  type TaxClass,
} from './index.ts';

const cls = (code: string): TaxClass => {
  const c = readTaxClass(code);
  if (!c) throw new Error(`Bad code ${code}`);
  return c;
};
const CLASSES = ['gst_5', 'gst_18', 'gst_5_incl', 'vat_2000', 'vat_2000_incl', 'exempt', 'gst_0'];
const REGIMES = ['regular', 'composition', 'unregistered'] as const;

/** The same made-up bills each time. */
function* bills() {
  let s = 7;
  const next = (n: number) => (s = (s * 48271) % 2147483647) % n;
  for (let i = 0; i < 1500; i++) {
    const lines = Array.from({ length: 1 + next(8) }, () => ({
      amount: next(90_000),
      taxClass: cls(CLASSES[next(CLASSES.length)] ?? ''),
    }));
    const subtotal = lines.reduce((sum, l) => sum + l.amount, 0);
    const discount: Discount | null = [
      null,
      { type: 'percent' as const, value: next(101) },
      { type: 'amount' as const, value: next(subtotal + 1) },
    ][next(3)] as Discount | null;
    yield { lines, discount, regime: REGIMES[next(3)] ?? 'regular', percent: 1 + next(20) };
  }
}

test('without a service charge it is the same bill as before', () => {
  for (const { lines, discount, regime } of bills()) {
    const { serviceCharge, ...bill } = computeFullBill({
      lines,
      discount,
      regime,
      serviceCharge: null,
      round: true,
    });
    expect(serviceCharge).toBeNull();
    expect(bill).toEqual(computeTaxBill(lines, discount, regime));
  }
});

test('every bill adds up, with and without a service charge and rounding', () => {
  for (const { lines, discount, regime, percent } of bills()) {
    for (const round of [true, false]) {
      const charge = { percent, taxClass: cls('gst_5') };
      const bill = computeFullBill({ lines, discount, regime, serviceCharge: charge, round });
      const plain = computeFullBill({ lines, discount, regime, serviceCharge: null, round });
      expect(bill.taxable + bill.cgst + bill.sgst + bill.vat + bill.roundOff).toBe(bill.total);
      expect(Math.abs(bill.roundOff)).toBeLessThanOrEqual(round ? 50 : 0);
      expect(bill.serviceCharge?.amount).toBe(Math.floor((plain.taxable * percent + 50) / 100));
      expect([bill.lines, bill.subtotal, bill.discount]).toEqual([
        plain.lines,
        plain.subtotal,
        plain.discount,
      ]);
      if (regime !== 'regular') expect([bill.cgst, bill.sgst]).toEqual([0, 0]);
      const saved = [...bill.lines, { ...bill.serviceCharge, taxable: bill.serviceCharge?.amount }];
      const rows = taxRows(
        saved.map((l) => ({
          taxClass: cls(l.taxClass ?? ''),
          taxable: l.taxable ?? 0,
          cgst: l.cgst ?? 0,
          sgst: l.sgst ?? 0,
          vat: 'vat' in l ? l.vat : 0,
        })),
        regime,
      );
      expect(rows).toEqual({ taxes: bill.taxes, vatTotals: bill.vatTotals });
    }
  }
});

test('5% on Rs 1,200 after the discount, with 5% GST on both', () => {
  const bill = computeFullBill({
    lines: [{ amount: 125_000, taxClass: cls('gst_5') }],
    discount: { type: 'amount', value: 5_000 },
    regime: 'regular',
    serviceCharge: { percent: 5, taxClass: cls('gst_5') },
    round: true,
  });
  expect(bill.serviceCharge).toEqual({
    percent: 5,
    taxClass: 'gst_5',
    amount: 6_000,
    cgst: 150,
    sgst: 150,
  });
  expect([bill.taxable, bill.cgst, bill.sgst, bill.total]).toEqual([
    126_000, 3_150, 3_150, 132_300,
  ]);
  expect(bill.taxes).toEqual([{ rate: 5, taxable: 126_000, cgst: 3_150, sgst: 3_150 }]);
});

test('a service charge or an amount that makes no sense is refused', () => {
  const bill = (percent: number, code: string) => () =>
    computeFullBill({
      lines: [{ amount: 10_000, taxClass: cls('gst_5') }],
      discount: null,
      regime: 'regular',
      serviceCharge: { percent, taxClass: cls(code) },
      round: true,
    });
  for (const percent of [0, -5, 2.5, 101, Number.NaN]) {
    expect(bill(percent, 'gst_5')).toThrow(RangeError);
  }
  expect(bill(5, 'gst_5_incl')).toThrow(RangeError);
  expect(bill(5, 'vat_2000')).toThrow(RangeError);
  expect(() =>
    computeFullBill({
      lines: [{ amount: 1_000_000_000_000, taxClass: cls('gst_5') }],
      discount: { type: 'percent', value: 50 },
      regime: 'regular',
      serviceCharge: null,
      round: true,
    }),
  ).toThrow(RangeError);
});

describe('splitting by weights', () => {
  test('always adds up, is fair to a paisa, and keeps the order', () => {
    for (const total of [0, 1, 99, 100, 126_000, 987_654_321, 1_000_000_000_000]) {
      for (const weights of [[1], [1, 1, 1], [0, 5, 0], [341, 351, 567], [7, 0, 999_999_999_999]]) {
        const parts = splitByWeights(total, weights);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
        const all = weights.reduce((a, b) => a + b, 0);
        parts.forEach((part, i) => {
          const fair = Number((BigInt(total) * BigInt(weights[i] ?? 0) * 100n) / BigInt(all)) / 100;
          expect(Math.abs(part - fair)).toBeLessThan(1.01);
        });
      }
    }
    expect(splitByWeights(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitByWeights(100, [0, 0])).toEqual([50, 50]);
  });

  test('refuses what cannot be split', () => {
    for (const [total, weights] of [
      [100, []],
      [-1, [1]],
      [1.5, [1]],
      [100, [1, -1]],
      [100, [0.5]],
    ] as const) {
      expect(() => splitByWeights(total, weights)).toThrow(RangeError);
    }
  });
});
