import { describe, expect, test } from 'vitest';
import { drawnPrize, endOfPeriod, inARow, isLeft, periodOf, standing, stillHolds } from './rules';

describe('the draw', () => {
  const prizes = [
    { id: 'a', chance: 100 },
    { id: 'b', chance: 200 },
  ];
  test('each prize gets exactly its part of the 1,000 numbers', () => {
    const won = Array.from({ length: 1000 }, (_, n) => drawnPrize(prizes, n)?.id ?? 'none');
    const count = (id: string) => won.filter((w) => w === id).length;
    expect([count('a'), count('b'), count('none')]).toEqual([100, 200, 700]);
  });
  test('a prize fits up to its number and up to the budget, and not one paisa further', () => {
    const prize = { id: 'a', costPaise: 300, most: 2 };
    const taken = (costPaise: number, n: number) => ({ costPaise, byPrize: new Map([['a', n]]) });
    expect(isLeft(prize, 1000, taken(300, 1))).toBe(true);
    expect(isLeft(prize, 1000, taken(300, 2))).toBe(false);
    expect(isLeft(prize, 1000, taken(700, 1))).toBe(true);
    expect(isLeft(prize, 1000, taken(701, 1))).toBe(false);
    expect(isLeft({ ...prize, most: null }, 1000, taken(0, 99))).toBe(true);
  });
});

describe('days, weeks and months', () => {
  test('a week goes from Monday to Sunday, also over the new year', () => {
    expect(periodOf('2026-12-28', 'week')).toBe(periodOf('2027-01-03', 'week'));
    expect(periodOf('2027-01-04', 'week')).toBe(periodOf('2027-01-03', 'week') + 1);
    expect(endOfPeriod(periodOf('2026-12-30', 'week'), 'week')).toBe('2027-01-03');
  });
  test('December is followed by January, and a month ends on its last day', () => {
    expect(periodOf('2027-01-31', 'month')).toBe(periodOf('2026-12-01', 'month') + 1);
    expect(endOfPeriod(periodOf('2026-12-05', 'month'), 'month')).toBe('2026-12-31');
    expect(endOfPeriod(periodOf('2028-02-05', 'month'), 'month')).toBe('2028-02-29');
  });
});

describe('a streak', () => {
  test('counts each week once, in any order, and a gap ends it', () => {
    const days = ['2027-01-12', '2026-12-28', '2026-12-29', '2027-01-06'];
    expect(inARow(days, 'week', null).count).toBe(3);
    expect(inARow(['2026-12-28', '2027-01-12'], 'week', null).count).toBe(1);
    expect(inARow([], 'week', null)).toEqual({ count: 0, newest: null });
  });
  test('what brought a prize is not counted again', () => {
    const days = ['2026-12-28', '2027-01-06', '2027-01-12'];
    expect(inARow(days, 'week', '2027-01-06').count).toBe(1);
    expect(inARow(days, 'week', '2027-01-12').count).toBe(0);
  });
  test('holds while each of its weeks has a visit', () => {
    const terms = { every: 'week', times: 2 } as const;
    expect(stillHolds(['2026-12-31', '2027-01-06'], terms, '2027-01-06')).toBe(true);
    expect(stillHolds(['2027-01-05', '2027-01-06'], terms, '2027-01-06')).toBe(false);
  });
  test('says by when to come, and begins again after a week without a visit', () => {
    const terms = { every: 'week', times: 4 } as const;
    const at = (today: string) => standing(['2026-12-28'], terms, null, today);
    expect(at('2026-12-30')).toEqual({ done: 1, comeBy: '2027-01-10', doneNow: true });
    expect(at('2027-01-10')).toEqual({ done: 1, comeBy: '2027-01-10', doneNow: false });
    expect(at('2027-01-11')).toEqual({ done: 0, comeBy: null, doneNow: false });
  });
});
