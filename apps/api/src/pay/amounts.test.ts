import { expect, test } from 'vitest';
import { nextBill, type PriceRow } from '../admin/billing';
import { highestAmount } from './amounts';

test.each([
  [0, null],
  [499_00, 700_00],
  [1_000_00, 1_300_00],
  // A paisa more than a full hundred is the next hundred.
  [1_000_01, 1_400_00],
  [11_500_00, 15_000_00],
  // 30% more would be above what a bank lets through without asking.
  [14_999_00, 15_000_00],
  [15_000_00, 15_000_00],
  [15_000_01, null],
])('the highest amount for a price of %i paise', (price, highest) => {
  expect(highestAmount(price)).toBe(highest);
});

const price = (at: string, paise: number, dockId = 'menu'): PriceRow => ({
  dockId,
  kind: paise > 0 ? 'paid' : 'removed',
  pricePaise: paise,
  createdAt: new Date(`${at}T06:00:00Z`),
});

test('the next bill is what is due, in one piece', () => {
  const rows = [price('2027-01-05', 499_00)];
  expect(nextBill(rows, [], '2027-01-05')).toEqual({
    from: '2027-01-05',
    to: '2027-02-04',
    months: 1,
    paise: 499_00,
  });
  expect(nextBill(rows, [], '2027-03-05')).toEqual({
    from: '2027-01-05',
    to: '2027-04-04',
    months: 3,
    paise: 3 * 499_00,
  });
});

test('the next bill is the coming month when nothing is due', () => {
  const rows = [price('2027-01-05', 499_00), price('2027-02-01', 300_00, 'orders')];
  const paid = [{ from: '2027-01-05', to: '2027-02-04' }];
  expect(nextBill(rows, paid, '2027-01-20')).toMatchObject({ from: '2027-02-05', months: 1 });
  expect(nextBill(rows, paid, '2027-02-03')?.paise).toBe(799_00);
});

test('the next bill ends where the paid days begin', () => {
  const rows = [price('2027-01-05', 499_00)];
  const paid = [
    { from: '2027-01-05', to: '2027-02-04' },
    { from: '2027-03-05', to: '2027-04-04' },
  ];
  expect(nextBill(rows, paid, '2027-03-20')).toEqual({
    from: '2027-02-05',
    to: '2027-03-04',
    months: 1,
    paise: 499_00,
  });
});

test('nothing to pay without a price, and none after everything has ended', () => {
  expect(nextBill([], [], '2027-01-05')).toBeNull();
  const rows = [price('2027-01-05', 499_00), price('2027-02-05', 0)];
  const paid = [{ from: '2027-01-05', to: '2027-02-04' }];
  expect(nextBill(rows, paid, '2027-02-01')).toBeNull();
});
