import { expect, test } from 'vitest';
import { addDays, birthdayIn, birthdayNow } from '../api/days';

test('days are counted over months and years', () => {
  expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
});

test('a birthday counts on the day and in the days after it, never before', () => {
  expect(birthdayNow('2026-05-13', '05-14', 7)).toBeUndefined();
  expect(birthdayNow('2026-05-14', '05-14', 7)).toEqual({ year: 2026, lastDay: '2026-05-20' });
  expect(birthdayNow('2026-05-20', '05-14', 7)).toEqual({ year: 2026, lastDay: '2026-05-20' });
  expect(birthdayNow('2026-05-21', '05-14', 7)).toBeUndefined();
  expect(birthdayNow('2026-05-14', '05-14', 1)).toEqual({ year: 2026, lastDay: '2026-05-14' });
});

test('a birthday at the end of December still counts in January, for its own year', () => {
  expect(birthdayNow('2027-01-03', '12-30', 7)).toEqual({ year: 2026, lastDay: '2027-01-05' });
});

test('someone born on 29 February has a birthday every year', () => {
  expect(birthdayIn(2028, '02-29')).toBe('2028-02-29');
  expect(birthdayNow('2027-02-28', '02-29', 1)).toEqual({ year: 2027, lastDay: '2027-02-28' });
  expect(birthdayNow('2028-02-28', '02-29', 1)).toBeUndefined();
});
