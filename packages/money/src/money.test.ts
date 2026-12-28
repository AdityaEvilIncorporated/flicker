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
    expect(() => gstRatesOn('28-12-2026')).toThrow(RangeError);
    expect(() => gstRatesOn('2017-06-30')).toThrow(RangeError);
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
      for (let amount = 1; amount < 20_000; amount += 97) {
        const line = { amount, taxClass: cls(`gst_${percent}_incl`) };
        const bill = withoutRounding(computeTaxBill([line], null));
        expect(bill.total, `${percent}% of ${amount}`).toBe(amount);
      }
    }
  });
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
