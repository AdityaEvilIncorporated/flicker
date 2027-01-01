import { expect, test } from 'vitest';
import type { OfflinePayment } from '../offline-bodies';
import {
  likelyCash,
  openShares,
  readRupees,
  shownMoney,
  TAKE,
  upiLink,
  type BillMoney,
  type Payment,
} from './model';

const paid = (id: string, amountPaise: number, extra: Partial<Payment> = {}): Payment => ({
  ...{ id, billId: 'bill', method: 'cash', amountPaise, tenderedPaise: null, reference: null },
  ...{ shareIndex: null, staffId: 'kiran', at: '2026-01-01T10:00:00Z', reversed: null, ...extra },
});
const server = (payments: Payment[]): BillMoney => ({
  ...{ billId: 'bill', owedPaise: 50_000, payments, returns: [], people: {} },
  paidPaise: payments.reduce((sum, p) => sum + (p.reversed ? 0 : p.amountPaise), 0),
});
const saved = (id: string, amountPaise: number, extra: Partial<OfflinePayment> = {}) => ({
  id,
  kind: TAKE,
  madeAt: '2026-01-01T10:05:00Z',
  body: {
    ...{ billId: 'bill', method: 'upi', amountPaise, tenderedPaise: null, reference: null },
    ...{ shareIndex: null, ...extra },
  },
});

test('amounts are read as people type them, and nothing else is an amount', () => {
  expect(['500', '1,250.5', ' 0.05 ', '19.99'].map(readRupees)).toEqual([50_000, 125_050, 5, 1999]);
  expect(['', '-5', '1e3', '5.001', '₹5', '.5'].map(readRupees)).toEqual(Array(6).fill(undefined));
});

test('the notes offered are never less than the sum', () => {
  expect(likelyCash(51_500)).toEqual([51_500, 55_000, 60_000, 100_000]);
  // Three notes of 200 are 600.
  expect(likelyCash(50_000)).toEqual([50_000, 60_000]);
});

test('the UPI code names whom to pay, the exact sum and the bill', () => {
  const link = upiLink({ upiId: 'cafe@okbank', name: 'Tea & Toast' }, 51_505, 'A-12');
  expect(link.startsWith('upi://pay?pa=cafe%40okbank&pn=Tea%20%26%20Toast&am=515.05&cu=INR')).toBe(
    true,
  );
  expect(new URL(link).searchParams.get('tn')).toBe('Bill A-12');
});

test('a payment saved here counts at once, and only once when the server has it too', () => {
  const here = [saved('one', 20_000), saved('other', 9_900, { billId: 'another bill' })];
  expect(shownMoney('bill', 50_000, undefined, here)).toMatchObject({
    paidPaise: 20_000,
    duePaise: 30_000,
    overPaise: 0,
  });
  const both = shownMoney('bill', 50_000, server([paid('one', 20_000)]), here);
  expect(both).toMatchObject({ paidPaise: 20_000, duePaise: 30_000 });
  expect(both.payments).toHaveLength(1);
});

test('money above what the bill comes to is to give back', () => {
  const money = server([paid('one', 50_000)]);
  expect(shownMoney('bill', 42_500, money, [])).toMatchObject({ duePaise: 0, overPaise: 7_500 });
});

test('a part of a split bill is open again once its payment is taken back', () => {
  const gone = { at: '', reason: 'Wrong amount', staffId: null };
  const { payments } = shownMoney(
    'bill',
    50_000,
    server([paid('a', 25_000, { shareIndex: 0 }), paid('b', 25_000, { shareIndex: 1 })]),
    [],
  );
  expect(openShares([25_000, 25_000], payments)).toEqual([]);
  const undone = payments.map((p) => (p.id === 'a' ? { ...p, reversed: gone } : p));
  expect(openShares([25_000, 25_000], undone)).toEqual([{ index: 0, paise: 25_000 }]);
});

test('what is on an account is settled, and is never given back as money', () => {
  const bill = (paidPaise: number, accountPaise: number): BillMoney => ({
    ...server([paid('one', 20_000)]),
    ...{ paidPaise, accountPaise },
  });
  expect(shownMoney('bill', 50_000, bill(50_000, 30_000), [])).toMatchObject({
    ...{ duePaise: 0, overPaise: 0, accountPaise: 30_000 },
  });
  // The bill is 40,000 now, and the account was not lowered yet.
  expect(shownMoney('bill', 40_000, bill(50_000, 30_000), [])).toMatchObject({ overPaise: 0 });
  expect(shownMoney('bill', 15_000, bill(50_000, 30_000), [])).toMatchObject({ overPaise: 5_000 });
  expect(shownMoney('bill', 50_000, undefined, [])).toMatchObject({ accountPaise: 0 });
});
