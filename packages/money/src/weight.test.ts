import { expect, test } from 'vitest';
import { priceForWeight } from './index.ts';

test('a price by weight is rounded once, to the nearest paisa', () => {
  expect(priceForWeight(90_000, 250)).toBe(22_500);
  expect(priceForWeight(90_000, 1000)).toBe(90_000);
  // 333.33 paise, 333.5 paise and just under half a paisa.
  expect(priceForWeight(33_333, 10)).toBe(333);
  expect(priceForWeight(33_350, 10)).toBe(334);
  expect(priceForWeight(499, 1)).toBe(0);
  expect(priceForWeight(500, 1)).toBe(1);
  expect(priceForWeight(0, 500)).toBe(0);
});

test('the largest price and weight stay exact', () => {
  expect(priceForWeight(1_000_000_000, 1_000_000)).toBe(1_000_000_000_000);
  expect(priceForWeight(999_999_999, 999_999)).toBe(999_998_999_000);
  for (const [price, grams] of [
    [987_654_321, 123_457],
    [999_999_999, 999_999],
    [12_345, 678],
  ] as const) {
    const exact = (BigInt(price) * BigInt(grams) + 500n) / 1000n;
    expect(BigInt(priceForWeight(price, grams))).toBe(exact);
  }
});

test('anything but whole paise and whole grams within the limits is refused', () => {
  for (const [price, grams] of [
    [100.5, 10],
    [-1, 10],
    [1_000_000_001, 10],
    [Number.NaN, 10],
    [100, 0],
    [100, 0.5],
    [100, 1_000_001],
  ] as const) {
    expect(() => priceForWeight(price, grams)).toThrow(RangeError);
  }
});
