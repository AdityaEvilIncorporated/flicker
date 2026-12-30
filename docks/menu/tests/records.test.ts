import { expect, test } from 'vitest';
import { putOnto, same } from '../records';

const size = (id: string, pricePaise: number) => ({ id, name: id, pricePaise });
const item = (changes: object = {}) => ({
  name: 'Dosa',
  prices: { pricePaise: 14_000, parcelPaise: null as number | null },
  variants: [size('small', 100), size('large', 200)],
  days: [1, 2],
  ...changes,
});

test('the order of days means nothing, the order of sizes does', () => {
  expect(same(item(), item({ days: [2, 1] }))).toBe(true);
  expect(same(item(), item({ days: [2, 2] }))).toBe(false);
  expect(same(item(), item({ variants: [size('large', 200), size('small', 100)] }))).toBe(false);
  expect(same(item(), item({ prices: null }))).toBe(false);
});

test('only what a person changed is put on what others made of it', () => {
  const now = item({
    name: 'Masala dosa',
    prices: { pricePaise: 15_000, parcelPaise: null },
    variants: [size('small', 110), size('large', 200), size('huge', 300)],
    days: [1, 2, 3],
  });
  const mine = item({
    prices: { pricePaise: 14_000, parcelPaise: 16_000 },
    variants: [size('large', 250), size('tiny', 50)],
    days: [2, 5],
  });
  expect(putOnto(now, item(), mine)).toEqual({
    name: 'Masala dosa',
    prices: { pricePaise: 15_000, parcelPaise: 16_000 },
    variants: [size('large', 250), size('huge', 300), size('tiny', 50)],
    days: [2, 3, 5],
  });
  // Nothing changed meanwhile: exactly what the person saved, in their order.
  const turned = item({ variants: [size('large', 200), size('small', 100)] });
  expect(putOnto(item(), item(), turned)).toEqual(turned);
});

test('a changed price of a size that is gone is not dropped without a word', () => {
  const now = item({ variants: [size('small', 100)] });
  const mine = item({ variants: [size('small', 100), size('large', 250)] });
  expect(putOnto(now, item(), mine)).toBeUndefined();
  // They only left it as it was.
  expect(putOnto(now, item(), item({ name: 'New' }))).toEqual({ ...now, name: 'New' });
});
