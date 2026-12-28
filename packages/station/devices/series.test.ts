import { expect, test } from 'vitest';
import { billSeries, formatBillNumber } from './series';

test('each device gets the next series, and none repeats', () => {
  expect([0, 7, 8, 23, 24, 25, 48].map(billSeries)).toEqual(['A', 'H', 'J', 'Z', 'AA', 'AB', 'BA']);
  const all = Array.from({ length: 5000 }, (_, i) => billSeries(i));
  expect(new Set(all).size).toBe(all.length);
  expect(all.every((code) => /^[A-HJ-NP-Z]{1,3}$/.test(code))).toBe(true);
  expect(() => billSeries(24 + 24 ** 2 + 24 ** 3)).toThrow();
  expect(() => billSeries(-1)).toThrow();
});

test('a bill number never passes the 16 characters GST allows', () => {
  expect(formatBillNumber('A', '2627', 1)).toBe('A/2627/000001');
  expect(formatBillNumber('A', '9900', 1)).toBe('A/9900/000001');
  expect(formatBillNumber('ZZZ', '2627', 9_999_999)).toHaveLength(16);
  expect(() => formatBillNumber('A', '2627', 10_000_000)).toThrow();
  expect(() => formatBillNumber('A', '2628', 1)).toThrow();
  expect(() => formatBillNumber('a', '2627', 1)).toThrow();
});
