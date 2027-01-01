import { expect, test } from 'vitest';
import { amountText, costOf, isLow, readAmount, recipeCost, sameKind, usedBy } from './rules';

test('amounts are read exactly, or not at all', () => {
  expect(readAmount('17.5', 'kg')).toBe(17_500_000);
  expect(readAmount('1,200', 'g')).toBe(1_200_000);
  expect(readAmount('1.005', 'kg')).toBe(1_005_000);
  expect(readAmount('.5', 'piece')).toBe(500);
  expect(readAmount('0', 'l')).toBe(0);
  for (const wrong of ['', 'twelve', '-1', '1.2345', '1e3', '1.', '999999999']) {
    expect(readAmount(wrong, 'kg'), wrong).toBeUndefined();
  }
});

test('amounts are shown without noise', () => {
  expect(amountText(17_500_000, 'kg')).toBe('17.5 kg');
  expect(amountText(-1_200_000, 'kg')).toBe('−1.2 kg');
  expect(amountText(-1, 'kg')).toBe('0 kg');
  expect(amountText(1_234_567_000, 'ml')).toBe('12,34,567 ml');
});

test('low is at the mark or under it, and below nothing always', () => {
  expect(isLow({ amount: 5, low: 5 })).toBe(true);
  expect(isLow({ amount: 6, low: 5 })).toBe(false);
  expect(isLow({ amount: 0, low: null })).toBe(false);
  expect(isLow({ amount: -1, low: null })).toBe(true);
});

test('a line uses its recipe for each piece, or for its weight', () => {
  expect(usedBy(150_000, { unit: 'piece', count: 3 })).toBe(450_000);
  expect(usedBy(150_000, { unit: 'gram', grams: 250 })).toBe(37_500);
  expect(costOf(150_000, { amount: 25_000_000, pricePaise: 150_000 })).toBe(900);
  expect(sameKind('kg', 'g')).toBe(true);
  expect(sameKind('kg', 'l')).toBe(false);
});

test('a recipe has a cost once all of it was bought', () => {
  const paid = new Map([['rice', { amount: 1_000_000, pricePaise: 6_000 }]]);
  const rice = { itemId: 'rice', amount: 500_000 };
  expect(recipeCost([rice], paid)).toBe(3_000);
  expect(recipeCost([rice, { itemId: 'ghee', amount: 1 }], paid)).toBeNull();
  expect(recipeCost([], paid)).toBeNull();
});
