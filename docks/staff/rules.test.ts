import { describe, expect, test } from 'vitest';
import { addDays, minutesOf, momentOf, mondayOf, overlaps, shareTips } from './rules';

describe('times', () => {
  test('days, weeks and minutes are those of India', () => {
    expect(momentOf('2026-12-28', 540).toISOString()).toBe('2026-12-28T03:30:00.000Z');
    expect(momentOf('2026-12-28', 1_500).toISOString()).toBe('2026-12-28T19:30:00.000Z');
    expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
    for (const day of ['2026-12-28', '2026-12-30', '2027-01-03']) {
      expect(mondayOf(day)).toBe('2026-12-28');
    }
    expect(minutesOf(new Date(0), new Date(119_999))).toBe(1);
    expect(minutesOf(new Date(0), null)).toBe(0);
  });

  test('shifts overlap across midnight, and not when one ends as the next begins', () => {
    const late = { day: '2026-12-28', from: 1_080, to: 1_560 };
    expect(overlaps(late, { day: '2026-12-29', from: 60, to: 300 })).toBe(true);
    expect(overlaps(late, { day: '2026-12-29', from: 120, to: 300 })).toBe(false);
    expect(overlaps(late, { day: '2026-12-28', from: 540, to: 1_080 })).toBe(false);
  });
});

describe('tips', () => {
  test('add up to the last paisa', () => {
    expect(shareTips(240_000, 'equal', [0, 0, 0, 0, 0, 0])).toEqual(Array(6).fill(40_000));
    expect(shareTips(100, 'equal', [1, 2, 3])).toEqual([34, 33, 33]);
    expect(shareTips(100_001, 'hours', [480, 240, 0])).toEqual([66_667, 33_334, 0]);
  });
  test('cannot be shared among nobody, or by hours that nobody has', () => {
    expect(shareTips(100, 'equal', [])).toBeUndefined();
    expect(shareTips(100, 'hours', [0, 0])).toBeUndefined();
  });
});
