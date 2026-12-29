import { expect, test } from 'vitest';
import { dayAfter, monthEnd } from './words';

test('the period a payment is offered for is one month', () => {
  expect(dayAfter('2027-01-31')).toBe('2027-02-01');
  expect(monthEnd('2027-05-01')).toBe('2027-05-31');
  expect(monthEnd('2026-12-29')).toBe('2027-01-28');
  expect(monthEnd('2027-01-31')).toBe('2027-02-28');
  expect(monthEnd('2027-01-29')).toBe('2027-02-28');
});
