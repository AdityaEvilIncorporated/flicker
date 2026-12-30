import { expect, test } from 'vitest';
import { cardText, forText, reasonText, stateText, type PaidRow } from './data';

const row: PaidRow = {
  id: 'a',
  status: 'paid',
  paise: 549900,
  setupPaise: 500000,
  from: '2027-01-05',
  to: '2027-02-04',
  at: '2027-01-05T06:00:00Z',
  reference: 'pay_1',
  reason: null,
  counted: true,
  last4: null,
  network: null,
  refund: null,
};

test('what a payment was for', () => {
  expect(forText(row)).toBe('Setup and 5 January 2027 to 4 February 2027');
  expect(forText({ ...row, from: null, to: null })).toBe('Setup');
  expect(forText({ ...row, setupPaise: 0 })).toBe('5 January 2027 to 4 February 2027');
});

test('what became of a payment', () => {
  expect(stateText(row)).toBe('Paid');
  expect(stateText({ ...row, status: 'failed' })).toBe('Failed');
  expect(stateText({ ...row, counted: false })).toBe('Paid twice');
  expect(stateText({ ...row, refund: { paise: 549900, done: true } })).toBe('Sent back');
  expect(stateText({ ...row, refund: { paise: 500000, done: false } })).toBe('₹5,000 going back');
});

test('a reason we do not know is not shown as a code', () => {
  expect(reasonText('insufficient_funds')).toBe('There was not enough balance.');
  expect(reasonText('gateway_error_17')).toBe('The bank gave no clear reason.');
  expect(cardText(row)).toBeUndefined();
  expect(cardText({ last4: '1111', network: null })).toBe('Card ending 1111');
});
