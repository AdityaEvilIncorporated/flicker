import { describe, expect, test } from 'vitest';
import {
  addMonths,
  earnedByVisits,
  indiaClock,
  isInHours,
  lastDayOf,
  levelOf,
  mostPoints,
  offOf,
  pointsFor,
} from './rules';

describe('what comes off', () => {
  const off = (discountKind: 'percent' | 'amount', discountValue: number, most?: number) =>
    offOf({ discountKind, discountValue, mostPaise: most ?? null }, 33_333);

  test('a percentage, until it reaches its limit', () => {
    expect(off('percent', 10)).toEqual({ type: 'percent', value: 10, amountPaise: 3333 });
    expect(off('percent', 10, 3333)).toMatchObject({ type: 'percent' });
    expect(off('percent', 10, 3332)).toEqual({ type: 'amount', value: 3332, amountPaise: 3332 });
  });
  test('an amount, and never more than the bill', () => {
    expect(off('amount', 5000)).toEqual({ type: 'amount', value: 5000, amountPaise: 5000 });
    expect(off('amount', 50_000).amountPaise).toBe(33_333);
  });
});

describe('points', () => {
  test('whole ones only, and more at a higher level', () => {
    expect(pointsFor(99_999, { earnPaise: 1000, percent: 100 })).toBe(99);
    expect(pointsFor(99_999, { earnPaise: 1000, percent: 150 })).toBe(149);
    expect(pointsFor(-500, { earnPaise: 1000, percent: 100 })).toBe(0);
  });
  test('no more than the bill, or the part of it that points may pay', () => {
    expect(mostPoints({ pointPaise: 50, mostPercent: 100 }, 10_000, 500)).toBe(200);
    expect(mostPoints({ pointPaise: 50, mostPercent: 50 }, 10_000, 500)).toBe(100);
    expect(mostPoints({ pointPaise: 50, mostPercent: 50 }, 10_000, 30)).toBe(30);
    expect(mostPoints({ pointPaise: 50, mostPercent: 50 }, 10_000, -30)).toBe(0);
  });
  test('the level is the highest one reached', () => {
    const levels = [
      { name: 'Silver', fromPoints: 100, percent: 120 },
      { name: 'Gold', fromPoints: 1000, percent: 150 },
    ];
    expect(levelOf(levels, 99)).toBeUndefined();
    expect(levelOf(levels, 100)?.name).toBe('Silver');
    expect(levelOf(levels, 5000)?.name).toBe('Gold');
  });
  test('end after months, on a day of the year, or never', () => {
    const ends = (kind: 'never' | 'months' | 'date', day: string) =>
      lastDayOf({ ends: kind, endMonths: 6, endDate: '03-31' }, day);
    expect(ends('never', '2026-12-28')).toBeNull();
    expect(ends('months', '2026-08-31')).toBe('2027-02-28');
    expect(ends('date', '2026-12-28')).toBe('2027-03-31');
    expect(ends('date', '2027-03-31')).toBe('2027-03-31');
    expect(ends('date', '2027-04-01')).toBe('2028-03-31');
    expect(addMonths('2027-01-31', 12)).toBe('2028-01-31');
  });
  test('one for each so many visits', () => {
    expect(earnedByVisits(4, 5, 0)).toBe(0);
    expect(earnedByVisits(5, 5, 0)).toBe(1);
    expect(earnedByVisits(11, 5, 1)).toBe(1);
    expect(earnedByVisits(5, 5, 2)).toBe(0);
  });
});

describe('hours', () => {
  // 28 December 2026 is a Monday.
  const mondayFourToSix = { days: 1, fromMinute: 16 * 60, toMinute: 18 * 60 };
  test('are those in India', () => {
    expect(indiaClock(new Date('2026-12-27T18:30:00Z'))).toEqual({ weekday: 0, minute: 0 });
    expect(isInHours(mondayFourToSix, new Date('2026-12-28T10:30:00Z'))).toBe(true);
    expect(isInHours(mondayFourToSix, new Date('2026-12-28T10:29:59Z'))).toBe(false);
    expect(isInHours(mondayFourToSix, new Date('2026-12-28T12:30:00Z'))).toBe(false);
    expect(isInHours(mondayFourToSix, new Date('2026-12-29T10:30:00Z'))).toBe(false);
  });
  test('without hours it is always time', () => {
    expect(isInHours({ days: null, fromMinute: null, toMinute: null }, new Date())).toBe(true);
  });
});
