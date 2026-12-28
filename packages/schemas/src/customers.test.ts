import { expect, test } from 'vitest';
import { customerChange, customerInput, phoneNumber } from './index';

const id = '3f0e7a52-6c1b-4d8e-9a57-0b6f2c4d1e90';

test('one Indian number is saved in one way, however it is typed', () => {
  for (const typed of [
    '9000012345',
    '90000 12345',
    '09000012345',
    '919000012345',
    '+91 90000-12345',
    '(+91) 90000.12345',
    '\u202a+91 90000 12345\u202c',
  ]) {
    expect(phoneNumber.parse(typed), typed).toBe('+919000012345');
  }
  // Ten digits that happen to start with 91.
  expect(phoneNumber.parse('9190000123')).toBe('+919190000123');
  // A landline with its area code, and a visitor's number.
  expect(phoneNumber.parse('080 2000 1234')).toBe('+918020001234');
  expect(phoneNumber.parse('+44 7700 900123')).toBe('+447700900123');
});

test('anything else is not a phone number', () => {
  for (const typed of [
    '',
    '90000',
    '900001234',
    '90000123456',
    '+91 12345',
    'Asha',
    '+0123456789',
  ]) {
    expect(phoneNumber.safeParse(typed).success, typed).toBe(false);
  }
});

test('a customer has a name or a phone number', () => {
  expect(customerInput.safeParse({ id }).success).toBe(false);
  expect(customerInput.safeParse({ id, name: 'Test' }).success).toBe(true);
  expect(customerInput.safeParse({ id, phone: '9000012345' }).success).toBe(true);
  expect(customerInput.safeParse({ id, name: 'Test', tenantId: id }).success).toBe(false);
  expect(customerChange.safeParse({}).success).toBe(false);
  expect(customerChange.parse({ phone: null })).toEqual({ phone: null });
});
