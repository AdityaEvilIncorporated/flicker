import { expect, test } from 'vitest';
import { monthBeside, monthText, readMonth, readRupees, thisMonth } from './model';

test('the month before January is December of the year before', () => {
  expect(monthBeside('2027-01', -1)).toBe('2026-12');
  expect(monthBeside('2026-12', 1)).toBe('2027-01');
  expect(monthText('2026-12')).toBe('December 2026');
});

test('an address without a month, or with one still to come, shows this month', () => {
  for (const text of [undefined, 'new', '2026-13', '2099-01']) {
    expect(readMonth(text)).toBe(thisMonth());
  }
  expect(readMonth('2026-02')).toBe('2026-02');
});

test('amounts are read as people type them, and nothing else is an amount', () => {
  expect(['500', '1,250.5', ' 0.05 ', '19.99'].map(readRupees)).toEqual([50_000, 125_050, 5, 1999]);
  expect(['', '-5', '1e3', '5.001', '₹5', '.5'].map(readRupees)).toEqual(Array(6).fill(undefined));
});
