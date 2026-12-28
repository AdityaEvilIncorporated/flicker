import { describe, expect, test } from 'vitest';
import {
  computeTaxBill,
  gstRatesOn,
  readTaxClass,
  splitEqually,
  withoutRounding,
  type TaxClass,
} from './index.ts';

const cls = (code: string): TaxClass => {
  const c = readTaxClass(code);
  if (!c) throw new Error(`Bad code ${code}`);
  return c;
};

describe('rates', () => {
  test('12% is offered only before 22 September 2025', () => {
    expect(gstRatesOn('2025-09-21')).toEqual([0, 5, 12, 18]);
    expect(gstRatesOn('2025-09-22')).toEqual([0, 5, 18]);
    expect(gstRatesOn('2026-12-28')).toEqual([0, 5, 18]);
  });

  test('refuses a bad or impossible date', () => {
    for (const bad of ['28-12-2026', '2017-06-30', '2026-02-31', '2026-99-99', '']) {
      expect(() => gstRatesOn(bad), bad).toThrow(RangeError);
    }
  });

  test('an old 12% bill can still be read', () => {
    expect(cls('gst_12').rateBp).toBe(1200);
  });

  test('reads a rate the restaurant typed, and refuses nonsense', () => {
    expect(cls('gst_40_incl')).toEqual({
      code: 'gst_40_incl',
      kind: 'gst',
      rateBp: 4000,
      inclusive: true,
    });
    for (const bad of ['gst_51', 'gst_05', 'gst_-5', 'gst_5.5', 'gst_', 'exempt_incl', '']) {
      expect(readTaxClass(bad), bad).toBeNull();
    }
  });

  test('a typed rate is taxed like any other', () => {
    const bill = computeTaxBill([{ amount: 10000, taxClass: cls('gst_40') }], null);
    expect([bill.cgst, bill.sgst, bill.total]).toEqual([2000, 2000, 14000]);
  });

  test('a tax-inclusive price at any rate still adds up to the printed price', () => {
    for (let percent = 1; percent <= 50; percent++) {
      expect(cls(`gst_${percent}`).rateBp).toBe(percent * 100);
      for (let amount = 1; amount < 20_000; amount += 97) {
        const line = { amount, taxClass: cls(`gst_${percent}_incl`) };
        const bill = withoutRounding(computeTaxBill([line], null));
        expect(bill.total, `${percent}% of ${amount}`).toBe(amount);
        const tax = (amount * percent) / (100 + percent);
        expect(Math.abs(bill.cgst + bill.sgst - tax)).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('impossible bills are refused', () => {
  const item = (amount: number) => [{ amount, taxClass: cls('gst_5') }];

  test.each([
    ['more off than the bill', 10000, { type: 'amount', value: 10001 }],
    ['over 100% off', 10000, { type: 'percent', value: 101 }],
    ['a negative discount', 10000, { type: 'amount', value: -1 }],
    ['part of a paisa off', 10000, { type: 'amount', value: 50.5 }],
    ['a discount on nothing', 0, { type: 'amount', value: 1 }],
    ['part of a paisa', 100.5, null],
    ['a negative amount', -100, null],
  ] as const)('%s', (_name, amount, discount) => {
    expect(() => computeTaxBill(item(amount), discount)).toThrow(RangeError);
  });

  test('the whole bill off is allowed', () => {
    expect(computeTaxBill(item(10000), { type: 'percent', value: 100 }).total).toBe(0);
    expect(computeTaxBill(item(10000), { type: 'amount', value: 10000 }).total).toBe(0);
  });
});

test('VAT inside a price is rounded half up', () => {
  // 101 / 1.2 = 84.17, 105 / 1.2 = 87.5
  const vat = (amount: number) => {
    const b = computeTaxBill([{ amount, taxClass: cls('vat_2000_incl') }]);
    return [b.taxable, b.vat];
  };
  expect(vat(101)).toEqual([84, 17]);
  expect(vat(105)).toEqual([88, 17]);
});

describe('splitting', () => {
  test('parts always add up exactly and differ by less than one rupee', () => {
    for (let paise = 0; paise < 50_000; paise += 77) {
      for (const people of [1, 2, 3, 7, 13, 100]) {
        const parts = splitEqually(paise, people);
        expect(parts).toHaveLength(people);
        expect(parts.reduce((a, b) => a + b, 0)).toBe(paise);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThan(100);
        expect(Math.min(...parts)).toBeGreaterThanOrEqual(0);
      }
    }
  });

  test('refuses a split that would lose money', () => {
    for (const [paise, people] of [
      [100, 0],
      [100, -1],
      [100, 2.5],
      [100.5, 2],
      [-100, 2],
      [Number.NaN, 2],
    ] as const) {
      expect(() => splitEqually(paise, people)).toThrow(RangeError);
    }
  });
});

test('without rounding, the total is the exact sum of taxable value and tax', () => {
  const rounded = computeTaxBill([{ amount: 9999, taxClass: cls('gst_5') }], null);
  const exact = withoutRounding(rounded);
  expect([rounded.total, rounded.roundOff]).toEqual([10500, 1]);
  expect([exact.total, exact.roundOff]).toEqual([10499, 0]);
  expect(exact.taxable + exact.cgst + exact.sgst).toBe(exact.total);
});
