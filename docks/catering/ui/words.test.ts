import { expect, test } from 'vitest';
import { minuteText, otherMonth, weeksOf } from './words';

test('a month in weeks from Monday', () => {
  const weeks = weeksOf('2027-01');
  expect(weeks).toHaveLength(5);
  expect(weeks[0]).toEqual([null, null, null, null, '2027-01-01', '2027-01-02', '2027-01-03']);
  expect(weeks.flat().filter((day) => day !== null)).toHaveLength(31);
  // It begins on a Monday and has exactly four weeks.
  expect(weeksOf('2027-02').flat()).toHaveLength(28);
});

test('the months around a new year, and times', () => {
  expect(otherMonth('2027-01', -1)).toBe('2026-12');
  expect(otherMonth('2026-12', 1)).toBe('2027-01');
  expect([0, 720, 1170].map(minuteText)).toEqual(['12 am', '12 pm', '7:30 pm']);
});
