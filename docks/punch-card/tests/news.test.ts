import { expect, test } from 'vitest';
import { newsOf } from '../ui/news';

const seen = (stamps: number, rewards = 0) => ({ stamps, rewards });

test('on the first look all stamps land, and nothing is won', () => {
  expect(newsOf(undefined, seen(3, 1), 5)).toEqual({ from: 0, won: false });
});

test('only new stamps land', () => {
  expect(newsOf(seen(2), seen(3), 5)).toEqual({ from: 2, won: false });
  expect(newsOf(seen(3), seen(3), 5)).toEqual({ from: 3, won: false });
});

test('a stamp taken back or a used reward moves nothing', () => {
  expect(newsOf(seen(3), seen(2), 5)).toEqual({ from: 2, won: false });
  expect(newsOf(seen(3, 1), seen(3, 0), 5)).toEqual({ from: 3, won: false });
});

test('a filled card is shown full, also when the next one has a stamp already', () => {
  expect(newsOf(seen(4), seen(0, 1), 5)).toEqual({ from: 0, won: true, filledFrom: 4 });
  expect(newsOf(seen(3, 1), seen(1, 2), 5)).toEqual({ from: 0, won: true, filledFrom: 3 });
});

test('fewer stamps are asked for than lay there: one still lands', () => {
  expect(newsOf(seen(7), seen(0, 1), 5).filledFrom).toBe(4);
});

test('a birthday treat is won without a full card', () => {
  expect(newsOf(seen(2), seen(2, 1), 5)).toEqual({ from: 2, won: true });
});
